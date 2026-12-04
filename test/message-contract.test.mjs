// MSGR-14.1-DESKTOP: the blackboard proposal contracts/msgr-14-1-desktop.yaml against the PRODUCTION codecs. The proposed
// msgr-linked-draft-v1 facts are the decoder's exported names, optionality, nullability and enum spellings; the published
// MSGR-7.5-IOS inventory stays exactly as transcribed; and the consumed peer text is the producer's own bytes: the
// msgr-ios docs/content-schema.md vectors, transcribed verbatim below, are what the production encoder writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateWire, decodeAccountDocument, draftScopes, draftStateEnums, draftStateKinds, draftStateNullable,
  draftStateOptional, draftStateWire, encodeAccountDocument, refusalOf, requestStateKinds } from '../dist/main/account-sync-codec.js';
import { decodePeerDocument, encodeText, encodeTyping, maxSendLength, textOptional, textWire, typingActions } from '../dist/main/messages-codec.js';
import { pad, paddingBlock } from '../dist/main/sync-codec.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const record = parseYamlSubset(await readFile(new URL('../contracts/msgr-14-1-desktop.yaml', import.meta.url), 'utf8'));
const padded = (text) => pad(Buffer.from(text, 'utf8'));

test('the proposal exposes msgr-linked-draft-v1 and the three composer capabilities, names its gaps and depends on nothing new', () => {
  assert.equal(record.key, 'MSGR-14.1-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['messages.send', 'drafts.get', 'drafts.set'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes.map((e) => [e.name, e.type]), [['msgr-linked-draft-v1', 'mock']]);
  assert.equal(Object.hasOwn(record, 'dependsOn'), false);
  for (const gap of ['groupSend', 'phoneTranscription', 'latency', 'safetyNumbers']) assert.ok(record.prerequisites[gap], gap);
  assert.match(record.prerequisites.latency, /PROPOSED 1 s/);
});

test('every draftSync field/wire fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { spec } = record.exposes[0];
  assert.deepEqual(spec.fields, Object.keys(draftStateWire));
  assert.deepEqual(Object.keys(spec.wire), spec.fields);
  for (const field of spec.fields) {
    const w = spec.wire[field];
    assert.equal(w.name, draftStateWire[field], field); assert.equal(w.nullable, draftStateNullable.includes(field), field);
    assert.equal(w.optional, draftStateOptional.includes(field), field);
    assert.deepEqual(w.enum, draftStateEnums[field] ? [...draftStateEnums[field]] : undefined, field);
  }
  assert.deepEqual([[...draftStateKinds], [...draftScopes]], [['draftSync'], ['direct', 'group', 'noteToSelf']]);
});

test('the published MSGR-7.5-IOS inventory and the MSGR-13.6 extension are unchanged: no draft kind or field joins them', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.deepEqual([...requestStateKinds], ['acceptSync']);
  assert.equal(Object.keys(accountStateWire).some((k) => k.startsWith('draftSync.')), false);
});

test('draftSync: the production encoder writes the independently written canonical bytes, and the decoder refuses any other shape whole', () => {
  const doc = { v: 1, kind: 'draftSync', timestamp: 1800000900000, scope: 'direct', target: '11111111-1111-4111-8111-111111111111', text: 'Café 6/7 🙂\nline two' };
  const bytes = encodeAccountDocument(doc);
  assert.equal(bytes.length % paddingBlock, 0);
  assert.deepEqual(bytes, padded(canonical(doc)));
  assert.deepEqual(decodeAccountDocument(bytes), doc);
  for (const bad of [{ ...doc, extra: 1 }, { ...doc, scope: 'Direct' }, { ...doc, target: 'not-an-aci' }, { ...doc, text: null }, { ...doc, v: 2 },
    { ...doc, scope: 'group', target: '' }, { ...doc, text: 'x'.repeat(65537) }]) {
    assert.equal(decodeAccountDocument(padded(JSON.stringify(bad))), null, JSON.stringify(bad).slice(0, 80));
  }
  assert.equal(refusalOf(padded(JSON.stringify({ v: 1, kind: 'draftSyncV2', timestamp: 1 }))), 'unsupported');
});

test('consumed text: the production encoder writes the content-schema.md vectors byte for byte, and reads them back', () => {
  // msgr-ios docs/content-schema.md "Text" (62 bytes, padded 160) and "Text with a disappearing-message timer" (86, padded 160).
  const plain = '{"body":"hello","kind":"text","timestamp":1800000000000,"v":1}';
  const timed = '{"body":"hello","expireTimerSeconds":30,"kind":"text","timestamp":1800000540000,"v":1}';
  const slash = '{"body":"Café at 6/7 🙂","kind":"text","timestamp":1800000060000,"v":1}';
  assert.deepEqual([Buffer.byteLength(plain), Buffer.byteLength(timed)], [62, 86]);
  assert.deepEqual(encodeText(1800000000000, 'hello'), padded(plain));
  assert.deepEqual(encodeText(1800000540000, 'hello', 30), padded(timed));
  assert.deepEqual(encodeText(1800000060000, 'Café at 6/7 🙂'), padded(slash));
  assert.equal(encodeText(1800000000000, 'hello').length, 160);
  assert.deepEqual(decodePeerDocument(padded(timed)), { kind: 'text', timestamp: 1800000540000, body: 'hello', expireTimerSeconds: 30 });
  // Reading rules: unknown fields are ignored (a profile key, a future field); a negative timer is Unsupported. MSGR-14.4-DESKTOP
  // reads the quote (test/message-quote-contract.test.mjs pins it against the published vector).
  const keyed = '{"body":"Yes","kind":"text","profileKey":"ERERERERERERERERERERERERERERERERERERERERERE=","timestamp":2,"v":1}';
  assert.deepEqual(decodePeerDocument(padded(keyed)), { kind: 'text', timestamp: 2, body: 'Yes', expireTimerSeconds: null,
    profileKey: 'ERERERERERERERERERERERERERERERERERERERERERE=' });
  assert.equal(decodePeerDocument(padded('{"body":"x","expireTimerSeconds":-1,"kind":"text","timestamp":1,"v":1}')), null);
  assert.deepEqual(decodePeerDocument(padded('{"kind":"sticker","pack":"cats","timestamp":1800000360000,"v":1}')), { kind: 'other' });
  for (const [body, timer] of [['', 0], ['   ', 0], ['x'.repeat(maxSendLength + 1), 0], ['ok', -1]]) assert.throws(() => encodeText(1, body, timer), /text refused/);
  assert.deepEqual(Object.keys(textWire), ['v', 'text.kind', 'text.timestamp', 'text.body', 'text.expireTimerSeconds', 'text.quote']);
  assert.deepEqual([...textOptional], ['text.expireTimerSeconds', 'text.quote']);
});

test('MSGR-14.3-DESKTOP consumed typing: the production encoder writes the content-schema.md typing vectors byte for byte, and reads them back', () => {
  // msgr-ios docs/content-schema.md "Typing started" / "Typing stopped", transcribed verbatim.
  const started = '{"action":"started","kind":"typing","timestamp":1800000300000,"v":1}';
  const stopped = '{"action":"stopped","kind":"typing","timestamp":1800000305000,"v":1}';
  assert.deepEqual(encodeTyping('started', 1800000300000), padded(started));
  assert.deepEqual(encodeTyping('stopped', 1800000305000), padded(stopped));
  assert.equal(encodeTyping('started', 1).length, 160);
  assert.deepEqual(decodePeerDocument(padded(started)), { kind: 'typing', action: 'started', timestamp: 1800000300000 });
  assert.deepEqual(decodePeerDocument(padded(stopped)), { kind: 'typing', action: 'stopped', timestamp: 1800000305000 });
  // Reading rules: any key order and unknown fields are fine; any other action or a non-integer timestamp is refused whole.
  assert.deepEqual(decodePeerDocument(padded('{"v":1,"kind":"typing","timestamp":5,"action":"started","x":true}')), { kind: 'typing', action: 'started', timestamp: 5 });
  for (const bad of ['{"action":"paused","kind":"typing","timestamp":1,"v":1}', '{"kind":"typing","timestamp":1,"v":1}',
    '{"action":"started","kind":"typing","timestamp":-1,"v":1}', '{"action":"started","kind":"typing","timestamp":"1","v":1}']) assert.equal(decodePeerDocument(padded(bad)), null, bad);
  assert.deepEqual([...typingActions], ['started', 'stopped']);
  for (const [action, ts] of [['paused', 1], ['started', -1], ['started', 1.5]]) assert.throws(() => encodeTyping(action, ts), /typing refused/);
});

// MSGR-22.3-DESKTOP: the typing.groupId vectors, parsed from docs/content-schema.md (copied from msgr-android, the owner), so
// the doc and the codec cannot drift apart.
const schemaVectors = (doc) => new Map([...doc.matchAll(/```json vector=(\S+)([^\n]*)\n([^\n]*)\n```/g)].map((m) => [m[1], { attrs: m[2].trim(), line: m[3] }]));
const groupVectors = schemaVectors(await readFile(new URL('../docs/content-schema.md', import.meta.url), 'utf8'));
const vectorGroupId = '5e1b8a3c-0d2f-4b6a-9c7e-1f2a3b4c5d6e';

test('MSGR-22.3 typing.groupId: encodeTyping with a groupId writes the docs/content-schema.md group vectors byte for byte (producer field order), padded 160', () => {
  for (const [name, action, ts] of [['typing-started-group', 'started', 1700000000000], ['typing-stopped-group', 'stopped', 1700000002000]]) {
    const v = groupVectors.get(name);
    assert.ok(v, `docs/content-schema.md carries ${name}`);
    assert.equal(v.attrs, 'bytes=117 padded=160');
    assert.equal(Buffer.byteLength(v.line), 117);
    const bytes = encodeTyping(action, ts, vectorGroupId);
    assert.equal(bytes.length, 160);
    assert.equal(Buffer.compare(bytes, padded(v.line)), 0, `${name}: pre-fix red anchor (no groupId was ever written)`);
    assert.deepEqual(decodePeerDocument(bytes), { kind: 'typing', action, timestamp: ts, groupId: vectorGroupId }, `${name} reads back with its groupId`);
  }
});

test('MSGR-22.3 typing.groupId: a present but unsafe groupId is unreadable WHOLE (never a 1:1 signal); the encoder refuses it', () => {
  for (const bad of ['', 'a/b', 'x'.repeat(129), 'café', 'a b', 7, null, true]) {
    const doc = `{"v":1,"kind":"typing","action":"started","timestamp":1,"groupId":${JSON.stringify(bad)}}`;
    assert.equal(decodePeerDocument(padded(doc)), null, `pre-fix red anchor: ${doc} was read as a (grouped) typing`);
    if (typeof bad === 'string') assert.throws(() => encodeTyping('started', 1, bad), /typing refused/);
  }
  // The grammar's edges are admitted, case kept.
  for (const ok of ['a', 'A_b-9', 'x'.repeat(128)]) assert.equal(decodePeerDocument(encodeTyping('stopped', 2, ok)).groupId, ok);
});

test('MSGR-22.3 regression: a typing WITHOUT groupId keeps its sorted canonical bytes and reads back with no groupId', () => {
  const started = '{"action":"started","kind":"typing","timestamp":1800000300000,"v":1}';
  assert.deepEqual(encodeTyping('started', 1800000300000), padded(started));
  assert.deepEqual(encodeTyping('started', 1800000300000, undefined), padded(started));
  assert.equal(Object.hasOwn(decodePeerDocument(padded(started)), 'groupId'), false);
});

test('MSGR-22.3 the group vectors are byte-identical to the producer\'s copy (msgr-android docs/content-schema.md) when that checkout is beside this repo', async (t) => {
  const { existsSync } = await import('node:fs');
  const found = ['../../msgr-android/docs/content-schema.md', '../../../msgr-android/docs/content-schema.md'].map((p) => new URL(p, import.meta.url)).find((u) => existsSync(u));
  if (!found) { t.skip('the msgr-android checkout is not beside this repo (named: byte parity checked where the workspace has it)'); return; }
  const producer = schemaVectors(await readFile(found, 'utf8'));
  for (const name of ['typing-started-group', 'typing-stopped-group']) {
    assert.ok(producer.has(name), `the producer publishes ${name}`);
    assert.equal(Buffer.compare(Buffer.from(groupVectors.get(name).line), Buffer.from(producer.get(name).line)), 0, `${name} byte for byte`);
    assert.equal(groupVectors.get(name).attrs, producer.get(name).attrs);
  }
});

test('MSGR-22.3 record: declares the typing.groupId addition with both vectors, the typing-tagged group route and chats.list.composingPhrase', async () => {
  const r = parseYamlSubset(await readFile(new URL('../contracts/msgr-22-3-desktop.yaml', import.meta.url), 'utf8'));
  assert.equal(r.key, 'MSGR-22.3-DESKTOP');
  assert.deepEqual([r.contentDocument.kind, r.contentDocument.addedField, r.contentDocument.optional], ['typing', 'groupId', true]);
  for (const name of ['typing-started-group', 'typing-stopped-group']) assert.equal(r.contentDocument.vectors[name], groupVectors.get(name).line, name);
  assert.match(r.sendPath.route, /PUT \/v1\/groups\/<groupId>\/messages/);
  assert.match(r.sendPath.envelopeType, /^typing on EVERY item/);
  assert.deepEqual(r.exposedSurface, { capabilities: [], widenedResponses: ['chats.list.composingPhrase'], registrationApi: false, recoveryKeyApi: false });
});

test('MSGR-14.3-DESKTOP record: owns exactly the typing pair, consumes the transcribed typing document, depends on nothing new', async () => {
  const typing = parseYamlSubset(await readFile(new URL('../contracts/msgr-14-3-desktop.yaml', import.meta.url), 'utf8'));
  assert.equal(typing.key, 'MSGR-14.3-DESKTOP');
  assert.deepEqual(typing.exposedSurface, { capabilities: ['typing.set', 'typing.status'], registrationApi: false, recoveryKeyApi: false });
  assert.match(typing.consumes.typing, /\{v, kind, action, timestamp\}/);
  assert.equal(typing.exposes, undefined, 'no new wire is proposed');
});
