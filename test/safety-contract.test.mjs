// MSGR-15.2-DESKTOP: the blackboard proposal contracts/msgr-15-2-desktop.yaml against the PRODUCTION code: the consumed
// MSGR-2.7-IOS fingerprint facts are link-native.ts's constants (and the retained vectors' parameters), every field/wire fact of
// the proposed msgr-linked-verify-v1 is the decoder's exported name, optionality, nullability and enum spelling, the encoder
// writes the independently written canonical bytes and refuses off-schema ones whole, and the published MSGR-7.5-IOS inventory
// is unchanged by the extension.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateWire, decodeAccountDocument, encodeAccountDocument, refusalOf, verifyStateEnums, verifyStateKinds,
  verifyStateNullable, verifyStateOptional, verifyStateWire } from '../dist/main/account-sync-codec.js';
import { accountReducers } from '../dist/main/account-sync-reducers.js';
import { safetyIterations, safetyVersion } from '../dist/main/link-native.js';
import { pad, paddingBlock } from '../dist/main/sync-codec.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const record = parseYamlSubset(await readFile(new URL('../contracts/msgr-15-2-desktop.yaml', import.meta.url), 'utf8'));
const vectors = JSON.parse(await readFile(new URL('./fixtures/safety/vectors.json', import.meta.url), 'utf8'));
const peerAci = '33333333-3333-4333-8333-333333333333', identityKey = Buffer.concat([Buffer.of(5), Buffer.alloc(32, 9)]).toString('base64');
const doc = { v: 1, kind: 'verifySync', timestamp: 1800000900000, peerAci, identityKey };

test('the proposal exposes msgr-linked-verify-v1 and the three safety capabilities; it names its deferred prerequisites', () => {
  assert.equal(record.key, 'MSGR-15.2-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['safety.status', 'safety.verify', 'safety.accept'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes.map((e) => [e.name, e.type]), [['msgr-linked-verify-v1', 'mock']]);
  for (const fact of ['phoneTranscription', 'phoneScan', 'designArtboard', 'unverify']) assert.ok(record.prerequisites[fact], fact);
});

test('the consumed MSGR-2.7-IOS facts are the production fingerprint parameters and the retained vectors\'', () => {
  assert.deepEqual([record.safetyNumber.producer, record.safetyNumber.iterations, record.safetyNumber.version], ['MSGR-2.7-IOS', safetyIterations, safetyVersion]);
  assert.deepEqual([vectors.iterations, vectors.version], [safetyIterations, safetyVersion]);
  assert.match(record.safetyNumber.identifier, /16 raw big-endian bytes of the ACI/);
  assert.match(record.safetyNumber.qrPayload, /standard base64 with padding/);
});

test('every field/wire fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { spec } = record.exposes[0];
  assert.deepEqual(spec.fields, Object.keys(verifyStateWire));
  assert.deepEqual(Object.keys(spec.wire), spec.fields);
  for (const field of spec.fields) {
    const w = spec.wire[field];
    assert.equal(w.name, verifyStateWire[field], field);
    assert.equal(w.nullable, verifyStateNullable.includes(field), field);
    assert.equal(w.optional, verifyStateOptional.includes(field), field);
    assert.deepEqual(w.enum, verifyStateEnums[field] ? [...verifyStateEnums[field]] : undefined, field);
  }
  assert.deepEqual([...verifyStateKinds], ['verifySync']);
});

test('the published MSGR-7.5-IOS inventory is unchanged: no verify kind or field joins it', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.equal(Object.keys(accountStateWire).some((k) => k.startsWith('verifySync.')), false);
  assert.equal(typeof accountReducers.verifySync, 'function', 'one reducer for the extension');
});

test('the encoder writes the canonical padded bytes and decodes them back; an off-schema verifySync is refused whole', () => {
  const bytes = encodeAccountDocument(doc);
  assert.equal(bytes.length % paddingBlock, 0);
  assert.deepEqual(bytes, pad(Buffer.from(canonical(doc), 'utf8')));
  assert.deepEqual(decodeAccountDocument(bytes), doc);
  const bad = [{ ...doc, verified: true }, { ...doc, peerAci: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'.toUpperCase() }, { ...doc, identityKey: `AA${identityKey}` },
    { ...doc, identityKey: Buffer.concat([Buffer.of(8), Buffer.alloc(32)]).toString('base64') }, { ...doc, identityKey: Buffer.alloc(32, 5).toString('base64') },
    { ...doc, v: 2 }, { v: 1, kind: 'verifySync', timestamp: 1, peerAci }];
  for (const b of bad) {
    assert.equal(decodeAccountDocument(pad(Buffer.from(canonical(b), 'utf8'))), null, JSON.stringify(b));
    assert.throws(() => encodeAccountDocument(b), /account event refused/);
  }
  assert.equal(refusalOf(pad(Buffer.from(canonical({ v: 1, kind: 'unverifySync', timestamp: 1 }), 'utf8'))), 'unsupported');
});

test('the reducer is last-writer-wins per peer: newer wins, equal or older is a no-op', () => {
  const state = { format: 'msgr-account-state/1', versions: {} };
  const first = accountReducers.verifySync(state, doc, 'own');
  assert.deepEqual(first.set, { [`verify:${peerAci}`]: [doc.timestamp, identityKey] });
  const applied = { ...state, versions: first.set };
  assert.equal(accountReducers.verifySync(applied, doc, 'own'), null, 'a replay changes nothing');
  assert.equal(accountReducers.verifySync(applied, { ...doc, timestamp: doc.timestamp - 1, identityKey: Buffer.alloc(33, 5).toString('base64') }, 'own'), null);
  assert.ok(accountReducers.verifySync(applied, { ...doc, timestamp: doc.timestamp + 1, identityKey: Buffer.alloc(33, 5).toString('base64') }, 'own'));
});

test('MSGR-30.3: identityKey \'\' (Mark as verified turned off on an own device) is accepted and, newer, supersedes the key last-writer-wins', () => {
  const off = { ...doc, timestamp: doc.timestamp + 1, identityKey: '' };
  const bytes = encodeAccountDocument(off);
  assert.deepEqual(bytes, pad(Buffer.from(canonical(off), 'utf8')));
  assert.deepEqual(decodeAccountDocument(bytes), off);
  for (const b of [{ ...off, identityKey: ' ' }, { ...off, identityKey: null }, { ...off, identityKey: false }]) assert.equal(decodeAccountDocument(pad(Buffer.from(canonical(b), 'utf8'))), null, JSON.stringify(b));
  const state = { format: 'msgr-account-state/1', versions: accountReducers.verifySync({ format: 'msgr-account-state/1', versions: {} }, doc, 'own').set };
  assert.deepEqual(accountReducers.verifySync(state, off, 'own').set, { [`verify:${peerAci}`]: [off.timestamp, ''] });
  assert.equal(accountReducers.verifySync(state, { ...off, timestamp: doc.timestamp - 1 }, 'own'), null, 'an older turn-off never clears a newer verify');
});
