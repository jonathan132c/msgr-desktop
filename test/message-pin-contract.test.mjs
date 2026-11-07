// MSGR-14.8-DESKTOP: the pin wire against the PUBLISHED producers. The peer document is msgr-ios docs/content-schema.md `pin`
// (MSGR-5.7-IOS, vectors "Pin" / "Unpin", transcribed verbatim below) through the production codec; the own-device copy is the
// retained MSGR-7.5-IOS producer bytes (fixtures/account-sync/ios-vectors.json "sentSync pin") through the production
// account-state codec and the `pin` reducer; the proposal contracts/msgr-14-8-desktop.yaml against both; and the pinned
// contract-gate receipts (`npm run contract:pin-receipts`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { decodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { accountReducers } from '../dist/main/account-sync-reducers.js';
import { decodePeerDocument, encodePin, pinOptional, pinWire } from '../dist/main/messages-codec.js';
import { pad } from '../dist/main/sync-codec.js';
import { vectorByName } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const padded = (text) => pad(Buffer.from(text, 'utf8'));
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const author = '5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21';
// msgr-ios docs/content-schema.md "Pin" (149 bytes, padded 160) and "Unpin" (148 bytes, padded 160).
const pinned = '{"kind":"pin","targetAuthorAci":"5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21","targetTimestamp":1800000000000,"timestamp":1800000600000,"unpin":false,"v":1}';
const unpinned = '{"kind":"pin","targetAuthorAci":"5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21","targetTimestamp":1800000000000,"timestamp":1800000660000,"unpin":true,"v":1}';

test('the production encoder writes the published "Pin" and "Unpin" vectors byte for byte (149 / 148 bytes, each padded to 160)', () => {
  assert.deepEqual([Buffer.byteLength(pinned), Buffer.byteLength(unpinned)], [149, 148]);
  const p = encodePin(1800000600000, 1800000000000, author, false), u = encodePin(1800000660000, 1800000000000, author, true);
  assert.deepEqual([p.length, u.length], [160, 160]);
  assert.deepEqual(p, padded(pinned)); assert.deepEqual(u, padded(unpinned));
  assert.deepEqual(Object.keys(pinWire), ['v', 'pin.kind', 'pin.timestamp', 'pin.targetTimestamp', 'pin.targetAuthorAci', 'pin.unpin']);
  assert.deepEqual([...pinOptional], [], 'unpin is always written');
});

test('read with the producer\'s rules: both vectors, any key order, unknown fields ignored, an ABSENT unpin reads false; a mistyped field is malformed (null), never guessed', () => {
  assert.deepEqual(decodePeerDocument(padded(pinned)), { kind: 'pin', timestamp: 1800000600000, targetTimestamp: 1800000000000, targetAuthorAci: author, unpin: false });
  assert.equal(decodePeerDocument(padded(unpinned)).unpin, true);
  assert.deepEqual(decodePeerDocument(padded(`{"v":1,"x":1,"timestamp":5,"kind":"pin","targetTimestamp":4,"targetAuthorAci":"${author}"}`)),
    { kind: 'pin', timestamp: 5, targetTimestamp: 4, targetAuthorAci: author, unpin: false });
  const doc = (patch) => padded(JSON.stringify({ v: 1, kind: 'pin', timestamp: 5, targetTimestamp: 4, targetAuthorAci: author, unpin: false, ...patch }));
  for (const bad of [{ timestamp: '5' }, { targetTimestamp: -1 }, { targetTimestamp: 1.5 }, { targetAuthorAci: author.toUpperCase() }, { targetAuthorAci: 'nobody' },
    { unpin: 'true' }, { unpin: null }]) assert.equal(decodePeerDocument(doc(bad)), null, JSON.stringify(bad));
  for (const [ts, target, aci, unpin] of [[-1, 0, author, false], [1, 0, 'x', false], [1, 0.5, author, false], [1, 0, author, 'no']]) {
    assert.throws(() => encodePin(ts, target, aci, unpin), /pin refused/);
  }
});

test('the retained MSGR-7.5-IOS producer bytes: the sentSync pin decodes through the production codec and lands as the pin:<author>:<ts> key the banner reads', () => {
  const event = decodeAccountDocument(Buffer.from(vectorByName('sentSync pin'), 'utf8'));
  assert.equal(event.content.kind, 'pin');
  assert.deepEqual(Object.keys(event.content).sort(), ['kind', 'targetAuthorAci', 'targetTimestamp', 'timestamp', 'unpin', 'v']);
  const state = (versions) => ({ format: 'msgr-account-state/1', versions }), own = '99999999-9999-4999-8999-999999999999';
  const key = `pin:${event.content.targetAuthorAci}:${event.content.targetTimestamp}`, change = accountReducers.pin(state({}), event, own);
  assert.deepEqual(change.set, { [key]: [event.content.timestamp, event.content.unpin ? '0' : '1'] });
  // Last-writer-wins: an equal-time change sorting later by UTF-8 bytes wins ('1' > '0'); an older one never does.
  const flipped = { ...event, content: { ...event.content, unpin: !event.content.unpin } };
  const after = state(change.set), tie = accountReducers.pin(after, flipped, own);
  assert.equal(tie === null, event.content.unpin === false, 'at an equal time a pin beats an unpin, whichever came first');
  const older = { ...flipped, content: { ...flipped.content, timestamp: event.content.timestamp - 1 } };
  assert.equal(accountReducers.pin(after, older, own), null, 'an older change never overrides');
  const deleted = state({ [`delete:${event.content.targetAuthorAci}:${event.content.targetTimestamp}`]: [1, '1'] });
  assert.equal(accountReducers.pin(deleted, event, own), null, 'a deleted message never gains a pin');
});

test('record: owns exactly messages.pin and messages.pins, exposes no wire, depends on the published account state for the pin fields the codec writes, names its gaps', async () => {
  const record = parseYamlSubset(await read('contracts/msgr-14-8-desktop.yaml'));
  assert.equal(record.key, 'MSGR-14.8-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['messages.pin', 'messages.pins'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['msgr-linked-account-state-v1']);
  const requires = record.dependsOn[0].requires;
  for (const field of ['pin.timestamp', 'pin.targetTimestamp', 'pin.targetAuthorAci', 'pin.unpin']) {
    assert.ok(requires.fields.includes(field), field);
    assert.deepEqual(requires.wire[field], { name: pinWire[field], nullable: false, optional: false }, field);
  }
  assert.deepEqual(record.consumesWire.spec.fields, Object.keys(pinWire));
  assert.equal(record.consumesWire.spec.vectorPaddedLength, 160);
  assert.match(record.consumes.pin, /\{v, kind, timestamp, targetTimestamp, targetAuthorAci, unpin\}/);
  for (const gap of ['groupPin', 'artboard', 'phoneConvergence']) assert.ok(record.prerequisites[gap], gap);
});

test('the retained gate receipts: every scenario passed, for THIS proposal (hash-bound), against the published MSGR-7.5-IOS record; the no-op never counts as evidence', async () => {
  const receipts = JSON.parse(await read('test/fixtures/contracts/pin-receipts.json'));
  const proposal = await read('contracts/msgr-14-8-desktop.yaml');
  assert.equal(receipts.ticket, 'MSGR-14.8-DESKTOP');
  assert.equal(receipts.generatedBy, 'scripts/pin-contract-receipts.mjs');
  assert.equal(receipts.consumerProposal.sha256, createHash('sha256').update(proposal).digest('hex'), 'regenerate the receipts after changing the proposal');
  assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.scenarios.map((s) => [s.expectedExit, s.exit, s.pass]), receipts.scenarios.map((s) => [s.expectedExit, s.expectedExit, true]));
  assert.deepEqual(receipts.scenarios.map((s) => s.expectedExit), [0, 1, 1, 1, 1, 1, 2, 0]);
  assert.equal(receipts.scenarios.at(-1).countsAsEvidence, false);
  assert.ok(!JSON.stringify(receipts).includes('/Users/'), 'no host path retained');
});
