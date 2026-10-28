// MSGR-12.6-DESKTOP AC5/AC6: the blackboard contract proposal contracts/msgr-12-6-desktop.yaml. Every field and wire
// fact is checked against the PRODUCTION codec (link-codec.ts decoders for what this ticket consumes, the
// identity-adapter context for what it exposes), each with a failing boundary, every referenced vector resolves, and
// the retained contract_gate.py receipts are pinned to the exact proposal, upstream record and fixture bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
// readFile/stat: repo files only; the board's upstream record is reached solely through the retained receipts.
import { decodeEnvelope, decodePlaintext, linkQrFields, parseLinkUri, provisioningPlaintextFields, provisioningPutFields }
  from '../dist/main/link-codec.js';
import { linkedDeviceContextFields, linkedDeviceStates } from '../dist/main/identity-adapter.js';
import { linkNative } from '../dist/main/link-native.js';
import { mutateEntry } from '../scripts/contract-receipts.mjs';
import { consumedNames, consumerFixtures, consumerMutations, exposedNames, producerMutations, proposalFile, receiptsFile, upstream,
  upstreamMutations } from '../scripts/link-contract-receipts.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { aci, iosVector, linkCode, newIdentity, plaintextJson, seal } from './fixtures/provisioning/phone.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const proposalText = await read(proposalFile);
const record = parseYamlSubset(proposalText);
const exposed = Object.fromEntries(record.exposes.map((e) => [e.name, e]));
const depends = Object.fromEntries(record.dependsOn.map((d) => [d.name, d]));

test('AC5: the proposal carries exactly the assigned exposes/dependsOn, structured, with a registered checker', () => {
  assert.equal(record.key, 'MSGR-12.6-DESKTOP');
  assert.deepEqual(record.exposes.map((e) => e.name), [...exposedNames]);
  assert.deepEqual(record.dependsOn.map((d) => d.name), [...consumedNames]);
  for (const e of record.exposes) {
    assert.equal(e.type, 'mock', `${e.name}: a checker registered in contract_checkers.CHECKERS (artifact is not one)`);
    assert.deepEqual(Object.keys(e.spec.wire), e.spec.fields, `${e.name}: one wire entry per field, in order`);
    for (const [field, facts] of Object.entries(e.spec.wire)) assert.equal(facts.name, field);
  }
  for (const d of record.dependsOn) {
    assert.deepEqual(Object.keys(d), ['name', 'requires'], `${d.name}: {name, requires}`);
    assert.ok(d.requires.fields.length > 0); assert.deepEqual(Object.keys(d.requires.wire), d.requires.fields);
  }
  assert.doesNotMatch(proposalText, /^- MSGR-\d/m, 'no bare ticket-key dependency');
  assert.deepEqual(record.exposedSurface, { capabilities: ['link.status', 'link.newCode'], registrationApi: false, recoveryKeyApi: false });
});
test('AC5: dependsOn re-carries the published MSGR-7.2-ANDROID facts unchanged', async () => {
  // The upstream record lives on the MSGR board, not in this repo: the retained receipt binds its hash, and the gate
  // run over that exact record against this proposal is the compatible consumed pair checked below.
  const receipts = JSON.parse(await read(receiptsFile));
  assert.deepEqual([receipts.upstreamProducer.key, receipts.upstreamProducer.record], [upstream.key, upstream.record]);
  const expected = {
    'link-qr': { address: [false, false], key: [false, false] },
    'provisioning-put': { ephemeralPublicKey: [false, false], nonce: [false, false], ciphertext: [false, false] },
    'provisioning-plaintext': { v: [false, false], aci: [false, false], identityKeyPair: [false, false], linkCode: [false, false], profileKey: [false, true] },
  };
  for (const [name, facts] of Object.entries(expected)) {
    assert.deepEqual(depends[name].requires.fields, Object.keys(facts), name);
    for (const [field, [nullable, optional]] of Object.entries(facts)) {
      assert.deepEqual(depends[name].requires.wire[field], { name: field, nullable, optional }, `${name}.${field}`);
    }
  }
});
test('AC5: link-qr and provisioning-put facts are the production decoders\' (each required field refused when absent or null)', () => {
  assert.deepEqual([...linkQrFields], depends['link-qr'].requires.fields);
  const key = Buffer.concat([Buffer.of(5), Buffer.alloc(32, 3)]).toString('base64url');
  assert.ok(parseLinkUri(`msgr://link?address=${'A'.repeat(22)}&key=${key}`));
  assert.equal(parseLinkUri(`msgr://link?key=${key}`), null, 'address absent');
  assert.equal(parseLinkUri(`msgr://link?address=${'A'.repeat(22)}`), null, 'key absent');
  assert.equal(parseLinkUri(`msgr://link?address=${'A'.repeat(22)}&publicKey=${key}`), null, 'a renamed key');
  assert.deepEqual([...provisioningPutFields], depends['provisioning-put'].requires.fields);
  const frame = JSON.parse(JSON.stringify(iosVector.envelope));
  assert.ok(decodeEnvelope(JSON.stringify(frame)));
  for (const field of provisioningPutFields) {
    const { [field]: _gone, ...without } = frame;
    assert.equal(decodeEnvelope(JSON.stringify(without)), null, `${field} absent`);
    assert.equal(decodeEnvelope(JSON.stringify({ ...frame, [field]: null })), null, `${field} null`);
    assert.equal(decodeEnvelope(JSON.stringify({ ...without, [`${field}X`]: frame[field] })), null, `${field} renamed`);
  }
});
test('AC5: provisioning-plaintext facts are the production decoder\'s: four required non-null, profileKey optional non-null', () => {
  assert.deepEqual([...provisioningPlaintextFields], depends['provisioning-plaintext'].requires.fields);
  const good = JSON.parse(plaintextJson({ aci, identityKeyPair: newIdentity(), linkCode: linkCode(), profileKey: Buffer.alloc(32, 2) }).toString());
  const decode = (value) => decodePlaintext(Buffer.from(JSON.stringify(value)));
  assert.ok(decode(good));
  for (const [field, facts] of Object.entries(depends['provisioning-plaintext'].requires.wire)) {
    const { [field]: _gone, ...without } = good;
    assert.equal(decode(without) !== null, facts.optional, `${field}: optional=${facts.optional}`);
    assert.equal(decode({ ...good, [field]: null }) !== null, facts.nullable, `${field}: nullable=${facts.nullable}`);
  }
});
test('AC5: msgr-linked-device-context-v1 fields, states and optionality are the identity adapter\'s', () => {
  const spec = exposed['msgr-linked-device-context-v1'].spec;
  assert.equal(spec.owner, 'src/main/identity-adapter.ts'); assert.equal(spec.rendererCapability, 'none');
  assert.deepEqual(spec.fields, [...linkedDeviceContextFields]);
  assert.deepEqual(spec.wire.state.enum, [...linkedDeviceStates]);
  assert.deepEqual({ nullable: spec.wire.state.nullable, optional: spec.wire.state.optional }, { nullable: false, optional: false });
  for (const field of spec.fields.filter((f) => f !== 'state')) {
    assert.equal(spec.wire[field].optional, true, `${field}: present only when ready-for-initial-sync`);
    assert.equal(spec.wire[field].nullable, field === 'profileKey', `${field}: only profileKey may be null (the phone had none)`);
  }
});
test('AC5: every referenced vector resolves and the authentic vector still opens through the production adapter', async () => {
  for (const vector of exposed['msgr-linked-device-context-v1'].spec.vectors) assert.ok((await stat(new URL(vector, root))).isFile(), vector);
  assert.equal(exposed['msgr-linked-device-context-v1'].spec.path, undefined, 'no schema path is claimed: mock does not execute one');
  const frame = seal(Buffer.from(iosVector.plaintext), linkNative.ephemeral().publicKey);
  assert.ok(decodeEnvelope(frame), 'a phone-format frame decodes against the consumed provisioning-put facts');
});
test('AC5: the expectation fixture for MSGR-12.5-DESKTOP asserts only facts the proposal publishes', async () => {
  for (const fixture of consumerFixtures) {
    const consumer = parseYamlSubset(await read(fixture.file));
    assert.equal(consumer.key, fixture.key); assert.equal(consumer.coverage, 'expectation-fixture');
    for (const dep of consumer.dependsOn) {
      const producer = exposed[dep.name]?.spec;
      assert.ok(producer, dep.name);
      for (const field of dep.requires.fields) assert.ok(producer.fields.includes(field), `${dep.name}.${field}`);
      for (const [field, facts] of Object.entries(dep.requires.wire)) assert.deepEqual(facts, producer.wire[field], `${dep.name}.${field}`);
    }
  }
});
test('AC6: every receipt mutation applies exactly once to the bytes it claims', () => {
  for (const m of [...producerMutations, ...consumerMutations]) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
});
test('AC6: the retained contract_gate.py receipts checked these exact records, in both directions, and every scenario held', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.ticket, 'MSGR-12.6-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.producerProposal, { record: proposalFile, sha256: sha256(proposalText) }, 're-run `npm run contract:link-receipts`');
  assert.deepEqual(receipts.assignedNames, { exposes: [...exposedNames], dependsOn: [...consumedNames] });
  for (const fixture of consumerFixtures) {
    assert.deepEqual(receipts.consumerFixtures.find((f) => f.key === fixture.key),
      { key: fixture.key, coverage: 'expectation-fixture', record: fixture.file, sha256: sha256(await read(fixture.file)) });
  }
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  const exposedOk = byName['exposed: compatible candidate pair'];
  assert.equal(exposedOk.exit, 0); assert.equal(exposedOk.pass, true); assert.equal(exposedOk.producer.sha256, sha256(proposalText));
  assert.deepEqual(exposedOk.consumers['msgr-linked-device-context-v1'].map((c) => [c.key, c.coverage]), [['MSGR-12.5-DESKTOP', 'expectation-fixture']]);
  assert.ok(receipts.resolved.exposed['msgr-linked-device-context-v1'].producers.includes('MSGR-12.6-DESKTOP'));
  const consumedOk = byName['consumed: compatible pair (published upstream producer vs candidate consumer)'];
  assert.equal(consumedOk.exit, 0); assert.equal(consumedOk.pass, true);
  assert.equal(consumedOk.producer.sha256, receipts.upstreamProducer.sha256);
  for (const name of consumedNames) {
    const mine = consumedOk.consumers[name].find((c) => c.key === 'MSGR-12.6-DESKTOP');
    assert.deepEqual(mine, { key: 'MSGR-12.6-DESKTOP', coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(proposalText) }, name);
    assert.ok(receipts.resolved.consumed[name].producers.includes('MSGR-7.2-ANDROID'), `${name}: the lane resolved the producer`);
  }
  for (const m of producerMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, m.expectedExit, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.equal(s.producer.sha256, sha256(mutateEntry(proposalText, m.name, m.from, m.to)), `${m.scenario}: bound to the exact mutant`);
    if (m.expectedExit === 1) assert.deepEqual(s.verdict.breaking_consumers, ['MSGR-12.5-DESKTOP'], m.scenario);
    else assert.equal(s.verdict.error, true, m.scenario);
  }
  for (const m of upstreamMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, 1, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-12.6-DESKTOP'), `${m.scenario}: names this consumer`);
  }
  for (const m of consumerMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, m.expectedExit, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.equal(s.consumers[m.name][0].sha256, sha256(mutateEntry(proposalText, m.name, m.from, m.to)), `${m.scenario}: the changed consumer participated`);
  }
  for (const kind of ['required-field removal', 'wire-name mismatch', 'nullable boundary', 'optional boundary', 'enum boundary', 'unverifiable']) {
    assert.ok(receipts.scenarios.some((s) => s.scenario.includes(kind)), kind);
  }
  const noop = receipts.scenarios.find((s) => s.scenario.startsWith('exposed: no consumer in the store'));
  assert.equal(noop.exit, 0); assert.equal(noop.countsAsEvidence, false, 'a zero exit with no consumer is never compatibility evidence');
  assert.doesNotMatch(JSON.stringify(receipts), /\/Users\/|\/home\/|\/private\/|\/var\/folders\//, 'no host path is retained');
});
