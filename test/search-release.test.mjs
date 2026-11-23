// MSGR-11.76-DESKTOP (review nit 1 of MSGR-13.10-DESKTOP): search.ts keeps the last chats it derived (each one's WHOLE
// decrypted live history, not only the 200-row window) and the store they were read from, so the renderer's once-a-second
// re-derive costs no record read. derive() drops that cache only when it runs while unreadable, and after an unlink nothing
// runs it until a chat is opened again: the cache pinned the closed store and the decrypted history. The wipe's closeStore
// (main.ts) now calls search.release(). Production search.ts over a REAL encrypted store written by the production writer
// (fixtures/search/state.mjs); the store handle main.ts's `openStore` would hold is the only controlled part. Retention is
// observed through WeakRefs with a bounded, named wait for collection (each turn one forced GC), never a fixed sleep.
// Pre-fix red run retained as fixtures/search/retained/msgr-11-76-prefix-red.log (fixtures/search/prefix-red-msgr-11-76.mjs <base>).
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { chatRef } from '../dist/main/chats.js';
import { createMessageSearch, searchNamespace } from '../dist/main/search.js';
import { searchFixture } from './fixtures/search/state.mjs';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc');
setFlagsFromString('--no-expose-gc');
/** Resolves true once `ref` was collected, false at the deadline. A deref() (and the WeakRef's creation) keeps its target
 * alive until the current job ends, so each turn forces the GC BEFORE it derefs, then yields so the job ends. */
async function collected(ref, deadlineMs = 5000) {
  const end = Date.now() + deadlineMs;
  for (;;) {
    gc();
    if (ref.deref() === undefined) return true;
    if (Date.now() > end) return false;
    await new Promise((resolve) => setImmediate(resolve));
  }
}
/** A store handle over the fixture's real store (main.ts's openStore), counting the history segment reads. */
const handle = (real, reads) => ({ get: (ns, id) => { if (ns === searchNamespace && id.startsWith('search-history-')) reads.n++; return real.get(ns, id); },
  put: (ns, id, v) => real.put(ns, id, v), recordToken: (ns, id) => real.recordToken?.(ns, id) });

test('MSGR-11.76 N1: the wipe releases the transcript cache, so neither the closed store nor the derived chat stays reachable', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const real = f.h.store(), ref = chatRef('conv-mara'), reads = { n: 0 };
    let open = null;
    const search = createMessageSearch({ store: () => open, linked: () => true, now: () => f.clock.now });
    // Everything the derive holds is created in here; afterwards only `open` and the search cache can reach it.
    const held = (() => {
      const store = handle(real, reads); open = store;
      const window = search.transcript(ref, null);
      assert.deepEqual(window.messages.map((m) => m.id), ['m1', 'm2', 'm3']);
      const before = reads.n;
      assert.equal(search.transcript(ref, null), window, 'an unchanged re-derive is served from the cache');
      assert.equal(reads.n, before, 'the cached re-derive read no history record');
      return { store: new WeakRef(store), window: new WeakRef(window) };
    })();
    // closeStore as main.ts composes it (N2 pins it): openStore = null, then search.release() once the services settled.
    open = null; search.release?.();
    assert.equal(await collected(held.store), true, 'the search cache still pins the closed store (and the decrypted history derived from it)');
    assert.equal(await collected(held.window), true, 'the search cache still pins the last transcript window');
    // Control (relink): a fresh store derives the same chat again from its own records; release changed no read semantics.
    reads.n = 0; open = handle(real, reads);
    assert.deepEqual(search.transcript(ref, null).messages.map((m) => m.id), ['m1', 'm2', 'm3']);
    assert.ok(reads.n > 0, 'the chat was derived again from the new store');
  } finally { await f.cleanup(); }
});

test('MSGR-11.76 N2: main.ts closeStore releases the search cache after the services settled and before the store closes', async () => {
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  const close = /closeStore: async \(\) => \{(.*)\},\n/.exec(main)?.[1] ?? '';
  const at = close.indexOf('search.release();');
  assert.ok(at > close.indexOf('openStore = null;') && at > close.indexOf('await historyImport.settled();') && at < close.indexOf('opened.store.close()'),
    'closeStore must call search.release() once openStore is null and the services settled, before the store closes');
});
