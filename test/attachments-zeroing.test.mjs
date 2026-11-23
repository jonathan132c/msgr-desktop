// MSGR-14.19-DESKTOP plaintext allocation cleanup, split out of attachments.test.mjs for the size gate: the same production
// path and edges (fixtures/attachments/harness.mjs). Every zeroing assertion observes the original allocation BEFORE
// fixture teardown can clear it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readChunkBytes, readPicked } from '../dist/main/attachment-ports.js';
import { maxStaged } from '../dist/main/attachments.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { attachmentsFixture, marker, pickedReadSpy, plaintextOf } from './fixtures/attachments/harness.mjs';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const ALICE = 'Alice Liddell';
const dataDir = (a) => a.h.linked.s.dir;
const onDisk = async (a) => (await scanForSecrets(dataDir(a), [marker])).map((x) => x.path);
const posts = (a) => a.routeCalls.filter((c) => c.method === 'POST').length;

const allZero = (buffer) => buffer.every((byte) => byte === 0);
const ingestSources = [['drop', 'dropped.pdf', 'application/pdf'], ['paste', 'pasted.png', 'image/png']];
async function partialIngest(a, source, pushed = 3073, declared = 2 * readChunkBytes + 4096) {
  const [, name, type] = source, plain = plaintextOf(declared);
  const begun = await a.call('attachments.begin', { name, type, size: declared });
  assert.equal(begun.state, 'open');
  assert.equal((await a.call('attachments.append', { ref: begun.ref, bytes: plain.subarray(0, pushed).toString('base64') })).ok, true);
  const buffer = a.sealerBuffers.at(-1);
  assert.ok(buffer?.includes(Buffer.from(marker)), 'the actual sealer allocation contains plaintext before cleanup');
  return { ref: begun.ref, buffer, plain, pushed };
}
async function assertAbandonedPrivate(a) {
  assert.deepEqual([posts(a), a.store.calls.length, a.writes.length], [0, 0, 0], 'abandoned ingests upload and store nothing');
  assert.ok(!a.egress().includes(Buffer.from(marker)), 'no plaintext in captured egress');
  assert.deepEqual(await onDisk(a), [], 'no plaintext anywhere in managed data');
}

for (const source of ingestSources) {
  for (const pushed of [3073, readChunkBytes + 3073]) {
    test(`MSGR-14.19 AC1 eviction ${source[0]} after ${pushed} bytes clears the original sealer allocation`, async () => {
      const a = await attachmentsFixture();
      try {
        const abandoned = await partialIngest(a, source, pushed), survivors = [];
        for (let slot = 1; slot < maxStaged; slot++) survivors.push(await partialIngest(a, source, 3073, 8192));
        assert.equal((await a.call('attachments.begin', { name: 'next.pdf', type: 'application/pdf', size: 10 })).state, 'open');
        assert.equal(allZero(abandoned.buffer), true, 'MSGR-14.19 zeroing: evicted sealer allocation');
        await assert.rejects(a.call('attachments.append', { ref: abandoned.ref, bytes: 'YQ==' }));
        await assertAbandonedPrivate(a);
        for (const survivor of survivors) {
          assert.ok(survivor.buffer.includes(Buffer.from(marker)), 'the surviving ingest still holds its plaintext');
          await a.call('attachments.append', { ref: survivor.ref, bytes: survivor.plain.subarray(survivor.pushed).toString('base64') });
          assert.equal((await a.call('attachments.send', { ref: survivor.ref, chatRef: await a.f.ref(ALICE), caption: '' })).sent, true);
        }
        await within(a.settled('surviving ingest sent'), 'eviction survivor delivery', 20000);
        const received = await a.peerReceives(a.f.device(alice, 1));
        assert.deepEqual(received.map((r) => r.plaintext), survivors.map((s) => s.plain));
        assert.deepEqual(await onDisk(a), []);
      } finally { await a.cleanup(); }
    });
  }

  test(`MSGR-14.19 AC1 stop ${source[0]} clears every original partial sealer allocation synchronously`, async () => {
    const a = await attachmentsFixture();
    try {
      const partials = [await partialIngest(a, source), await partialIngest(a, source, readChunkBytes + 3073)];
      a.attachments.stop();
      assert.equal(partials.every((s) => allZero(s.buffer)), true, 'MSGR-14.19 zeroing: stopped sealer allocations');
      for (const s of partials) await assert.rejects(a.call('attachments.append', { ref: s.ref, bytes: 'YQ==' }));
      await within(a.attachments.settled(), 'partial ingests stopped');
      await assertAbandonedPrivate(a);
    } finally { await a.cleanup(); }
  });

  test(`MSGR-14.19 AC1 incomplete ${source[0]} send drops and clears the original sealer allocation`, async () => {
    const a = await attachmentsFixture();
    try {
      const s = await partialIngest(a, source, readChunkBytes + 3073);
      const sent = await within(a.call('attachments.send', { ref: s.ref, chatRef: await a.f.ref(ALICE), caption: '' }), 'incomplete attachment send');
      assert.deepEqual([sent.sent, sent.state], [false, 'incomplete']);
      assert.equal(allZero(s.buffer), true, 'MSGR-14.19 zeroing: incomplete sealer allocation');
      await assert.rejects(a.call('attachments.append', { ref: s.ref, bytes: 'YQ==' }));
      await assertAbandonedPrivate(a);
    } finally { await a.cleanup(); }
  });
}

test('MSGR-14.19 lifecycle: append overrun drops and clears the original partial sealer allocation', async () => {
  const a = await attachmentsFixture();
  try {
    const s = await partialIngest(a, ingestSources[0], 3073, 8192);
    await assert.rejects(a.call('attachments.append', { ref: s.ref, bytes: plaintextOf(8192).toString('base64') }));
    assert.equal(allZero(s.buffer), true, 'append overrun clears the full sealer allocation');
    await assert.rejects(a.call('attachments.send', { ref: s.ref, chatRef: await a.f.ref(ALICE), caption: '' }));
    await assertAbandonedPrivate(a);
  } finally { await a.cleanup(); }
});

for (const [reads, shortReadBytes] of [['full', readChunkBytes], ['short', 262_151]]) {
  test(`MSGR-14.19 AC2 picker ${reads} reads clear every original allocation after sealing and deliver exact bytes`, async () => {
    const spy = pickedReadSpy({ shortReadBytes }), a = await attachmentsFixture({ pickedDeps: spy.deps });
    try {
      const plain = plaintextOf(2 * readChunkBytes + 517), path = a.userFile('picked.pdf');
      await writeFile(path, plain); a.dialogs.pickPath = path;
      const sent = await within(a.call('attachments.pick', { chatRef: await a.f.ref(ALICE), caption: '' }), 'picked file read and sent', 20000);
      assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
      assert.ok(spy.entries.length >= 3, 'multiple chunks were exercised');
      assert.ok(spy.entries.every((e) => e.sawPlaintext), 'every original read allocation held plaintext before consumption');
      if (reads === 'short') {
        assert.ok(spy.entries.length > 3, 'short reads required extra allocations');
        assert.ok(spy.entries.some((e) => e.suffixCanary), 'short reads retained a canary beyond the yielded view');
      } else assert.ok(spy.entries.some((e) => e.bytesRead === readChunkBytes), 'a full-size chunk was read');
      assert.equal(spy.entries.every((e) => allZero(e.buffer)), true, 'MSGR-14.19 zeroing: picker allocations');
      assert.ok(spy.entries.every((e) => e.previousCleared), 'each prior allocation was cleared before the next read');
      assert.deepEqual(spy.state, { opens: 1, closes: 1 });
      await within(a.settled('picker delivered'), 'picker peer delivery', 20000);
      for (const device of [1, 2]) {
        const [received] = await a.peerReceives(a.f.device(alice, device));
        assert.ok(received.plaintext.equals(plain), 'the independent peer opens unchanged plaintext');
      }
      assert.ok(!a.egress().includes(Buffer.from(marker)));
      assert.deepEqual(await onDisk(a), []);
    } finally { await a.cleanup(); }
  });
}

for (const failure of ['eof', 'reject']) {
  test(`MSGR-14.19 AC2 cleanup ${failure} clears full read allocations and drops the partial picker sealer`, async () => {
    const spy = pickedReadSpy({ shortReadBytes: 4096, faultAt: 2, fault: failure }), a = await attachmentsFixture({ pickedDeps: spy.deps });
    try {
      const path = a.userFile('failed.pdf'); await writeFile(path, plaintextOf(16384)); a.dialogs.pickPath = path;
      const sent = await within(a.call('attachments.pick', { chatRef: await a.f.ref(ALICE), caption: '' }), `${failure} picker completion`, 20000);
      assert.deepEqual([sent.sent, sent.state], [false, 'incomplete']);
      assert.equal(spy.entries.length, 2);
      assert.ok(spy.entries[0].sawPlaintext && spy.entries[0].suffixCanary, 'read success observed plaintext and an unread suffix');
      assert.ok(spy.entries[1].suffixCanary, 'the failing read also touched its full allocation');
      if (failure === 'reject') assert.ok(spy.entries[1].sawPlaintext, 'the rejecting read wrote actual plaintext first');
      assert.ok(spy.entries.every((e) => allZero(e.buffer)), 'every full read allocation is zero before teardown');
      assert.deepEqual(spy.state, { opens: 1, closes: 1 });
      assert.equal(a.sealerBuffers.length, 1, 'the first read entered the real streaming sealer');
      assert.ok(a.sealerBuffers.every(allZero), 'the failed picker dropped its partial sealer');
      await assertAbandonedPrivate(a);
    } finally { await a.cleanup(); }
  });
}

for (const cancellation of ['return', 'consumer failure']) {
  test(`MSGR-14.19 AC2 cleanup generator ${cancellation} zeros the full allocation and closes the real file`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'msgr-picked-read-')), path = join(dir, 'picked.pdf');
    const spy = pickedReadSpy({ shortReadBytes: 4096 });
    let iterator;
    try {
      await writeFile(path, plaintextOf(8192));
      const picked = await readPicked(path, spy.deps);
      if (cancellation === 'return') {
        iterator = picked.chunks();
        const first = await within(iterator.next(), 'first picker read');
        assert.equal(first.done, false);
        assert.ok(first.value.includes(Buffer.from(marker)), 'the yielded view remains intact until consumed');
        assert.ok(spy.entries[0].sawPlaintext && spy.entries[0].suffixCanary);
        await within(iterator.return(), 'picker generator return');
        assert.ok(allZero(first.value), 'the yielded alias was cleared too');
      } else {
        await assert.rejects(within((async () => {
          for await (const bytes of picked.chunks()) {
            assert.ok(bytes.includes(Buffer.from(marker)));
            throw new Error('fixture: consumer failed');
          }
        })(), 'failing picker consumer'), /fixture: consumer failed/);
      }
      assert.equal(spy.entries.length, 1);
      assert.ok(spy.entries[0].sawPlaintext && spy.entries[0].suffixCanary);
      assert.ok(allZero(spy.entries[0].buffer), 'the entire allocation, including its unread suffix, is zero');
      assert.deepEqual(spy.state, { opens: 1, closes: 1 });
    } finally { await iterator?.return(); await rm(dir, { recursive: true, force: true }); }
  });
}

// MSGR-11.83-DESKTOP N2: the worker's SANITIZED plaintext (the reply's own bytes) is zeroed when the staged slot is gone by
// the time the worker answers (dropped meanwhile: stop(), the wipe's first step), not only on the sealed path.
for (const dropped of [true, false]) {
  test(`MSGR-11.83 N2 the worker's sanitized bytes are zeroed when the slot ${dropped ? 'was dropped while the worker ran (unavailable)' : 'survives (control: sealed and sent)'}`, async () => {
    const replies = [];
    let a;
    a = await attachmentsFixture({ wrapMedia: (media) => ({ ...media, async prepare(bytes) {
      const r = await media.prepare(bytes);
      if (r.ok) replies.push({ bytes: r.bytes, copy: Buffer.from(r.bytes) });
      if (dropped) a.attachments.stop();
      return r;
    } }) });
    try {
      const answer = await a.relay(await a.f.ref(ALICE), 'p.jpg', 'image/jpeg', jpegFixture());
      assert.equal(answer.state, dropped ? 'unavailable' : 'queued');
      assert.equal(replies.length, 1, 'one worker reply');
      assert.ok(replies[0].copy.length > 100 && !allZero(replies[0].copy), 'fixture: the reply held the sanitized JPEG');
      assert.ok(allZero(replies[0].bytes), 'the reply\'s sanitized plaintext allocation is zero');
      if (dropped) assert.deepEqual([posts(a), a.store.calls.length], [0, 0], 'nothing requested or uploaded for a dropped slot');
    } finally { await a.cleanup(); }
  });
}
