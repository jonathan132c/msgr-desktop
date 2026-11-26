// MSGR-13.7-DESKTOP: the registry, preload and composition pins of chats.pin / chats.delete, whole-call refusals through the
// production dispatcher, and the blackboard proposal contracts/msgr-13-7-desktop.yaml against the PRODUCTION codec
// (dist/main/account-sync-codec.js): every field/wire fact of the proposed msgr-linked-conversation-pin-v1 is the decoder's
// exported name, optionality, nullability and exact enum spelling, the production encoder writes the canonical bytes, the
// published MSGR-7.5-IOS inventory stays exactly as transcribed, and no local-only deletion kind exists at all.
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/chat-actions-boundary.js';
import { accountEventKinds, accountFamilies, accountStateWire, conversationPinEnums, conversationPinKinds, conversationPinNullable, conversationPinOptional,
  conversationPinWire, decodeAccountDocument, encodeAccountDocument, refusalOf } from '../dist/main/account-sync-codec.js';
import { accountReducers } from '../dist/main/account-sync-reducers.js';
import { capabilities } from '../dist/main/security.js';
import { pad, paddingBlock } from '../dist/main/sync-codec.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { actionsFixture, refs } from './fixtures/chat-actions/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const record = parseYamlSubset(await read('contracts/msgr-13-7-desktop.yaml'));
const refused = /capability refused/;

test('the registry gains exactly chats.pin and chats.delete (followed only by MSGR-14.16-DESKTOP preview.*): a row ref (+ onTop) in, a done flag out, no id, aci or key field', () => {
  assert.deepEqual(Object.keys(capabilities).slice(-36, -34), ['chats.pin', 'chats.delete']); // MSGR-14.8-DESKTOP appended messages.pin / messages.pins, MSGR-14.9-DESKTOP the three timer channels, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*, then MSGR-16.12-DESKTOP about.* after them
  assert.deepEqual(capabilities['chats.pin'], { request: { ref: 'string', onTop: 'boolean' }, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.deepEqual(capabilities['chats.delete'], { request: { ref: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.deepEqual(Object.keys(boundaryModule), ['chatActionsBoundary']);
  assert.equal(Object.keys(capabilities).some((c) => /read|window|mark/i.test(c) && c.startsWith('chats.')), false, 'Mark as read and Open in new window add no channel');
});

test('the preload bridges both channels; main.ts composes the boundary into the one handler table', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  for (const channel of ['chats.pin', 'chats.delete']) assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`));
  assert.match(main, /\.\.\.chatActionsBoundary\(\(\) => chatActions\)/);
  // Delete is given no sender: its only outward port is the pin's emit, which deleteLocal never calls.
  assert.doesNotMatch(await read('src/main/chat-actions.ts'), /enqueue|sendNow|httpsAuthed|kind: 'deleteSync'/);
});

test('the renderer reaches the actions only through the row menu: chats.pin, chats.delete and the existing messages.read', async () => {
  const source = await read('src/renderer/folders.js');
  for (const channel of ['chats.pin', 'chats.delete', 'messages.read']) assert.match(source, new RegExp(`invoke\\('${channel.replace('.', '\\.')}'`));
  assert.doesNotMatch(source, /window\.open|chats\.setLayout/, 'Open in new window delegates to multichat.js, never a second path');
});

test('whole-call refusals: missing, extra, mistyped or array fields and a foreign sender never reach the service', async () => {
  const f = await actionsFixture();
  try {
    const puts = f.h.puts.length;
    const bad = [['chats.pin', {}], ['chats.pin', { ref: refs.group }], ['chats.pin', { ref: refs.group, onTop: 'true' }], ['chats.pin', { ref: refs.group, onTop: true, aci: 'x' }],
      ['chats.delete', {}], ['chats.delete', { ref: 1 }], ['chats.delete', { ref: [refs.group] }], ['chats.delete', { ref: refs.group, everywhere: true }]];
    for (const [channel, payload] of bad) await assert.rejects(f.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
    await assert.rejects(f.call('chats.delete', { ref: refs.group }, 'https://example.com/'), refused, 'foreign sender');
    assert.equal(f.h.puts.length, puts, 'nothing written');
    assert.ok((await f.order()).includes(refs.group));
  } finally { await f.cleanup(); }
});

test('the proposal exposes msgr-linked-conversation-pin-v1 and the two capabilities, naming its prerequisites and deferred observations', () => {
  assert.equal(record.key, 'MSGR-13.7-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['chats.pin', 'chats.delete'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes.map((e) => [e.name, e.type]), [['msgr-linked-conversation-pin-v1', 'mock']]);
  for (const fact of ['rows', 'accountSync', 'multiChat', 'phoneTranscription', 'designArtboard', 'deferredObservations']) assert.ok(record.prerequisites[fact], fact);
  assert.match(record.prerequisites.deferredObservations, /NOT passed/);
});

test('every field/wire fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { spec } = record.exposes[0];
  assert.deepEqual(spec.fields, Object.keys(conversationPinWire));
  assert.deepEqual(Object.keys(spec.wire), spec.fields, 'one wire entry per field, in order');
  for (const field of spec.fields) {
    const w = spec.wire[field];
    assert.equal(w.name, conversationPinWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, conversationPinNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, conversationPinOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, conversationPinEnums[field] ? [...conversationPinEnums[field]] : undefined, `${field}: enum`);
  }
  assert.deepEqual([...conversationPinKinds], ['convPinSync']);
  assert.equal(typeof accountReducers.convPinSync, 'function', 'one reducer for the extension');
});

test('the published MSGR-7.5-IOS inventory is unchanged and has no local-only deletion kind', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.equal(Object.keys(accountStateWire).some((k) => k.startsWith('convPinSync.')), false);
  for (const kind of ['deleteLocal', 'conversationDelete', 'localDelete', 'chatDelete']) {
    assert.equal(refusalOf(pad(Buffer.from(canonical({ v: 1, kind, timestamp: 1 }), 'utf8'))), 'unsupported', kind);
  }
});

test('the production encoder writes the independently written canonical bytes and decodes them back; off-schema is refused whole', () => {
  const doc = { v: 1, kind: 'convPinSync', timestamp: 1800000900000, scope: 'direct', target: '11111111-1111-4111-8111-111111111111', pinned: true };
  const bytes = encodeAccountDocument(doc);
  assert.equal(bytes.length % paddingBlock, 0);
  assert.deepEqual(bytes, pad(Buffer.from(canonical(doc), 'utf8')));
  assert.deepEqual(decodeAccountDocument(bytes), doc);
  for (const off of [{ ...doc, pinned: 'yes' }, { ...doc, scope: 'channel' }, { ...doc, target: 'Not-A-Uuid' }, { ...doc, extra: 1 }, { ...doc, v: 2 },
    { ...doc, scope: 'group', target: '' }, (({ pinned, ...rest }) => rest)(doc)]) {
    assert.equal(decodeAccountDocument(pad(Buffer.from(canonical(off), 'utf8'))), null, JSON.stringify(off));
    assert.throws(() => encodeAccountDocument(off), /account event refused/);
  }
});
