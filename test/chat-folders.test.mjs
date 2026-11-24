// MSGR-13.5-DESKTOP (the tests named MSGR-13.5): delete removes only the folder, the five-second Undo restores it exactly and
// syncs, expiry / no delete / a second delete / an inadmissible restore / offline each as their own case.
// MSGR-13.4-DESKTOP AC1: create / rename / reorder / move persist (encrypted store, across a restart) and sync (one sealed
// own-device folderSync the phone decrypts to a schema-valid producer document), the fixed All / Unread tabs, and every chat
// staying reachable in All. Everything runs the PRODUCTION path: dispatcher -> chat-folders-boundary.ts -> chat-folders.ts ->
// account-sync.ts emit -> the production reducers over the real store (fixtures/folders/state.mjs over
// fixtures/account-sync/harness.mjs: real libsignal phone; fakes only at the network edge and the clock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountView, readAccountState } from '../dist/main/account-sync-reducers.js';
import { readAccountProgress } from '../dist/main/account-sync.js';
import { maxFolders } from '../dist/main/account-sync-codec.js';
import { createChatFolders } from '../dist/main/chat-folders.js';
import { conformsToSchema, events, folder } from './fixtures/account-sync/phone.mjs';
import { alice, composeFolders, foldersFixture, groupId, refs } from './fixtures/folders/state.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const view = (f) => accountView(f.h.store()).folders ?? [];
const names = (f) => view(f).map((x) => x.name);
/** The documents the phone decrypts from this computer since its last read, parsed. */
const phoneGets = async (f) => (await f.h.phoneReads()).map((d) => JSON.parse(d));
const refused = /capability refused/;

test('AC1 create persists: the folder is in the encrypted account state and survives a restart (store closed and reopened)', async () => {
  const f = await foldersFixture();
  let f2 = null;
  try {
    const r = await f.call('chats.folderCreate', { name: '  Work  ' });
    assert.equal(r.done, true); assert.match(r.ref, /^[0-9a-f]{32}$/);
    assert.deepEqual(view(f).map((x) => [x.name, x.memberAcis, x.memberGroupIds]), [['Work', [], []]], 'stored trimmed, empty');
    assert.match(view(f)[0].id, uuid, 'a lowercase-uuid id from randomUUID');
    await f.settled();
    f2 = composeFolders(await f.h.relaunch());
    assert.deepEqual(names(f2), ['Work'], 'read back from the reopened encrypted store');
    assert.deepEqual((await f2.tabs()).map((t) => [t.kind, t.name]), [['all', ''], ['user', 'Work'], ['unread', '']]);
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

test('AC1 create syncs: exactly one own-aci sync entry, which the phone decrypts to a schema-valid folderSync of the whole list', async () => {
  const f = await foldersFixture();
  try {
    await f.h.phoneReads();
    const before = f.h.sends().length;
    await f.call('chats.folderCreate', { name: 'Work' });
    await f.settled();
    const bodies = f.h.sends().slice(before);
    assert.equal(bodies.length, 1, 'one outbox entry');
    assert.deepEqual(bodies[0].messages.map((m) => [m.destinationDeviceId, m.type]), [[1, 'sync']]);
    assert.equal(f.h.requests.at(-1).path, `/v1/messages/${f.h.ctx.aci}`, 'addressed to this account only');
    const docs = await phoneGets(f);
    assert.equal(docs.length, 1);
    assert.ok(conformsToSchema(docs[0]), 'schema-valid producer document');
    assert.deepEqual([docs[0].kind, docs[0].folders.map((x) => x.name)], ['folderSync', ['Work']]);
    assert.deepEqual(docs[0].folders, view(f), 'the phone gets exactly the list this computer converged on');
    assert.equal(JSON.stringify(f.h.sends().slice(before)).includes('Work'), false, 'the relay sees only ciphertext');
  } finally { await f.cleanup(); }
});

test('AC1 create refusals: a blank, too long or duplicate (case-insensitive) name and the 101st folder are refused whole, nothing written or sent', async () => {
  const f = await foldersFixture();
  try {
    await f.call('chats.folderCreate', { name: 'Work' }); await f.settled();
    const sends = f.h.sends().length, puts = f.h.accountPuts();
    for (const name of ['', '   ', 'x'.repeat(257), 'work', ' WORK ']) await assert.rejects(f.call('chats.folderCreate', { name }), refused, JSON.stringify(name));
    assert.deepEqual([f.h.sends().length, f.h.accountPuts(), names(f)], [sends, puts, ['Work']]);
    assert.equal((await f.call('chats.folderCreate', { name: 'y'.repeat(256) })).done, true, '256 characters is the limit, inclusive');
    // The phone brings the list to the codec's limit; one more is refused here, before any emit.
    const full = Array.from({ length: maxFolders }, (_, i) => folder(`aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, `F${i}`));
    await f.h.phoneSends([events.folderSync(f.h.clock.now + 60_000, full)]);
    assert.equal(view(f).length, maxFolders);
    const at = f.h.sends().length;
    await assert.rejects(f.call('chats.folderCreate', { name: 'One more' }), refused);
    assert.deepEqual([f.h.sends().length, view(f).length], [at, maxFolders]);
  } finally { await f.cleanup(); }
});

test('AC1 rename persists and syncs; replaying the synced document (or a duplicate) converges with no further write', async () => {
  const f = await foldersFixture();
  try {
    const { ref } = await f.call('chats.folderCreate', { name: 'Work' }); await f.settled(); await f.h.phoneReads();
    assert.deepEqual(await f.call('chats.folderRename', { ref, name: ' Office ' }), { schemaVersion: 1, done: true });
    await f.settled();
    assert.deepEqual(names(f), ['Office']);
    const [doc] = await phoneGets(f);
    assert.deepEqual(doc.folders.map((x) => x.name), ['Office']);
    assert.equal(doc.timestamp, readAccountState(f.h.store()).versions.folders[0], 'the emitted timestamp is the one stored locally');
    const puts = f.h.accountPuts(), unchanged = f.h.account.stats().unchanged;
    await f.h.phoneSends([doc, doc]);
    assert.deepEqual([f.h.accountPuts(), f.h.account.stats().unchanged, names(f)], [puts, unchanged + 2, ['Office']], 'replays are no-ops');
    const sends = f.h.sends().length;
    assert.equal((await f.call('chats.folderRename', { ref, name: 'Office' })).done, true, 'the same name again');
    assert.equal(f.h.sends().length, sends, 'an unchanged rename sends nothing');
    await assert.rejects(f.call('chats.folderRename', { ref, name: '' }), refused);
  } finally { await f.cleanup(); }
});

test('AC1 reorder persists and syncs; an OLDER synced folder list arriving later never undoes it', async () => {
  const f = await foldersFixture();
  try {
    const a = (await f.call('chats.folderCreate', { name: 'A' })).ref, b = (await f.call('chats.folderCreate', { name: 'B' })).ref;
    const c = (await f.call('chats.folderCreate', { name: 'C' })).ref;
    await f.settled(); await f.h.phoneReads();
    const older = events.folderSync(readAccountState(f.h.store()).versions.folders[0] - 1, view(f));
    assert.equal((await f.call('chats.folderReorder', { refs: [c, a, b].join(' ') })).done, true);
    await f.settled();
    assert.deepEqual(names(f), ['C', 'A', 'B']);
    const [doc] = await phoneGets(f);
    assert.deepEqual(doc.folders.map((x) => x.name), ['C', 'A', 'B'], 'the emitted array order is the new order');
    await f.h.phoneSends([older]);
    assert.deepEqual(names(f), ['C', 'A', 'B'], 'last-writer-wins: the older list is ignored');
    assert.deepEqual((await f.tabs()).map((t) => t.name), ['', 'C', 'A', 'B', '']);
    for (const bad of [[a, b], [c, a, b, a], [c, a, 'all'], [c, a, b, 'unread']]) await assert.rejects(f.call('chats.folderReorder', { refs: bad.join(' ') }), refused, bad.join());
    assert.deepEqual(names(f), ['C', 'A', 'B']);
  } finally { await f.cleanup(); }
});

test('AC1 move persists and syncs: a row ref resolves to its peer aci / groupId / own aci in the main process; Move puts a chat in exactly one folder', async () => {
  const f = await foldersFixture();
  try {
    const work = (await f.call('chats.folderCreate', { name: 'Work' })).ref, home = (await f.call('chats.folderCreate', { name: 'Home' })).ref;
    for (const rowRef of [refs.alice, refs.group, refs.self]) assert.equal((await f.call('chats.folderMove', { rowRef, folderRef: work })).done, true);
    await f.settled();
    const own = f.h.ctx.aci, w = () => view(f).find((x) => x.name === 'Work'), h = () => view(f).find((x) => x.name === 'Home');
    assert.deepEqual([w().memberAcis, w().memberGroupIds], [[alice, own].sort(), [groupId]], 'direct by peer aci, Note to Self by own aci, group by groupId');
    assert.deepEqual((await f.tabs())[1].rows.split(' ').sort(), [refs.alice, refs.group, refs.self].sort(), 'the tab shows those rows');
    await f.call('chats.folderMove', { rowRef: refs.alice, folderRef: home }); await f.settled();
    assert.deepEqual([w().memberAcis, h().memberAcis], [[own], [alice]], 'moved out of Work into Home');
    await f.call('chats.folderMove', { rowRef: refs.group, folderRef: '' }); await f.settled();
    assert.deepEqual(w().memberGroupIds, [], 'an empty folder ref takes it out of every folder');
    const docs = await phoneGets(f);
    assert.deepEqual(docs.at(-1).folders, view(f), 'each move reached the phone; the last carries the converged list');
    for (const rowRef of [refs.request, 'conv-alice', alice, '']) await assert.rejects(f.call('chats.folderMove', { rowRef, folderRef: work }), refused, rowRef);
    await assert.rejects(f.call('chats.folderMove', { rowRef: refs.alice, folderRef: 'unread' }), refused, 'the fixed tabs hold no members');
  } finally { await f.cleanup(); }
});

test('AC1 All and Unread stay fixed: All first, Unread last, no write accepts them; Unread shows the unread / mentioned rows', async () => {
  const f = await foldersFixture();
  try {
    const work = (await f.call('chats.folderCreate', { name: 'Work' })).ref;
    for (const ref of ['all', 'unread']) {
      await assert.rejects(f.call('chats.folderRename', { ref, name: 'Mine' }), refused, `rename ${ref}`);
      await assert.rejects(f.call('chats.folderDelete', { ref }), refused, `delete ${ref}`);
      await assert.rejects(f.call('chats.folderReorder', { refs: `${ref} ${work}` }), refused, `reorder ${ref}`);
    }
    // The named 13.2 gap: no production caller of the activity writer until desktop decrypts messages, so Unread is fed
    // here through that production writer (chats.ts recordConversationActivity), never claimed live.
    await f.h.chats.recordConversationActivity('conv-group', { at: f.h.clock.now, unreadCount: 2, mentioned: false });
    await f.h.chats.recordConversationActivity('conv-alice', { at: f.h.clock.now - 1, unreadCount: 0, mentioned: true });
    const t = await f.tabs();
    assert.deepEqual(t.map((x) => [x.ref === work ? 'work' : x.ref, x.kind]), [['all', 'all'], ['work', 'user'], ['unread', 'unread']]);
    assert.deepEqual(t[2].rows.split(' ').sort(), [refs.alice, refs.group].sort());
    assert.deepEqual([t[0].chats, t[0].rows], [3, ''], 'All counts every row and filters none');
  } finally { await f.cleanup(); }
});

test('AC1 every chat stays reachable in All: with every row in a folder and after deleting it, All shows the full chat list', async () => {
  const f = await foldersFixture();
  try {
    const work = (await f.call('chats.folderCreate', { name: 'Work' })).ref;
    for (const rowRef of [refs.alice, refs.group, refs.self]) await f.call('chats.folderMove', { rowRef, folderRef: work });
    const listed = (await f.call('chats.status')).rows;
    assert.equal(listed, 3);
    assert.equal((await f.tabs())[0].chats, listed, 'All while every row is in a folder');
    assert.deepEqual(await f.call('chats.folderDelete', { ref: work }), { schemaVersion: 1, done: true });
    await f.settled();
    const t = await f.tabs();
    assert.deepEqual([t.length, t[0].chats, names(f)], [2, listed, []], 'the folder is gone, its chats are not');
    assert.deepEqual((await phoneGets(f)).at(-1).folders, [], 'the delete synced as the empty list');
    await assert.rejects(f.call('chats.folderDelete', { ref: work }), refused, 'a deleted ref is refused');
  } finally { await f.cleanup(); }
});

test('AC1 offline: a folder change applies at once, is retained, and reaches the phone once on reconnect', async () => {
  const f = await foldersFixture({ paired: false });
  let f2 = null;
  try {
    f.h.disconnect(); f.h.network.down = true;
    assert.equal((await f.call('chats.folderCreate', { name: 'Trips' })).done, true, 'applied locally even though nothing could be sent');
    assert.deepEqual([names(f), f.h.sends().length, readAccountProgress(f.h.store()).outbound.length], [['Trips'], 0, 1]);
    f2 = composeFolders(await f.h.relaunch());
    await f2.settled('relaunch: retained folder change re-sent on connect');
    const docs = (await f2.h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual(docs.map((d) => [d.kind, d.folders.map((x) => x.name)]), [['folderSync', ['Trips']]]);
    assert.deepEqual(readAccountProgress(f2.h.store()).outbound, []);
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

// MSGR-13.5-DESKTOP AC2: the five-second Undo of a delete, on the INJECTED clock (the harness clock; never a sleep). The
// folder held for Undo lives only in chat-folders.ts memory; undo() re-emits it through the same folderSync write path.
const deepCopy = (v) => JSON.parse(JSON.stringify(v));
/** A, B, C with B holding Alice and Book club; settled and the phone's backlog read. */
async function threeFolders(f) {
  const ref = {};
  for (const name of ['A', 'B', 'C']) ref[name] = (await f.call('chats.folderCreate', { name })).ref;
  for (const rowRef of [refs.alice, refs.group]) await f.call('chats.folderMove', { rowRef, folderRef: ref.B });
  await f.settled(); await f.h.phoneReads();
  return ref;
}

test('MSGR-13.5 AC1 delete removes only the folder: the others keep their order and members, every chat stays in All, one folderSync', async () => {
  const f = await foldersFixture();
  try {
    const ref = await threeFolders(f);
    const before = deepCopy(view(f)), rowsBefore = (await f.tabs())[0], sends = f.h.sends().length;
    assert.deepEqual(await f.call('chats.folderDelete', { ref: ref.B }), { schemaVersion: 1, done: true });
    await f.settled();
    assert.deepEqual(view(f), [before[0], before[2]], 'A and C unchanged, in order');
    const t = await f.tabs();
    assert.deepEqual([t.length, t[0].chats, t[0].rows], [4, rowsBefore.chats, ''], 'All still shows (and filters out) nothing less');
    assert.equal(t[0].chats, (await f.call('chats.status')).rows, 'every listed chat is in All');
    assert.equal(f.h.sends().length, sends + 1, 'one own-device entry');
    const docs = await phoneGets(f);
    assert.deepEqual(docs.map((d) => [d.kind, conformsToSchema(d), d.folders.map((x) => x.name)]), [['folderSync', true, ['A', 'C']]]);
  } finally { await f.cleanup(); }
});

test('MSGR-13.5 AC2 Undo 4999 ms after the delete restores id, name, order and members, syncs it, and survives a restart', async () => {
  const f = await foldersFixture();
  let f2 = null;
  try {
    const ref = await threeFolders(f);
    const before = deepCopy(view(f)), deletedAt = f.h.clock.now;
    await f.call('chats.folderDelete', { ref: ref.B }); await f.settled();
    f.h.clock.now = deletedAt + 4999;
    assert.deepEqual(await f.call('chats.folderUndo'), { schemaVersion: 1, done: true });
    await f.settled();
    assert.deepEqual(view(f), before, 'exactly the list before the delete: same id, name, position, memberAcis, memberGroupIds');
    const t = await f.tabs();
    assert.deepEqual([t[2].ref, t[2].name, t[2].rows.split(' ').sort()], [ref.B, 'B', [refs.alice, refs.group].sort()], 'the same ref, at its place, with its chats');
    assert.equal(t[0].chats, (await f.call('chats.status')).rows, 'All shows every chat after the Undo too');
    const docs = await phoneGets(f);
    assert.deepEqual(docs.map((d) => [d.kind, conformsToSchema(d)]), [['folderSync', true], ['folderSync', true]], 'one sync for the delete, one for the Undo');
    assert.deepEqual([docs[0].folders.map((x) => x.name), docs[1].folders], [['A', 'C'], before], 'the phone converges on the restored list');
    assert.ok(docs[1].timestamp > docs[0].timestamp, 'the restore is the newer state (max(now, stored + 1))');
    const puts = f.h.accountPuts();
    await f.h.phoneSends([docs[1], docs[1], docs[0]]);
    assert.deepEqual([f.h.accountPuts(), view(f)], [puts, before], 'replays (and the older delete) change nothing');
    f2 = composeFolders(await f.h.relaunch());
    assert.deepEqual(accountView(f2.h.store()).folders, before, 'read back from the reopened encrypted store');
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

test('MSGR-13.5 AC2 at exactly 5000 ms after the delete Undo is unavailable: done false, nothing written or sent, and it stays gone', async () => {
  const f = await foldersFixture();
  try {
    const ref = await threeFolders(f);
    const deletedAt = f.h.clock.now;
    await f.call('chats.folderDelete', { ref: ref.B }); await f.settled(); await f.h.phoneReads();
    const sends = f.h.sends().length, puts = f.h.accountPuts(), outbox = readAccountProgress(f.h.store()).outbound.length;
    f.h.clock.now = deletedAt + 5000;
    assert.deepEqual(await f.call('chats.folderUndo'), { schemaVersion: 1, done: false });
    await f.settled('expired undo');
    assert.deepEqual([f.h.sends().length, f.h.accountPuts(), readAccountProgress(f.h.store()).outbound.length, names(f)], [sends, puts, outbox, ['A', 'C']]);
    assert.deepEqual(await phoneGets(f), [], 'the phone gets nothing');
    f.h.clock.now = deletedAt + 1;
    assert.equal((await f.call('chats.folderUndo')).done, false, 'an expired Undo is cleared, not revived by a clock moving back');
    await assert.rejects(f.call('chats.folderDelete', { ref: ref.B }), refused, 'the deleted ref names nothing');
  } finally { await f.cleanup(); }
});

test('MSGR-13.5 AC2 Undo with no delete, a second Undo, and two deletes (only the latest is undoable) answer as their own cases', async () => {
  const f = await foldersFixture();
  try {
    const sends = f.h.sends().length;
    assert.equal((await f.call('chats.folderUndo')).done, false, 'never deleted: nothing to restore');
    assert.equal(f.h.sends().length, sends);
    const ref = await threeFolders(f);
    await f.call('chats.folderDelete', { ref: ref.A });
    f.h.clock.now += 1;
    await f.call('chats.folderDelete', { ref: ref.B });
    assert.equal((await f.call('chats.folderUndo')).done, true);
    assert.deepEqual(names(f), ['B', 'C'], 'only B (the latest) came back, at its index in the list it was deleted from');
    assert.equal((await f.call('chats.folderUndo')).done, false, 'used once');
    await f.call('chats.folderDelete', { ref: ref.C });
    f.link.linked = false;
    assert.equal((await f.call('chats.folderUndo')).done, false, 'unlinked: nothing restored');
    f.link.linked = true;
    assert.deepEqual(names(f), ['B']);
  } finally { await f.cleanup(); }
});

test('MSGR-13.5 AC2 a phone edit that makes the restore inadmissible (the same name, case-insensitively) refuses the Undo whole; nothing changes', async () => {
  const f = await foldersFixture();
  try {
    const ref = await threeFolders(f);
    await f.call('chats.folderDelete', { ref: ref.B }); await f.settled();
    const phoneList = [...view(f), folder('bbbbbbbb-0000-4000-8000-000000000001', 'b')];
    await f.h.phoneSends([events.folderSync(f.h.clock.now + 1000, phoneList)]);
    const sends = f.h.sends().length;
    await assert.rejects(f.call('chats.folderUndo'), refused);
    assert.deepEqual([names(f), f.h.sends().length], [['A', 'C', 'b'], sends], 'never a partial restore');
    assert.equal((await f.call('chats.folderUndo')).done, false, 'the refused Undo is spent');
  } finally { await f.cleanup(); }
});

test('MSGR-13.5 AC2 offline: the delete and its Undo apply at once, are retained in order and reach the phone once each on reconnect', async () => {
  const f = await foldersFixture({ paired: false });
  let f2 = null;
  try {
    f.h.disconnect(); f.h.network.down = true;
    const { ref } = await f.call('chats.folderCreate', { name: 'Trips' });
    const created = deepCopy(view(f));
    assert.equal((await f.call('chats.folderDelete', { ref })).done, true);
    assert.equal((await f.call('chats.folderUndo')).done, true);
    assert.deepEqual([view(f), f.h.sends().length, readAccountProgress(f.h.store()).outbound.length], [created, 0, 3]);
    f2 = composeFolders(await f.h.relaunch());
    await f2.settled('relaunch: retained delete + undo re-sent on connect');
    const docs = (await f2.h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual(docs.map((d) => d.folders.map((x) => x.name)), [['Trips'], [], ['Trips']], 'create, delete, undo: in order, once each');
    assert.deepEqual(docs.at(-1).folders, created);
    assert.deepEqual(readAccountProgress(f2.h.store()).outbound, []);
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

test('AC1 unlinked or an unreadable account state: no write lands (done false / refused) and no user folder is listed', async () => {
  const f = await foldersFixture();
  try {
    await f.call('chats.folderCreate', { name: 'Work' });
    f.link.linked = false;
    assert.deepEqual(await f.call('chats.folderCreate', { name: 'Late' }), { schemaVersion: 1, done: false, ref: '' });
    const s = await f.call('chats.folders');
    assert.deepEqual([s.linked, s.tabs], [false, 0], 'unlinked: no tab is offered');
    f.link.linked = true;
    await f.h.store().put('profile', 'account-state', { format: 'msgr-account-state/9', versions: {} });
    await assert.rejects(f.call('chats.folderCreate', { name: 'Late' }), refused);
    assert.deepEqual((await f.tabs()).map((t) => t.kind), ['all', 'unread'], 'off-schema: fail closed, no user folder');
  } finally { await f.cleanup(); }
});

// MSGR-11.98-DESKTOP R1 (review nit 1): the Undo window is measured from when the delete APPLIED here, not from when the
// own-device send returned. The emit port below is account-sync.ts emit (local apply, then the send) with the injected clock
// moved on while it is awaited, as a slow seal / relay round trip would; the service is composed as main.ts composes it.
const slowEmit = (f, latencyMs) => createChatFolders({ store: () => f.h.store(), linked: () => true, ownAci: () => f.h.ctx.aci,
  members: () => f.h.chats.members(), now: () => f.h.clock.now,
  emit: async (event) => { const outcome = await f.h.account.emit(event); f.h.clock.now += latencyMs; return outcome; } });

test('MSGR-11.98 R1 send latency never extends the Undo window: 7000 ms spent in emit after the local apply leaves nothing to undo', async () => {
  const f = await foldersFixture();
  try {
    await threeFolders(f);
    const slow = slowEmit(f, 7000), id = view(f)[1].id, deletedAt = f.h.clock.now;
    assert.equal(await slow.remove(id), true);
    assert.deepEqual([names(f), f.h.clock.now], [['A', 'C'], deletedAt + 7000], 'applied, and the send took 7 s on the injected clock');
    await f.settled(); await f.h.phoneReads();
    const sends = f.h.sends().length, puts = f.h.accountPuts();
    assert.equal(await slow.undo(), false, '7 s after the delete applied: past the 5 s window, whatever the send took');
    await f.settled('expired undo');
    assert.deepEqual([names(f), f.h.sends().length, f.h.accountPuts(), await phoneGets(f)], [['A', 'C'], sends, puts, []], 'nothing written or sent');
  } finally { await f.cleanup(); }
});

test('MSGR-11.98 R1 positive control: with 4000 ms of send latency an Undo at once is still inside the window and restores the folder', async () => {
  const f = await foldersFixture();
  try {
    await threeFolders(f);
    const before = deepCopy(view(f)), slow = slowEmit(f, 4000);
    assert.equal(await slow.remove(before[1].id), true);
    f.h.clock.now += 999; // deletedAt + 4999
    assert.equal(await slow.undo(), true);
    assert.deepEqual(view(f), before, 'restored exactly');
  } finally { await f.cleanup(); }
});

// MSGR-11.77-DESKTOP (tests named MSGR-11.77, the MSGR-13.4 review nits; red on the pre-fix base: fixtures/folders/prefix-red.mjs
// <base> MSGR-11.77). The observation seams are test-side only: a JSON.parse / Array.prototype.includes spy installed around the
// call under test and removed in finally; nothing in production counts.
/** Runs `work` with `target[name]` wrapped so `seen(this, args)` decides which calls count; restores it before returning. */
async function counting(target, name, seen, work) {
  const original = target[name];
  let n = 0;
  target[name] = function (...args) { if (seen(this, args)) n++; return original.apply(this, args); };
  try { await work(); } finally { target[name] = original; }
  return n;
}

test('MSGR-11.77 N1 chats.folders polls over an unchanged account state build no folder list; any folder write does', async () => {
  const f = await foldersFixture();
  try {
    await threeFolders(f);
    const first = f.folders.folders(), stored = readAccountState(f.h.store()).versions.folders[1], revisions = [];
    const parses = await counting(JSON, 'parse', (_self, [text]) => text === stored, async () => {
      for (let poll = 0; poll < 5; poll++) revisions.push((await f.call('chats.folders')).revision);
    });
    assert.equal(parses, 0, 'five polls of the same account state parse the stored folder list no more (pre-fix: once per poll)');
    assert.deepEqual([f.folders.folders() === first, new Set(revisions).size], [true, 1], 'the same list, the same revision');
    assert.equal(Object.isFrozen(first[1].memberAcis), true, 'a shared list nobody can change');
    await f.call('chats.folderRename', { ref: (await f.tabs())[2].ref, name: 'Bee' });
    const renamed = f.folders.folders();
    assert.deepEqual([renamed === first, renamed.map((x) => x.name)], [false, ['A', 'Bee', 'C']], 'a write is seen at once');
    assert.notEqual((await f.call('chats.folders')).revision, revisions[0]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.77 N2 tabs() tests folder membership against one Set per folder: no member-array scan per row, the same tabs', async () => {
  const f = await foldersFixture();
  try {
    await threeFolders(f);
    const rows = f.h.chats.members(); // the members port answered once, so only chat-folders.ts runs inside tabs()
    const service = createChatFolders({ store: () => f.h.store(), linked: () => true, ownAci: () => f.h.ctx.aci, members: () => rows,
      emit: (event) => f.h.account.emit(event), now: () => f.h.clock.now });
    const held = new Set([alice, groupId]);
    let tabs = null;
    const scans = await counting(Array.prototype, 'includes', (self) => Array.isArray(self) && self.some((x) => held.has(x)), () => { tabs = service.tabs(); });
    assert.equal(scans, 0, 'no linear scan of a folder\'s members (pre-fix: one per listed row per folder)');
    assert.deepEqual(tabs.map((t) => [t.kind, t.name, [...t.rows].sort()]), [['all', '', [refs.alice, refs.group, refs.self].sort()], ['user', 'A', []],
      ['user', 'B', [refs.alice, refs.group].sort()], ['user', 'C', []], ['unread', '', []]]);
  } finally { await f.cleanup(); }
});
