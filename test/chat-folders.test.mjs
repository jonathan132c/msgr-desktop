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
