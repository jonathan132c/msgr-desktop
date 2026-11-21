// MSGR-13.8-DESKTOP AC3 (main process): the multi-chat layout record over a REAL encrypted device store (openDeviceStore
// with the controlled OS-secret-store fake), through the production chat-layout.ts service. A relaunch is a store close +
// reopen and a fresh service; the rows a launch lists are the production chatRef() of conversation ids. Asserted: order,
// open chats and active column come back; refs that have no listed row now are dropped safely; an off-schema record and an
// all-gone layout fail closed to the single-column default; nothing is persisted as plaintext.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatLayout, defaultLayout, layoutFormat, layoutNamespace, layoutRecordId, maxColumns, reconcile } from '../dist/main/chat-layout.js';
import { chatRef } from '../dist/main/chats.js';
import { openDeviceStore, storeDirName } from '../dist/main/device-store.js';
import { fakeSecretStore, scanForSecrets } from './fixtures/fake-secret-store.mjs';

const ids = ['conv-mara', 'conv-self', 'conv-jonas', 'conv-priya', 'conv-quiet'];
const [mara, self, jonas, priya, quiet] = ids.map(chatRef);
const scratch = async (t) => { const dir = await mkdtemp(join(tmpdir(), 'msgr-layout-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };

/** One launch: the store opened through the production path and a fresh layout service listing `rows`. */
async function launch(dataDir, secretStore, rows = [mara, self, jonas, priya, quiet], linked = true) {
  const opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true, 'the store opens');
  const live = { rows };
  const layout = createChatLayout({ store: () => opened.store, linked: () => linked, rows: () => live.rows });
  return { store: opened.store, layout, live, close: async () => { await layout.settled(); opened.store.close(); } };
}

test('AC3: column order, open chats and the active column restore on the next launch', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const first = await launch(dataDir, secretStore);
  assert.deepEqual(first.layout.restore(), defaultLayout, 'nothing stored yet: the single-column default');
  assert.equal(await first.layout.save({ multi: true, activeIndex: 1, refs: [jonas, mara, priya].join(' ') }), true);
  assert.deepEqual(first.store.get(layoutNamespace, layoutRecordId), { format: layoutFormat, multi: true, refs: [jonas, mara, priya], activeIndex: 1 });
  await first.close();
  const second = await launch(dataDir, secretStore);
  try {
    assert.deepEqual(second.layout.restore(), { multi: true, refs: [jonas, mara, priya], activeIndex: 1 });
  } finally { await second.close(); }
  // At rest the record is ciphertext: no ref is readable on disk.
  assert.deepEqual(await scanForSecrets(dataDir, [jonas, mara, priya, layoutFormat]), []);
});

test('AC3: a conversation that is no longer listed is removed safely; the rest keep their order and the active column moves left', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const first = await launch(dataDir, secretStore);
  await first.layout.save({ multi: true, activeIndex: 2, refs: [mara, jonas, priya, self].join(' ') });
  await first.close();
  // Priya (the active column) and Note to Self left the list (inaccessible, deleted on the phone, or another account).
  const second = await launch(dataDir, secretStore, [mara, jonas, quiet]);
  try {
    assert.deepEqual(second.layout.restore(), { multi: true, refs: [mara, jonas], activeIndex: 1 }, 'the active column moves to its left neighbour');
    second.live.rows = [jonas, priya];
    assert.deepEqual(second.layout.restore(), { multi: true, refs: [jonas, priya], activeIndex: 1 }, 'the active column itself survives');
    second.live.rows = [self];
    assert.deepEqual(second.layout.restore(), { multi: true, refs: [self], activeIndex: 0 }, 'only a column right of the active one survives: it becomes active');
    // Failure boundary: none survives -> the clean single-column default, never a throw or an empty multi strip.
    second.live.rows = [quiet];
    assert.deepEqual(second.layout.restore(), defaultLayout);
    second.live.rows = [];
    assert.deepEqual(second.layout.restore(), defaultLayout);
    // The record itself is not rewritten by a read.
    assert.deepEqual(second.store.get(layoutNamespace, layoutRecordId).refs, [mara, jonas, priya, self]);
  } finally { await second.close(); }
});

test('AC3: an off-schema record fails closed to the default and is never overwritten', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const first = await launch(dataDir, secretStore);
  const offSchema = [
    { format: 'msgr-chat-layout/2', multi: true, refs: [mara], activeIndex: 0 },
    { format: layoutFormat, multi: true, refs: [mara, mara], activeIndex: 0 },
    { format: layoutFormat, multi: false, refs: [mara, jonas], activeIndex: 0 },
    { format: layoutFormat, multi: true, refs: [mara, jonas, priya, self, quiet], activeIndex: 0 },
    { format: layoutFormat, multi: true, refs: [mara], activeIndex: 1 },
    { format: layoutFormat, multi: true, refs: ['conv-mara'], activeIndex: 0 },
    { format: layoutFormat, multi: 'yes', refs: [mara], activeIndex: 0 },
    { format: layoutFormat, multi: true, refs: [mara], activeIndex: 0, extra: 1 },
    { format: layoutFormat, refs: [mara], multi: true, activeIndex: 0 },
    [mara], 'layout'];
  try {
    for (const record of offSchema) {
      await first.store.put(layoutNamespace, layoutRecordId, record);
      assert.deepEqual(first.layout.restore(), defaultLayout, JSON.stringify(record));
      assert.equal(await first.layout.save({ multi: true, activeIndex: 0, refs: jonas }), false, `not overwritten: ${JSON.stringify(record)}`);
      assert.deepEqual(first.store.get(layoutNamespace, layoutRecordId), record);
    }
  } finally { await first.close(); }
});

test('AC3: save re-derives every relayed ref against the live rows and refuses the whole write loudly', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const first = await launch(dataDir, secretStore, [mara, jonas, priya, self, quiet]);
  try {
    await first.layout.save({ multi: true, activeIndex: 0, refs: [mara, jonas].join(' ') });
    const kept = first.store.get(layoutNamespace, layoutRecordId);
    const unknown = chatRef('conv-request');
    const refused = [
      { multi: true, activeIndex: 0, refs: [mara, unknown].join(' ') },
      { multi: true, activeIndex: 0, refs: [mara, mara].join(' ') },
      { multi: true, activeIndex: 0, refs: `${mara}  ${jonas}` },
      { multi: true, activeIndex: 0, refs: `${mara},${jonas}` },
      { multi: true, activeIndex: 0, refs: 'conv-mara' },
      { multi: true, activeIndex: 0, refs: mara.toUpperCase() },
      { multi: true, activeIndex: 0, refs: [mara, jonas, priya, self, quiet].join(' ') },
      { multi: false, activeIndex: 0, refs: [mara, jonas].join(' ') },
      { multi: true, activeIndex: 2, refs: [mara, jonas].join(' ') },
      { multi: true, activeIndex: -1, refs: mara },
      { multi: true, activeIndex: 0.5, refs: mara },
      { multi: true, activeIndex: 1, refs: '' }];
    for (const layout of refused) await assert.rejects(first.layout.save(layout), /layout refused/, JSON.stringify(layout));
    assert.deepEqual(first.store.get(layoutNamespace, layoutRecordId), kept, 'a refused write changes nothing');
    assert.equal(await first.layout.save({ multi: true, activeIndex: 3, refs: [mara, jonas, priya, self].join(' ') }), true, `${maxColumns} columns are allowed`);
    assert.equal(await first.layout.save({ multi: false, activeIndex: 0, refs: '' }), true, 'no open chat is a valid layout');
  } finally { await first.close(); }
});

test('unlinked or a closed store: restore gives the default and save persists nothing', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const first = await launch(dataDir, secretStore);
  await first.layout.save({ multi: true, activeIndex: 0, refs: mara });
  await first.close();
  const unlinked = await launch(dataDir, secretStore, [mara], false);
  try {
    assert.deepEqual(unlinked.layout.restore(), defaultLayout);
    assert.equal(await unlinked.layout.save({ multi: false, activeIndex: 0, refs: '' }), false);
  } finally { await unlinked.close(); }
  const closed = createChatLayout({ store: () => null, linked: () => true, rows: () => [mara] });
  assert.deepEqual(closed.restore(), defaultLayout);
  assert.equal(await closed.save({ multi: false, activeIndex: 0, refs: mara }), false);
});

test('a save re-seals only the layout record: the session namespace (outbox history, drafts, chat activity) is never rewritten', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const first = await launch(dataDir, secretStore);
  try {
    await first.store.put('session', 'history-canary', { sent: ['a', 'b', 'c'] });
    const session = join(dataDir, storeDirName, 'session.rec'), before = await readFile(session);
    for (const [activeIndex, refs] of [[0, [mara]], [1, [mara, jonas]], [0, [mara, jonas]], [2, [mara, jonas, priya]]]) {
      assert.equal(await first.layout.save({ multi: true, activeIndex, refs: refs.join(' ') }), true);
    }
    assert.deepEqual(await readFile(session), before, 'the session namespace file is byte-identical after four column changes');
    assert.deepEqual(first.store.get(layoutNamespace, layoutRecordId), { format: layoutFormat, multi: true, refs: [mara, jonas, priya], activeIndex: 2 });
  } finally { await first.close(); }
});

test('reconcile is pure: order kept, duplicates impossible, active re-pointed', () => {
  const live = new Set([mara, jonas, self]);
  assert.deepEqual(reconcile({ multi: true, refs: [priya, mara, jonas], activeIndex: 0 }, live), { multi: true, refs: [mara, jonas], activeIndex: 0 });
  assert.deepEqual(reconcile({ multi: false, refs: [self], activeIndex: 0 }, live), { multi: false, refs: [self], activeIndex: 0 });
  assert.deepEqual(reconcile({ multi: true, refs: [priya], activeIndex: 0 }, live), defaultLayout);
});

test('MSGR-11.74 N1: the contract record names the namespace chat-layout.ts writes the layout record to', async () => {
  const contract = await readFile(new URL('../contracts/msgr-13-8-desktop.yaml', import.meta.url), 'utf8');
  const line = contract.split('\n').find((l) => l.startsWith('  layout: ')) ?? '';
  assert.equal(layoutNamespace, 'inbox');
  assert.ok(line.includes(`(per-record namespace ${layoutNamespace}, id ${layoutRecordId})`), `localState.layout names the namespace the code writes: ${line.slice(0, 80)}`);
  assert.doesNotMatch(contract, /namespace session/);
});
