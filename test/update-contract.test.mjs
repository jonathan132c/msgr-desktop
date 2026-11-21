// MSGR-16.17-DESKTOP: the blackboard contract proposal contracts/msgr-16-17-desktop.yaml. Every exposes field and
// wire fact is checked against the PRODUCTION codec (the manifest parser and the capability dispatcher), including a
// failing boundary per fact, and the retained contract_gate.py receipts are pinned to the exact proposal and
// consumer-fixture bytes they checked. The mock checker sees names/wire only; the parser tests here and in
// update-manifest.test.mjs carry nesting, bytes, signatures and runtime behavior.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { artifactFields, envelopeFields, manifestFields, manifestFormat, maxEnvelopeBytes, maxNotesLength, verifyEnvelope }
  from '../dist/main/update-manifest.js';
import { updateReasons, updateStates } from '../dist/main/updater.js';
import { assignedNames, consumerFixtures, exposedNames, mutateEntry, mutations, preservedNames, proposalFile, receiptsFile }
  from '../scripts/contract-receipts.mjs';
import { envelope, manifestBytes, manifestFor, trusted } from './fixtures/update/make-fixtures.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const proposalText = await read(proposalFile);
const record = parseYamlSubset(proposalText);
const exposed = Object.fromEntries(record.exposes.map((e) => [e.name, e]));
const entry = 'file:///app/dist/renderer/index.html';
const notNullable = { nullable: false, optional: false };

test('the proposal carries exactly the assigned and preserved exposes, a registered checker, and no bare ticket-key dependency', () => {
  assert.equal(record.key, 'MSGR-16.17-DESKTOP');
  assert.deepEqual(record.exposes.map((e) => e.name), [...preservedNames, ...assignedNames]);
  assert.deepEqual([...exposedNames].sort(), record.exposes.map((e) => e.name).sort());
  for (const e of record.exposes) {
    assert.equal(e.type, 'mock', `${e.name}: a checker registered in contract_checkers.CHECKERS (artifact is not one)`);
    assert.ok(Array.isArray(e.spec.fields) && e.spec.fields.length > 0, e.name);
    assert.deepEqual(Object.keys(e.spec.wire), e.spec.fields, `${e.name}: one wire entry per field, in order`);
    for (const [field, facts] of Object.entries(e.spec.wire)) assert.equal(facts.name, field, `${e.name}.${field}: serialized name`);
  }
  assert.deepEqual(record.dependsOn, [], 'no contract interface is consumed (MSGR-12.1-DESKTOP stays a Jira blocker)');
  assert.doesNotMatch(proposalText, /^- MSGR-\d/m);
});
test('msgr-update-manifest: fields, order and format enum are the production parser\'s', () => {
  const m = exposed['msgr-update-manifest'].spec;
  assert.equal(m.format, manifestFormat); assert.equal(m.owner, 'src/main/update-manifest.ts');
  assert.deepEqual(m.fields, [...manifestFields]);
  const good = manifestFor('1.1.0', 'notes');
  const verdict = verifyEnvelope(envelope(manifestBytes(good), trusted.privateKey), trusted.trustRoot);
  assert.equal(verdict.ok, true); assert.deepEqual(Object.keys(verdict.manifest), m.fields);
  assert.deepEqual(m.wire.format.enum, [manifestFormat]);
  assert.deepEqual(m.envelope.fields, [...envelopeFields]); assert.equal(m.envelope.maxBytes, maxEnvelopeBytes);
  assert.deepEqual(Object.keys(m.artifactFields), [...artifactFields]); assert.deepEqual(Object.keys(verdict.manifest.artifact), [...artifactFields]);
  assert.match(m.fieldRules.notes, new RegExp(`at most ${maxNotesLength} characters`));
});
test('msgr-update-manifest: every non-nullable, non-optional field is refused by the parser when null or absent', () => {
  const signed = (manifest) => verifyEnvelope(envelope(manifestBytes(manifest), trusted.privateKey), trusted.trustRoot);
  const good = manifestFor('1.1.0', 'notes');
  for (const [field, facts] of Object.entries(exposed['msgr-update-manifest'].spec.wire)) {
    assert.deepEqual({ nullable: facts.nullable, optional: facts.optional }, notNullable, field);
    assert.deepEqual(signed({ ...good, [field]: null }), { ok: false }, `${field}: null`);
    const { [field]: _omitted, ...without } = good;
    assert.deepEqual(signed(without), { ok: false }, `${field}: absent`);
    assert.deepEqual(signed({ ...without, [`${field}X`]: good[field] }), { ok: false }, `${field}: renamed`);
  }
  assert.deepEqual(signed({ ...good, format: 'msgr-update-manifest/2' }), { ok: false }, 'an enum value outside the spelling is refused');
});
test('msgr-update-manifest: every referenced vector resolves and the retained cases are the ones the contract pins', async () => {
  for (const vector of exposed['msgr-update-manifest'].spec.vectors) assert.ok((await stat(new URL(vector, root))).isFile(), vector);
  for (const vector of exposed['msgr-update-manifest'].spec.vectors.filter((v) => v.endsWith('.json'))) {
    assert.match(proposalText, new RegExp(`file: ${vector.replaceAll('.', '\\.')}\\n\\s+sha256: ${sha256(await read(vector))}\\n`));
  }
  assert.equal(proposalText.includes('spec.path') || exposed['msgr-update-manifest'].spec.path !== undefined, false,
    'no schema path is claimed: mock does not execute a referenced schema');
});
for (const [name, channel] of [['desktop-capability-update-status', 'update.status'], ['desktop-capability-update-install', 'update.install']]) {
  test(`${name}: fields, wire names and enums are the dispatcher schema and the updater's exact spellings`, async () => {
    const spec = exposed[name].spec;
    assert.deepEqual(spec.fields, Object.keys(capabilities[channel].response));
    assert.deepEqual(spec.wire.state.enum, [...updateStates]);
    if (spec.wire.reason) assert.deepEqual(spec.wire.reason.enum, [...updateReasons]);
    const good = Object.fromEntries(spec.fields.map((f) => [f, capabilities[channel].response[f] === 'number' ? 1 : '']));
    good.state = 'idle';
    const respond = (response) => dispatchCapability({ [channel]: () => response }, { senderUrl: entry, entrypoint: entry, channel, payload: {} });
    assert.deepEqual(await respond(good), good);
    for (const [field, facts] of Object.entries(spec.wire)) {
      assert.deepEqual({ nullable: facts.nullable, optional: facts.optional }, notNullable, field);
      await assert.rejects(respond({ ...good, [field]: null }), /capability refused/, `${field}: null`);
      const { [field]: _omitted, ...without } = good;
      await assert.rejects(respond(without), /capability refused/, `${field}: absent`);
    }
  });
}
test('the renderer update UI (a consumer) handles exactly the published state and reason spellings', async () => {
  const ui = await read('src/renderer/update.js');
  const keys = (block) => [...block.matchAll(/(?:^|[{,])\s*'?([a-z]+)'?:/g)].map((m) => m[1]);
  const messages = keys(/const messages = \{([\s\S]*?)\};/.exec(ui)[1]);
  // MSGR-11.67-DESKTOP: the reasons are update-offer.js's, shared with delivery.js.
  const offer = await read('src/renderer/update-offer.js');
  const reasons = keys(/const reasons = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(offer)[1]);
  assert.deepEqual(messages.filter((k) => k !== 'unavailable'), [...updateStates]);
  assert.deepEqual(reasons, updateReasons.filter((r) => r !== ''));
});
test('the consumer expectation fixture asserts only facts the proposal publishes', async () => {
  for (const fixture of consumerFixtures) {
    const consumer = parseYamlSubset(await read(fixture.file));
    assert.equal(consumer.key, fixture.key); assert.equal(consumer.coverage, 'expectation-fixture');
    for (const dep of consumer.dependsOn) {
      const producer = exposed[dep.name]?.spec;
      assert.ok(producer, `${dep.name} is exposed`);
      for (const field of dep.requires.fields) assert.ok(producer.fields.includes(field), `${dep.name}.${field}`);
      for (const [field, facts] of Object.entries(dep.requires.wire)) assert.deepEqual(facts, producer.wire[field], `${dep.name}.${field}`);
    }
  }
});
test('every receipt mutation applies to the current proposal exactly once', () => {
  for (const m of mutations) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
  assert.throws(() => mutateEntry(proposalText, 'msgr-update-manifest', '    - nothing\n', ''), /not unique/);
});
test('the retained contract_gate.py receipts checked this exact proposal and fixture, and every scenario held', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.ticket, 'MSGR-16.17-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.producerProposal, { record: proposalFile, sha256: sha256(proposalText) }, 're-run `npm run contract:receipts`');
  for (const fixture of consumerFixtures) {
    assert.deepEqual(receipts.consumerFixtures.find((f) => f.key === fixture.key),
      { key: fixture.key, coverage: 'expectation-fixture', record: fixture.file, sha256: sha256(await read(fixture.file)) });
  }
  assert.deepEqual(receipts.assignedNames, [...assignedNames]); assert.deepEqual(receipts.consumedNames, []);
  for (const name of exposedNames) {
    assert.deepEqual(receipts.resolved[name].consumers.map((c) => c.key), consumerFixtures.map((f) => f.key), `${name}: the lane resolved the consumer`);
    assert.ok(receipts.resolved[name].producers.includes('MSGR-16.17-DESKTOP'), `${name}: the lane resolved the producer`);
    assert.deepEqual(receipts.registeredStoreConsumers[name], [], `${name}: no registered-store consumer is claimed`);
  }
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  const compatible = byName['compatible candidate pair'];
  assert.equal(compatible.exit, 0); assert.equal(compatible.pass, true); assert.equal(compatible.producer.sha256, sha256(proposalText));
  assert.deepEqual(compatible.verdict.contracts.map((c) => c.name).sort(), [...exposedNames].sort());
  for (const name of exposedNames) {
    assert.deepEqual(compatible.consumers[name].map((c) => c.coverage), ['expectation-fixture']);
    assert.ok(!compatible.verdict.details.some((d) => d.startsWith(`${name}: no consumers`)), `${name}: the checker saw a consumer`);
  }
  for (const m of mutations) {
    const s = byName[m.scenario];
    assert.ok(s, m.scenario); assert.equal(s.exit, m.expectedExit, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.equal(s.producer.sha256, sha256(mutateEntry(proposalText, m.name, m.from, m.to)), `${m.scenario}: bound to the exact mutant`);
    if (m.expectedExit === 1) assert.deepEqual(s.verdict.breaking_consumers, ['MSGR-16.13-DESKTOP'], m.scenario);
    else assert.equal(s.verdict.error, true, m.scenario);
  }
  for (const kind of ['required-field removal', 'wire-name mismatch', 'nullable boundary', 'optional boundary', 'enum boundary', 'unverifiable']) {
    assert.ok(receipts.scenarios.some((s) => s.scenario.startsWith('manifest ') && s.scenario.includes(kind)), kind);
  }
  const noop = receipts.scenarios.find((s) => s.scenario.startsWith('no consumer in the store'));
  assert.equal(noop.exit, 0); assert.equal(noop.countsAsEvidence, false, 'a zero exit with no consumer is never compatibility evidence');
  assert.doesNotMatch(JSON.stringify(receipts), /\/Users\/|\/home\/|\/private\/|\/var\/folders\//, 'no host path is retained');
});
