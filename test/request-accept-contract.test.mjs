// MSGR-13.6-DESKTOP: the blackboard proposal contracts/msgr-13-6-desktop.yaml against the PRODUCTION codec
// (dist/main/account-sync-codec.js): every field/wire fact of the proposed msgr-linked-request-accept-v1 is the decoder's
// exported name, optionality, nullability and exact enum spelling, the production encoder writes the canonical bytes, and
// the published MSGR-7.5-IOS inventory the 12.11 consumer pins stays exactly as transcribed (the extension adds no kind or
// field to it). The mock checker proves field/wire facts only; closure and canonical bytes are checked here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateWire, decodeAccountDocument, encodeAccountDocument, requestStateEnums, requestStateKinds,
  requestStateNullable, requestStateOptional, requestStateWire } from '../dist/main/account-sync-codec.js';
import { pad, paddingBlock } from '../dist/main/sync-codec.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const text = await readFile(new URL('../contracts/msgr-13-6-desktop.yaml', import.meta.url), 'utf8');
const record = parseYamlSubset(text);

test('the proposal exposes msgr-linked-request-accept-v1 and its three capabilities; it depends on nothing new', () => {
  assert.equal(record.key, 'MSGR-13.6-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['chats.requests', 'chats.request', 'chats.accept'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes.map((e) => [e.name, e.type]), [['msgr-linked-request-accept-v1', 'mock']]);
  assert.equal(Object.hasOwn(record, 'dependsOn'), false, 'the transport is the 12.11 consumer\'s, no new upstream');
  for (const fact of ['phoneTranscription', 'designArtboard', 'blockAndReport']) assert.ok(record.prerequisites[fact], `names the ${fact} prerequisite`);
  assert.match(record.prerequisites.phoneTranscription, /MSGR-5\.7-IOS/);
});

test('every field/wire fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { spec } = record.exposes[0];
  assert.deepEqual(spec.fields, Object.keys(requestStateWire));
  assert.deepEqual(Object.keys(spec.wire), spec.fields, 'one wire entry per field, in order');
  for (const field of spec.fields) {
    const w = spec.wire[field];
    assert.equal(w.name, requestStateWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, requestStateNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, requestStateOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, requestStateEnums[field] ? [...requestStateEnums[field]] : undefined, `${field}: enum`);
  }
  assert.deepEqual([...requestStateKinds], ['acceptSync']);
});

test('the published MSGR-7.5-IOS inventory is unchanged: no accept kind or field joins it', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.equal(Object.keys(accountStateWire).some((k) => k.startsWith('acceptSync.')), false);
});

test('the production encoder writes the independently written canonical bytes, padded, and decodes them back', () => {
  const doc = { v: 1, kind: 'acceptSync', timestamp: 1800000900000, peerAci: '33333333-3333-4333-8333-333333333333' };
  const bytes = encodeAccountDocument(doc);
  assert.equal(bytes.length % paddingBlock, 0);
  assert.deepEqual(bytes, pad(Buffer.from(canonical(doc), 'utf8')));
  assert.deepEqual(decodeAccountDocument(bytes), doc);
  assert.throws(() => encodeAccountDocument({ ...doc, blocked: true }), /account event refused/, 'the encoder refuses an off-schema document');
});
