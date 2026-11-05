// MSGR-13.4-DESKTOP capabilities through the production dispatcher (security.ts dispatchCapability) over
// chat-folders-boundary.ts, chat-folders.ts and chats.ts on state written only by production writers
// (fixtures/folders/state.mjs): the registry entries and their exact flat schemas, malformed / foreign-sender refusals, the
// per-launch opaque folder refs, and the rule that no aci, groupId, conversation id or synced folder id ever crosses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountView } from '../dist/main/account-sync-reducers.js';
import { capabilities } from '../dist/main/security.js';
import { alice, composeFolders, foldersFixture, groupId, refs } from './fixtures/folders/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const folderChannels = Object.freeze(['chats.folders', 'chats.folder', 'chats.folderCreate', 'chats.folderRename', 'chats.folderReorder',
  'chats.folderDelete', 'chats.folderMove']);

test('the registry gains exactly the seven chats.folder* channels: typed, flat, no id, aci, group, hash or key field', async () => {
  // Followed only by the three MSGR-13.6-DESKTOP request channels (test/chat-requests-capability.test.mjs pins them).
  // (Then the composer three, the six attachments, MSGR-14.20-DESKTOP's attachments.thumbnail, MSGR-14.11-DESKTOP's
  // attachments.image, MSGR-15.2-DESKTOP's three safety.* channels, messages.openUrl, MSGR-14.2-DESKTOP's messages.read, the
  // MSGR-14.3-DESKTOP typing pair and MSGR-14.6-DESKTOP's messages.edit.)
  assert.deepEqual(Object.keys(capabilities).slice(-33, -26), folderChannels);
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
  assert.match(await read('src/preload/preload.cjs'), /'chats\.layout', 'chats\.setLayout',\n {2}'chats\.folders', 'chats\.folder', 'chats\.folderCreate', 'chats\.folderRename', 'chats\.folderReorder', 'chats\.folderDelete', 'chats\.folderMove',\n/);
  assert.match(await read('src/main/main.ts'), /\.\.\.chatFoldersBoundary\(\(\) => chatFolders\), \.\.\.messagesBoundary\(\(\) => messages, \(\) => receipts\),/, 'main.ts serves the folder table');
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
    await f.settled();
    const ids = accountView(f.h.store()).folders.map((x) => x.id);
    const text = f.responses.join('\n');
    for (const secret of [alice, groupId, f.h.ctx.aci, 'conv-alice', 'conv-group', 'note-to-self', ...ids, ...ids.map((x) => x.replace(/-/g, ''))]) {
      assert.equal(text.includes(secret), false, `leaked ${secret}`);
    }
    assert.ok(text.includes(refs.alice) && text.includes('Office'), 'canary: the scan read real answers');
  } finally { await f.cleanup(); }
});
