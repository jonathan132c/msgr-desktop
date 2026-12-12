// MSGR-14.6-DESKTOP: the messages.edit capability (registry schema, preload, the one renderer caller), the transcribed peer
// `edit` document against the PRODUCTION codec (msgr-ios docs/content-schema.md vector "Edit", verbatim), the receiver's
// 24 h rule, and the proposal record contracts/msgr-14-6-desktop.yaml.
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { decodePeerDocument, editOptional, editWire, encodeEdit, maxSendLength } from '../dist/main/messages-codec.js';
import { editInWindow, editWindowMs, editableNow } from '../dist/main/message-edit.js';
import { pad } from '../dist/main/sync-codec.js';
import { searchBoundary } from '../dist/main/search-boundary.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const padded = (text) => pad(Buffer.from(text, 'utf8'));

test('the registry gains exactly messages.edit, last: opaque row + message refs and the text in; a flag and a state out; no id, aci or key field', async () => {
  assert.deepEqual(Object.keys(capabilities).slice(-88, -87), ['messages.edit']); // MSGR-14.8-DESKTOP appended messages.pin / messages.pins, MSGR-14.9-DESKTOP the three timer channels, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.* after them
  assert.deepEqual(capabilities['messages.edit'], { request: { ref: 'string', messageRef: 'string', text: 'string' },
    response: { schemaVersion: 'number', edited: 'boolean', state: 'string' } });
  for (const field of [...Object.keys(capabilities['messages.edit'].request), ...Object.keys(capabilities['messages.edit'].response)]) {
    assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation|author|timestamp/i, field);
  }
  assert.equal(capabilities['messages.list'].response.editable, 'boolean');
  assert.equal(capabilities['messages.list'].response.edited, 'boolean');
  // MSGR-12.13-DESKTOP's four onboarding channels follow it.
  assert.match(await read('src/preload/preload.cjs'), /'typing\.status', 'messages\.edit',\n {2}'onboarding\.status', 'onboarding\.username', 'onboarding\.claim', 'onboarding\.complete', 'chats\.pin', 'chats\.delete', 'chats\.disbandAllowed', 'chats\.disband',\n {2}'preview\.generate', 'preview\.cancel', 'preview\.card',\n {2}'messages\.react', 'messages\.pin', 'messages\.pins', 'chats\.timer', 'chats\.setTimer', 'settings\.setDefaultTimer', 'chats\.report', 'messages\.delete',\n {2}'username\.status', 'username\.check', 'username\.change', 'username\.copyLink', 'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
});

test('compose.js is the only renderer script that invokes messages.edit, and it reaches no storage, network or log', async () => {
  const dir = new URL('../src/renderer/', import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.js'))) {
    const source = await readFile(new URL(file, dir), 'utf8');
    assert.equal(/messages\.edit/.test(source), file === 'compose.js', file);
  }
  assert.doesNotMatch(await read('src/renderer/compose.js'), /console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML/);
});

test('consumed edit: the production encoder writes the content-schema.md "Edit" vector byte for byte (129 bytes, padded 160), and reads it back strictly', () => {
  const vector = '{"body":"Yes, reading it now. Sending notes at 9.","kind":"edit","targetTimestamp":1800000240000,"timestamp":1800000540000,"v":1}';
  assert.equal(Buffer.byteLength(vector), 129);
  const bytes = encodeEdit(1800000540000, 1800000240000, 'Yes, reading it now. Sending notes at 9.');
  assert.deepEqual(bytes, padded(vector));
  assert.equal(bytes.length, 160);
  assert.deepEqual(decodePeerDocument(padded(vector)), { kind: 'edit', timestamp: 1800000540000, targetTimestamp: 1800000240000, body: 'Yes, reading it now. Sending notes at 9.' });
  // Reading rules: any key order, unknown fields ignored; a mistyped field is malformed (null), never `other`.
  assert.deepEqual(decodePeerDocument(padded('{"v":1,"timestamp":5,"kind":"edit","body":"b","targetTimestamp":4,"x":1}')), { kind: 'edit', timestamp: 5, targetTimestamp: 4, body: 'b' });
  for (const bad of ['{"body":"b","kind":"edit","timestamp":5,"v":1}', '{"body":"b","kind":"edit","targetTimestamp":"4","timestamp":5,"v":1}',
    '{"body":"","kind":"edit","targetTimestamp":4,"timestamp":5,"v":1}', '{"body":7,"kind":"edit","targetTimestamp":4,"timestamp":5,"v":1}',
    '{"body":"b","kind":"edit","targetTimestamp":-4,"timestamp":5,"v":1}']) assert.equal(decodePeerDocument(padded(bad)), null, bad);
  for (const [ts, target, body] of [[1, 0, ''], [1, 0, '   '], [1, 0, 'x'.repeat(maxSendLength + 1)], [-1, 0, 'ok'], [1, 1.5, 'ok']]) {
    assert.throws(() => encodeEdit(ts, target, body), /edit refused/);
  }
  assert.deepEqual(Object.keys(editWire), ['v', 'edit.kind', 'edit.timestamp', 'edit.targetTimestamp', 'edit.body']);
  assert.deepEqual([...editOptional], []);
});

test('the 24 h rules: a receiver accepts an edit at most 86 400 000 ms after its target (document times); a sender only strictly before 24 h', () => {
  const T = 1_800_000_000_000, own = '11111111-1111-4111-8111-111111111111';
  assert.equal(editWindowMs, 86_400_000);
  assert.deepEqual([editInWindow(T, T), editInWindow(T + editWindowMs, T), editInWindow(T + editWindowMs + 1, T), editInWindow(T - 1, T)], [true, true, false, false]);
  const mine = { id: `${own}:${T}`, at: T, outgoing: true };
  assert.deepEqual([editableNow(mine, own, T + editWindowMs - 1), editableNow(mine, own, T + editWindowMs), editableNow(mine, own, T + 2 * editWindowMs)], [true, false, false]);
  assert.equal(editableNow({ ...mine, outgoing: false }, own, T + 1), false, 'never an incoming message');
  assert.equal(editableNow({ ...mine, id: `22222222-2222-4222-8222-222222222222:${T}` }, own, T + 1), false, 'never another author\'s id');
});

test('record: owns exactly messages.edit, consumes the transcribed edit document and sentSync, names its gaps', async () => {
  const record = parseYamlSubset(await read('contracts/msgr-14-6-desktop.yaml'));
  assert.equal(record.key, 'MSGR-14.6-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['messages.edit'], registrationApi: false, recoveryKeyApi: false });
  assert.match(record.consumes.edit, /\{v, kind, timestamp, targetTimestamp, body\}/);
  assert.equal(record.exposes, undefined, 'no new wire is proposed');
  for (const gap of ['groupEdit', 'editArrivalSlack', 'editHistory', 'replyIdentity', 'phoneConvergence']) assert.ok(record.prerequisites[gap], gap);
});

test('messages.open: an own attachment row is never editable, and the steady poll of an unchanged chat reads no attachment record', () => {
  const chatRef = 'c'.repeat(32), text = 'a'.repeat(32), file = 'f'.repeat(32), reads = [];
  let now = 1000, fileRevision = 0;
  const transcript = { revision: 3, focus: -1, messages: [{ messageRef: text, text: 'hi', at: 0, outgoing: true }, { messageRef: file, text: '', at: 0, outgoing: true }] };
  const files = { row: (ref) => { reads.push(ref); return ref === file ? { fileLabel: 'f.pdf', sizeLabel: '1 KB', state: 'sent' } : null; }, revision: () => fileRevision };
  const handlers = searchBoundary(() => ({ transcript: () => transcript }), () => ({ rows: () => [{ ref: chatRef, title: 'A' }] }), () => now, () => null, () => files);
  const open = () => { const o = handlers['messages.open']({ chatRef, messageRef: '' }); return [o.revision, [0, 1].map((index) => handlers['messages.list']({ index }).editable)]; };
  const [first, editable] = open();
  assert.deepEqual(editable, [true, false], 'the text is editable, the attachment never');
  const settled = reads.length;
  for (let i = 0; i < 3; i++) { now += 1000; assert.equal(open()[0], first, 'unchanged revision'); }
  assert.equal(reads.length, settled, 'no attachment record read while nothing changed');
  fileRevision = 1; open();
  assert.ok(reads.length > settled, 'a change in the window re-reads');
  now = editWindowMs; assert.deepEqual(open()[1], [false, false], 'at 24 h nothing is editable');
});
