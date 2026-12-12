// MSGR-14.7-DESKTOP: the messages.delete capability (registry schema, preload, main.ts wiring, the one renderer caller), the
// consumed PUBLISHED deleteSync against the production account-state codec (no kind or field added), the service's refusals
// over controlled ports, and the proposal record contracts/msgr-14-7-desktop.yaml.
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { accountEventKinds, accountStateWire, decodeAccountDocument, encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { accountNamespace, accountStateRecordId, applyAccountEvent } from '../dist/main/account-sync-reducers.js';
import { createMessageDeletes, findDeleteTarget, purgeDeleted } from '../dist/main/message-delete.js';
import { messageDeleteBoundary } from '../dist/main/message-delete-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { entrypoint } from './fixtures/unlink/harness.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const AUTHOR = '11111111-1111-4111-8111-111111111111', CHAT = 'c'.repeat(32), MESSAGE = 'a'.repeat(32), OTHER = 'b'.repeat(32);

test('the registry gains exactly messages.delete (after MSGR-14.5-DESKTOP messages.react, MSGR-14.8-DESKTOP messages.pin / messages.pins, the MSGR-14.9-DESKTOP timer channels and MSGR-15.8-DESKTOP chats.report; followed only by MSGR-16.4-DESKTOP username.*): opaque row + message refs in; a flag and a state out; no id, aci or key field', async () => {
  assert.deepEqual(Object.keys(capabilities).slice(-69, -68), ['messages.delete']);
  assert.deepEqual(capabilities['messages.delete'], { request: { ref: 'string', messageRef: 'string' }, response: { schemaVersion: 'number', deleted: 'boolean', state: 'string' } });
  for (const field of [...Object.keys(capabilities['messages.delete'].request), ...Object.keys(capabilities['messages.delete'].response)]) {
    assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation|author|timestamp/i, field);
  }
  assert.match(await read('src/preload/preload.cjs'), /'preview\.generate', 'preview\.cancel', 'preview\.card',\n {2}'messages\.react', 'messages\.pin', 'messages\.pins', 'chats\.timer', 'chats\.setTimer', 'settings\.setDefaultTimer', 'chats\.report', 'messages\.delete',\n {2}'username\.status', 'username\.check', 'username\.change', 'username\.copyLink', 'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  const main = await read('src/main/main.ts');
  assert.match(main, /\.\.\.messageDeleteBoundary\(\(\) => messageDeletes\),\n/,'main.ts serves the channel through the composed service');
  assert.match(main, /createMessageDeletes\(\{[^]*?emit: \(event\) => accountSync\.emit\(event\)/, 'its only way out is the account sync');
});

test('delete.js is the only renderer script that invokes messages.delete, and it reaches no storage, network or log', async () => {
  const dir = new URL('../src/renderer/', import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.js'))) {
    assert.equal(/messages\.delete/.test(await readFile(new URL(file, dir), 'utf8')), file === 'delete.js', file);
  }
  const source = await read('src/renderer/delete.js');
  assert.doesNotMatch(source, /console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML/);
  assert.match(source, /event\.isTrusted !== true \|\| asking === null\) return;/, 'only a trusted Delete click deletes');
  assert.match(await read('src/renderer/index.html'), /<script src="\.\/preview\.js" defer><\/script><script src="\.\/reactions\.js" defer><\/script><script src="\.\/pins\.js" defer><\/script><script src="\.\/delete\.js" defer><\/script><script src="\.\/toasts\.js" defer><\/script><\/head>/);
});

test('consumed deleteSync: the PUBLISHED closed-inventory kind, written by the production codec and read back strictly; no kind or field added', () => {
  assert.ok(accountEventKinds.includes('deleteSync'));
  assert.deepEqual(Object.entries(accountStateWire).filter(([k]) => k.startsWith('deleteSync.')).map(([, v]) => v), ['kind', 'timestamp', 'targetAuthorAci', 'targetTimestamp']);
  const event = { v: 1, kind: 'deleteSync', timestamp: 1_800_000_000_500, targetAuthorAci: AUTHOR, targetTimestamp: 1_800_000_000_000 };
  const bytes = encodeAccountDocument(event);
  assert.deepEqual(decodeAccountDocument(bytes), event);
  const forged = (() => { try { return decodeAccountDocument(encodeAccountDocument({ ...event, targetAuthorAci: 'conv-alice' })); } catch { return null; } })();
  assert.equal(forged, null, 'only an aci names the author (refused to encode, or read back as malformed)');
});

/** The service over controlled ports: one listed chat CHAT whose transcript holds MESSAGE (<AUTHOR>:<ts>); `emitted` records every event. */
function service({ ready = true, id = `${AUTHOR}:1800000000000`, outcome = 'sent', reducerPurges = false, candidates = ['conv-1'] } = {}) {
  const emitted = [], deleted = [];
  const transcript = (chatRef, ref) => (chatRef === CHAT ? { revision: '1', focus: ref === MESSAGE ? 0 : -1, messages: [{ messageRef: MESSAGE, id, at: 1, text: 't', outgoing: false }] } : null);
  const store = { get: () => undefined, put: async () => { throw new Error('nothing to null'); } };
  // ONE history port, as main.ts hands the same search instance to the service and to the account-sync reducers.
  const history = { transcript, deleteMessage: async (c, m) => { deleted.push([c, m]); return true; } };
  const deletes = createMessageDeletes({ ready: () => (ready ? { ownAci: AUTHOR, store } : null), members: () => [{ row: { ref: CHAT }, id: 'conv-1' }],
    history: () => history, activity: () => null,
    // `reducerPurges`: the deleteSync reducer's effect (account-sync.ts emit applies it locally first) purges the message itself.
    emit: async (event) => { emitted.push(event); if (reducerPurges) await purgeDeleted({ store, history, activity: null }, candidates, id, false); return outcome; },
    now: () => 1_800_000_000_500 });
  const handlers = messageDeleteBoundary(() => deletes);
  return { emitted, deleted, call: (payload, senderUrl = entrypoint) => dispatchCapability(handlers, { senderUrl, entrypoint, channel: 'messages.delete', payload }) };
}

test('the service re-derives the target and emits ONE deleteSync naming its author and timestamp; it then purges the chat it was deleted from', async () => {
  const s = service();
  assert.deepEqual(await s.call({ ref: CHAT, messageRef: MESSAGE }), { schemaVersion: 1, deleted: true, state: 'deleted' });
  assert.deepEqual(s.emitted, [{ v: 1, kind: 'deleteSync', timestamp: 1_800_000_000_500, targetAuthorAci: AUTHOR, targetTimestamp: 1_800_000_000_000 }]);
  assert.deepEqual(s.deleted, [['conv-1', `${AUTHOR}:1800000000000`]]);
});

test('when the deleteSync reducer already purged the message, the service runs NO second history pass over the chat', async () => {
  const s = service({ reducerPurges: true });
  assert.deepEqual(await s.call({ ref: CHAT, messageRef: MESSAGE }), { schemaVersion: 1, deleted: true, state: 'deleted' });
  assert.deepEqual(s.deleted, [['conv-1', `${AUTHOR}:1800000000000`]], 'one deleteMessage: the reducer\'s; none after it');
});

test('MSGR-14.7 AC1: the same <author>:<ts> live in another chat (a peer reusing its timestamp) is never deleted; only the chat it was deleted from loses it', async () => {
  // The reducer's candidates put the peer's direct chat ahead of the group the user deleted from; both hold the id live.
  const s = service({ reducerPurges: true, candidates: ['conv-direct', 'conv-1'] });
  assert.deepEqual(await s.call({ ref: CHAT, messageRef: MESSAGE }), { schemaVersion: 1, deleted: true, state: 'deleted' });
  assert.deepEqual(s.deleted, [['conv-1', `${AUTHOR}:1800000000000`]], 'the selected chat purged, the other chat\'s message untouched');
});

test('the deleteSync effect probes only the chats the message can be in: a 1:1 text this account sent (its sent: key) is looked for in that one chat', async () => {
  const own = AUTHOR, peer = '22222222-2222-4222-8222-222222222222', ts = 1_800_000_000_000;
  for (const [destination, expected] of [[peer, ['direct:' + peer]], [own, ['noteToSelf:' + own]]]) {
    const records = new Map([[`${accountNamespace}/${accountStateRecordId}`, { format: 'msgr-account-state/1', versions: { [`sent:${own}:${ts}`]: [ts, destination] } }]]);
    const store = { get: (ns, id) => records.get(`${ns}/${id}`), put: async (ns, id, v) => { records.set(`${ns}/${id}`, v); } };
    const probed = [];
    const history = { recordMessageHistory: async () => 0, deleteMessage: async (c) => { probed.push(c); return false; } };
    const drafts = { conversationFor: (scope, target) => `${scope}:${target}`, saveDraft: async () => undefined, listed: () => ['listed-1', 'listed-2'] };
    assert.equal(await applyAccountEvent({ store, ownAci: own, history, activity: null, drafts },
      { v: 1, kind: 'deleteSync', timestamp: ts + 1, targetAuthorAci: own, targetTimestamp: ts }), 'applied');
    assert.deepEqual(probed, expected, `sent to ${destination === own ? 'Note to Self' : 'the peer'}: no other listed chat is scanned`);
  }
});

test('forged or doubtful requests are refused WHOLE before anything is emitted; unlinked / refused emits are `unavailable`; an unnameable id `unsupported`', async () => {
  const s = service();
  for (const [payload, sender = entrypoint] of [[{ ref: CHAT, messageRef: OTHER }], [{ ref: OTHER, messageRef: MESSAGE }], [{ ref: 'x', messageRef: MESSAGE }], [{ ref: CHAT, messageRef: 'A'.repeat(32) }],
    [{ ref: CHAT }], [{ ref: CHAT, messageRef: MESSAGE, author: AUTHOR }], [{ ref: CHAT, messageRef: MESSAGE }, 'https://evil.example/']]) {
    await assert.rejects(s.call(payload, sender), /capability refused/, JSON.stringify(payload));
  }
  assert.deepEqual([s.emitted, s.deleted], [[], []]);
  for (const [options, state] of [[{ ready: false }, 'unavailable'], [{ outcome: 'refused' }, 'unavailable'], [{ outcome: 'unlinked' }, 'unavailable'], [{ id: 'conv-x:12' }, 'unsupported']]) {
    const t = service(options);
    assert.deepEqual(await t.call({ ref: CHAT, messageRef: MESSAGE }), { schemaVersion: 1, deleted: false, state }, JSON.stringify(options));
    assert.deepEqual(t.deleted, [], 'nothing purged');
  }
  assert.equal(findDeleteTarget({ transcript: () => null }, CHAT, MESSAGE), null);
});

test('record: owns exactly messages.delete, consumes the published deleteSync, proposes no wire, names its gaps', async () => {
  const record = parseYamlSubset(await read('contracts/msgr-14-7-desktop.yaml'));
  assert.equal(record.key, 'MSGR-14.7-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['messages.delete'], registrationApi: false, recoveryKeyApi: false });
  assert.match(record.consumes.deleteSync, /\{v, kind, timestamp, targetAuthorAci, targetTimestamp\}/);
  assert.equal(record.exposes, undefined, 'no new wire is proposed');
  for (const gap of ['notification', 'attachmentCiphertext', 'artboard', 'phoneConvergence']) assert.ok(record.prerequisites[gap], gap);
});
