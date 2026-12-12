// MSGR-13.4-DESKTOP capabilities through the production dispatcher (security.ts dispatchCapability) over
// chat-folders-boundary.ts, chat-folders.ts and chats.ts on state written only by production writers
// (fixtures/folders/state.mjs): the registry entries and their exact flat schemas, malformed / foreign-sender refusals, the
// per-launch opaque folder refs, and the rule that no aci, groupId, conversation id or synced folder id ever crosses.
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountView } from '../dist/main/account-sync-reducers.js';
import { chatFoldersBoundary } from '../dist/main/chat-folders-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { alice, composeFolders, entrypoint, foldersFixture, groupId, refs } from './fixtures/folders/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const folderChannels = Object.freeze(['chats.folders', 'chats.folder', 'chats.folderCreate', 'chats.folderRename', 'chats.folderReorder',
  'chats.folderDelete', 'chats.folderMove']);

test('the registry gains exactly the seven chats.folder* channels: typed, flat, no id, aci, group, hash or key field', async () => {
  // Followed only by the three MSGR-13.6-DESKTOP request channels (test/chat-requests-capability.test.mjs pins them).
  // (Then the composer three, the six attachments, MSGR-14.20-DESKTOP's attachments.thumbnail, MSGR-14.11-DESKTOP's
  // attachments.image, MSGR-14.12-DESKTOP's attachments.animation, MSGR-15.2-DESKTOP's three safety.* channels, messages.openUrl,
  // MSGR-14.2-DESKTOP's messages.read, the MSGR-14.3-DESKTOP typing pair, MSGR-14.6-DESKTOP's messages.edit and MSGR-12.13-DESKTOP's
  // four onboarding.* channels.) MSGR-13.5-DESKTOP's chats.folderUndo directly follows them (the test below pins it);
  // MSGR-13.7-DESKTOP's chats.pin / chats.delete, then MSGR-14.16-DESKTOP's three preview.* channels come last.
  assert.deepEqual(Object.keys(capabilities).slice(-120, -113), folderChannels); // MSGR-14.8-DESKTOP appended messages.pin / messages.pins, MSGR-14.9-DESKTOP the three timer channels, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*, then MSGR-16.12-DESKTOP about.* after them
  assert.equal(Object.keys(capabilities).at(-113), 'chats.folderUndo'); // MSGR-15.9-DESKTOP's six call.* channels, then MSGR-15.14-DESKTOP's four calls.* close the registry; MSGR-15.6-DESKTOP appended two more; MSGR-23.20-DESKTOP stories.post moved it one more; MSGR-15.3-DESKTOP's four groups.* channels, then MSGR-15.4-DESKTOP's five, last // MSGR-16.9-DESKTOP appended backups.status, then MSGR-16.5-DESKTOP appearance.*, then MSGR-14.24-DESKTOP voice.*, then MSGR-23.4-DESKTOP the stories trio, then MSGR-16.1-DESKTOP privacy.*, then MSGR-19.6-DESKTOP notify.next, then MSGR-15.18-DESKTOP profiles.view and MSGR-15.1-DESKTOP's three profile editor channels
  const done = { schemaVersion: 'number', done: 'boolean' };
  assert.deepEqual(Object.fromEntries(folderChannels.map((c) => [c, capabilities[c]])), {
    'chats.folders': { request: {}, response: { schemaVersion: 'number', linked: 'boolean', tabs: 'number', revision: 'number' } },
    'chats.folder': { request: { index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', ref: 'string', kind: 'string', name: 'string', chats: 'number', rows: 'string' } },
    'chats.folderCreate': { request: { name: 'string' }, response: { schemaVersion: 'number', done: 'boolean', ref: 'string' } },
    'chats.folderRename': { request: { ref: 'string', name: 'string' }, response: done },
    'chats.folderReorder': { request: { refs: 'string' }, response: done },
    'chats.folderDelete': { request: { ref: 'string' }, response: done },
    'chats.folderMove': { request: { rowRef: 'string', folderRef: 'string' }, response: done } });
  for (const channel of folderChannels) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|group|hash|number|phone|uuid|guid|key|^id$|conversation|member/i, `${channel}.${field}`);
    }
  }
  assert.match(await read('src/preload/preload.cjs'), /'chats\.layout', 'chats\.setLayout',\n {2}'chats\.folders', 'chats\.folder', 'chats\.folderCreate', 'chats\.folderRename', 'chats\.folderReorder', 'chats\.folderDelete', 'chats\.folderMove', 'chats\.folderUndo',\n/);
  assert.match(await read('src/main/main.ts'), /\.\.\.chatFoldersBoundary\(\(\) => chatFolders\), \.\.\.messagesBoundary\(\(\) => messages, \(\) => receipts\),/, 'main.ts serves the folder table');
});

// MSGR-13.5-DESKTOP: chats.folderUndo, the one new channel (the slot it restores lives in the main process only).
test('MSGR-13.5 chats.folderUndo: {} in, {schemaVersion, done} out, both REQUIRED; a response without done is refused, not relayed', async () => {
  assert.deepEqual(capabilities['chats.folderUndo'], { request: {}, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.match(await read('src/preload/preload.cjs'), /'chats\.folderDelete', 'chats\.folderMove', 'chats\.folderUndo',\n/);
  const call = (response) => dispatchCapability({ 'chats.folderUndo': () => response }, { senderUrl: entrypoint, entrypoint, channel: 'chats.folderUndo', payload: {} });
  assert.deepEqual(await call({ schemaVersion: 1, done: false }), { schemaVersion: 1, done: false });
  for (const off of [{ schemaVersion: 1 }, { schemaVersion: 1, done: 'false' }, { schemaVersion: 1, done: null }, { schemaVersion: 1, done: true, ref: 'x' }]) {
    await assert.rejects(call(off), /capability refused/, JSON.stringify(off));
  }
});

test('MSGR-13.5 chats.folderUndo takes nothing: any field (a ref, a name, an id) refuses the whole call and restores nothing', async () => {
  const f = await foldersFixture();
  try {
    const { ref } = await f.call('chats.folderCreate', { name: 'Work' });
    await f.call('chats.folderDelete', { ref }); await f.settled();
    const id = 'aaaaaaaa-0000-4000-8000-000000000001', sends = f.h.sends().length;
    for (const payload of [{ ref }, { name: 'Work' }, { id }, { ref: 'all' }, null, []]) {
      await assert.rejects(f.call('chats.folderUndo', payload), /capability refused/, JSON.stringify(payload));
    }
    await assert.rejects(f.call('chats.folderUndo', {}, 'https://example.com/'), /capability refused/, 'foreign sender');
    assert.deepEqual([f.h.sends().length, accountView(f.h.store()).folders], [sends, []], 'nothing restored by a refused call');
    assert.deepEqual(await f.call('chats.folderUndo'), { schemaVersion: 1, done: true }, 'the well-formed call still can');
  } finally { await f.cleanup(); }
});

test('MSGR-13.5 the fixed tabs cannot be deleted through the dispatcher: chats.folderDelete {ref: all | unread} is refused whole', async () => {
  const f = await foldersFixture();
  try {
    await f.call('chats.folderCreate', { name: 'Work' }); await f.settled();
    const sends = f.h.sends().length;
    for (const ref of ['all', 'unread', 'All', '']) await assert.rejects(f.call('chats.folderDelete', { ref }), /capability refused/, ref);
    assert.deepEqual([(await f.tabs()).map((t) => t.kind), f.h.sends().length, (await f.call('chats.folderUndo')).done], [['all', 'user', 'unread'], sends, false]);
  } finally { await f.cleanup(); }
});

test('malformed payloads and a foreign sender are refused before the boundary runs: nothing is written or sent', async () => {
  const f = await foldersFixture();
  try {
    const { ref } = await f.call('chats.folderCreate', { name: 'Work' });
    await f.settled();
    const sends = f.h.sends().length, puts = f.h.accountPuts();
    const bad = [['chats.folderCreate', {}], ['chats.folderCreate', { name: 7 }], ['chats.folderCreate', { name: 'X', id: 'aaaaaaaa-0000-4000-8000-000000000001' }],
      ['chats.folderRename', { ref }], ['chats.folderRename', { ref, name: ['X'] }], ['chats.folderReorder', { refs: [ref] }],
      ['chats.folderDelete', { ref, force: true }], ['chats.folderMove', { rowRef: refs.alice }], ['chats.folderMove', { rowRef: refs.alice, folderRef: ref, aci: alice }],
      ['chats.folder', { index: '0' }], ['chats.folders', { all: true }]];
    for (const [channel, payload] of bad) await assert.rejects(f.call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload)}`);
    await assert.rejects(f.call('chats.folderDelete', { ref }, 'https://example.com/'), /capability refused/, 'foreign sender');
    await assert.rejects(f.call('chats.folderCreate', { name: 'Y' }, 'file:///app/dist/renderer/index.html?x=1'), /capability refused/, 'entrypoint with a query');
    assert.deepEqual([f.h.sends().length, f.h.accountPuts(), accountView(f.h.store()).folders.map((x) => x.name)], [sends, puts, ['Work']]);
    assert.deepEqual(await f.call('chats.folder', { index: 99 }), { schemaVersion: 1, found: false, ref: '', kind: '', name: '', chats: 0, rows: '' });
  } finally { await f.cleanup(); }
});

test('folder refs are opaque and per launch: never the synced folder id, and a ref from an earlier launch is refused', async () => {
  const f = await foldersFixture();
  let f2 = null;
  try {
    const { ref } = await f.call('chats.folderCreate', { name: 'Work' });
    await f.settled();
    const id = accountView(f.h.store()).folders[0].id;
    assert.match(ref, /^[0-9a-f]{32}$/); assert.equal(id.replace(/-/g, '').includes(ref), false);
    assert.equal((await f.tabs())[1].ref, ref, 'the tab and the create answer agree within a launch');
    await assert.rejects(f.call('chats.folderDelete', { ref: id }), /capability refused/, 'the synced id is not a ref');
    f2 = composeFolders(await f.h.relaunch());
    const again = (await f2.tabs())[1].ref;
    assert.notEqual(again, ref, 'a new launch, a new key');
    await assert.rejects(f2.call('chats.folderDelete', { ref }), /capability refused/, 'a stale ref names nothing');
    assert.equal((await f2.call('chats.folderDelete', { ref: again })).done, true);
  } finally { if (f2) await f2.h.cleanup(); else await f.cleanup(); }
});

test('no boundary answer carries an aci, groupId, conversation id or synced folder id (byte scan over every response)', async () => {
  const f = await foldersFixture();
  try {
    const work = (await f.call('chats.folderCreate', { name: 'Work' })).ref;
    for (const rowRef of [refs.alice, refs.group, refs.self]) await f.call('chats.folderMove', { rowRef, folderRef: work });
    await f.call('chats.folderCreate', { name: 'Home' });
    await f.call('chats.folderReorder', { refs: (await f.tabs()).filter((t) => t.kind === 'user').map((t) => t.ref).reverse().join(' ') });
    await f.tabs(); await f.call('chats.folderRename', { ref: work, name: 'Office' }); await f.tabs();
    // MSGR-13.5-DESKTOP: the delete and its Undo answer nothing more (and the restored tab only its per-launch ref).
    await f.call('chats.folderDelete', { ref: work }); await f.tabs(); await f.call('chats.folderUndo'); await f.tabs();
    await f.settled();
    const ids = accountView(f.h.store()).folders.map((x) => x.id);
    const text = f.responses.join('\n');
    for (const secret of [alice, groupId, f.h.ctx.aci, 'conv-alice', 'conv-group', 'note-to-self', ...ids, ...ids.map((x) => x.replace(/-/g, ''))]) {
      assert.equal(text.includes(secret), false, `leaked ${secret}`);
    }
    assert.ok(text.includes(refs.alice) && text.includes('Office'), 'canary: the scan read real answers');
  } finally { await f.cleanup(); }
});

// MSGR-11.77-DESKTOP N3 (review nit): the boundary composed over the production service with ONE test-side seam, a count of
// the service's folders() reads (the full converged-list path every relayed ref used to repeat).
test('MSGR-11.77 N3 a write resolves every relayed folder ref against ONE live-folder read; an unknown ref still refuses the whole call', async () => {
  const f = await foldersFixture();
  try {
    for (const name of ['A', 'B', 'C']) await f.call('chats.folderCreate', { name });
    await f.settled();
    let reads = 0;
    const counted = Object.freeze({ ...f.folders, folders: () => { reads++; return f.folders.folders(); } });
    const handlers = chatFoldersBoundary(() => counted);
    const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const { tabs } = await call('chats.folders'), user = [];
    for (let index = 0; index < tabs; index++) { const t = await call('chats.folder', { index }); if (t.kind === 'user') user.push(t.ref); }
    const names = () => accountView(f.h.store()).folders.map((x) => x.name);
    reads = 0;
    assert.deepEqual(await call('chats.folderReorder', { refs: [...user].reverse().join(' ') }), { schemaVersion: 1, done: true });
    assert.deepEqual([reads, names()], [1, ['C', 'B', 'A']], 'three refs, one read (pre-fix: one per ref)');
    reads = 0;
    await assert.rejects(call('chats.folderReorder', { refs: [user[2], user[1], 'f'.repeat(32)].join(' ') }), /capability refused/, 'an unknown ref');
    assert.deepEqual([reads, names()], [1, ['C', 'B', 'A']], 'refused whole, nothing reordered');
    reads = 0;
    await assert.rejects(call('chats.folderReorder', { refs: [user[2], 'all', user[0]].join(' ') }), /capability refused/, 'a fixed ref');
    assert.equal(reads, 1);
    reads = 0;
    assert.deepEqual(await call('chats.folderRename', { ref: user[0], name: 'Aye' }), { schemaVersion: 1, done: true });
    assert.deepEqual([reads, names()], [1, ['C', 'B', 'Aye']], 'a single-ref write reads once too');
    reads = 0;
    await assert.rejects(call('chats.folderDelete', { ref: 'not-a-ref' }), /capability refused/);
    assert.equal(reads, 0, 'a malformed ref is refused before any read, as before');
  } finally { await f.cleanup(); }
});
