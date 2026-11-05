// MSGR-12.8-DESKTOP AC3/AC4: the blackboard proposal contracts/msgr-12-8-desktop.yaml against the PRODUCTION codec
// (dist/main/history-codec.js) and the published MSGR-7.6-IOS schema (copied verbatim into fixtures/history/, sha256-pinned in
// provenance.json), plus the retained contract_gate.py receipts pinned to the exact proposal, producer record and schema bytes.
// The mock checker proves field/wire facts only; the schema's crypto, byte lengths and closure are proven by the production
// codec in test/history-codec.test.mjs and the import path in test/history-import.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { decisionFields, decisionNullable, decisionOptional, decisionValues, decisionWire } from '../dist/main/history-codec.js';
import { mutateEntry } from '../scripts/contract-receipts.mjs';
import { consumedNames, consumerMutations, exposedNames, proposalFile, receiptsFile, upstreamMutations, upstreams } from '../scripts/history-contract-receipts.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { provenance, schema } from './fixtures/history/phone.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const proposalText = await read(proposalFile);
const record = parseYamlSubset(proposalText);
const name = 'msgr-linked-history-transfer-v1';

test('AC3: the proposal exposes nothing and depends on exactly msgr-linked-history-transfer-v1, as a structured {name, requires: {fields, wire}} map', () => {
  assert.equal(record.key, 'MSGR-12.8-DESKTOP');
  assert.deepEqual(record.exposes, [...exposedNames]); assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), [...consumedNames]); assert.deepEqual(consumedNames, [name]);
  const [d] = record.dependsOn;
  assert.deepEqual(Object.keys(d), ['name', 'requires']); assert.deepEqual(Object.keys(d.requires), ['fields', 'wire']);
  assert.ok(d.requires.fields.length > 0, 'not an empty declaration');
  assert.deepEqual(Object.keys(d.requires.wire), d.requires.fields, 'one wire entry per field, in order');
  assert.doesNotMatch(proposalText, /^- MSGR-\d/m, 'no bare ticket-key dependency');
  assert.doesNotMatch(proposalText, /type: artifact/, 'artifact is not a registered checker');
  assert.deepEqual(upstreams.map((u) => [u.key, u.names[0], u.record]), [['MSGR-7.6-IOS', name, 'contracts/msgr-7-6-ios.yaml']]);
});

test('AC3: every field/wire fact is the production decoder\'s exported name, nullability, optionality and exact enum spelling', () => {
  const req = record.dependsOn[0].requires;
  assert.deepEqual(req.fields, [...decisionFields], 'the ten published fields, in the producer\'s serialization order');
  for (const field of req.fields) {
    const w = req.wire[field];
    assert.equal(w.name, decisionWire[field].name, `${field}: serialized name`);
    assert.equal(w.nullable, decisionNullable.includes(field), `${field}: nullable`); assert.equal(w.nullable, decisionWire[field].nullable);
    assert.equal(w.optional, decisionOptional.includes(field), `${field}: optional`); assert.equal(w.optional, decisionWire[field].optional);
    assert.deepEqual(w.enum, decisionWire[field].enum ? [...decisionWire[field].enum] : undefined, `${field}: enum`);
  }
  assert.deepEqual(req.wire.decision.enum, [...decisionValues]);
});

test('AC3: the referenced schema and vector paths resolve, and the published schema\'s key order and decisions are the decoder\'s', async () => {
  assert.equal(provenance.schema.file, 'contracts/schemas/linked-history-transfer-v1.json');
  for (const path of ['test/fixtures/history/linked-history-transfer-v1.json', 'test/fixtures/history/provenance.json', 'src/main/history-codec.ts', 'src/main/history-import.ts']) {
    assert.ok((await stat(new URL(path, root))).isFile(), path);
  }
  assert.ok(proposalText.includes('contracts/schemas/linked-history-transfer-v1.json'), 'the proposal references the producer schema');
  assert.ok(proposalText.includes('test/fixtures/history/linked-history-transfer-v1.json'), 'and the retained counterpart vectors');
  assert.deepEqual(schema.keyExchange.plaintextKeyOrder, [...decisionFields]);
  assert.deepEqual(schema.keyExchange.decisionValues, [...decisionValues]);
});

test('AC4: every mutation applies exactly once to the record bytes it claims', async () => {
  for (const m of consumerMutations) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
  for (const m of consumerMutations) assert.throws(() => mutateEntry(proposalText, m.name, '      missing:\n', ''), /not unique|mutation target/);
  const producer = await read('test/fixtures/history/msgr-7-6-ios.yaml');
  assert.equal(sha256(producer), provenance.producerRecord.sha256, 'the retained copy is the published producer record');
  for (const m of upstreamMutations) assert.notEqual(mutateEntry(producer, m.name, m.from, m.to), producer, m.scenario);
});

test('AC4: the retained contract_gate.py receipts checked these exact records and schema, and every scenario held', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.ticket, 'MSGR-12.8-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.consumerProposal, { record: proposalFile, sha256: sha256(proposalText), publishedFormSha256: sha256(proposalText) },
    're-run `npm run contract:history-receipts`; publishedFormSha256 is the record contract_gate.py --publish stored, read back');
  assert.doesNotMatch(proposalText, /^\s*#/m, 'no comment: --publish drops comments, so a commented proposal can never read back byte-identical');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: [...consumedNames] });
  assert.deepEqual(receipts.upstreamProducers[0].schemas, [{ file: 'contracts/schemas/linked-history-transfer-v1.json', sha256: provenance.schema.sha256 }],
    'the schema the gate saw is the one the codec tests read');
  assert.equal(receipts.upstreamProducers[0].sha256, provenance.producerRecord.sha256, 'the producer record the gate saw');
  assert.ok(receipts.isolatedStore.publishedRecords.every((r) => r.key !== 'MSGR-12.8-DESKTOP'), 'an older published record of this ticket is never a participant');
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  const ok = byName['consumed: compatible pair (published MSGR-7.6-IOS vs candidate consumer)'];
  assert.equal(ok.exit, 0); assert.equal(ok.pass, true);
  assert.equal(ok.producer.coverage, 'registered-store');
  assert.ok(ok.verdict.contracts.some((c) => c.name === name && c.type === 'mock'), 'a registered checker (mock) ran');
  assert.deepEqual(ok.consumers[name].find((c) => c.key === 'MSGR-12.8-DESKTOP'),
    { key: 'MSGR-12.8-DESKTOP', coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(proposalText) });
  assert.ok(receipts.resolved['MSGR-7.6-IOS'][name].producers.includes('MSGR-7.6-IOS'), 'the lane resolved the producer');
  for (const c of ok.consumers[name]) assert.ok(['registered-store', 'implemented-candidate-proposal', 'expectation-fixture'].includes(c.coverage), c.key);
  for (const m of upstreamMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, 1, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-12.8-DESKTOP'), `${m.scenario}: names this consumer`);
  }
  for (const m of consumerMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, m.expectedExit, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.equal(s.consumers[m.name][0].sha256, sha256(mutateEntry(proposalText, m.name, m.from, m.to)), `${m.scenario}: the changed consumer participated`);
  }
  for (const kind of ['required-field removal', 'wire-name mismatch', 'nullable boundary', 'optional boundary', 'enum boundary', 'unverifiable']) {
    assert.ok(receipts.scenarios.some((s) => s.scenario.includes(kind)), kind);
  }
  assert.equal(receipts.scenarios.find((s) => s.scenario.includes('unverifiable')).exit, 2, 'could not run is exit 2, never a pass');
  const noop = receipts.scenarios.find((s) => s.scenario.startsWith('consumed: store without this consumer'));
  assert.equal(noop.exit, 0); assert.equal(noop.countsAsEvidence, false, 'a zero exit with no consumer is never compatibility evidence');
  assert.doesNotMatch(JSON.stringify(receipts), /\/Users\/|\/home\/|\/private\/|\/var\/folders\//, 'no host path is retained');
});

test('AC4 publish: the real contract_gate.py --publish wrote this exact proposal into an isolated store copy, and its read-back matches', async () => {
  const { publish } = JSON.parse(await read(receiptsFile));
  assert.match(publish.command, /contract_gate\.py <isolated>\/<instance> MSGR-12\.8-DESKTOP --worktree <worktree> --publish$/);
  assert.match(publish.target, /^isolated-store-copy/, 'never the live store');
  assert.equal(publish.exit, 0);
  assert.equal(publish.verdict.key, 'MSGR-12.8-DESKTOP');
  assert.equal(publish.verdict.published, true); assert.equal(publish.verdict.error, false);
  assert.deepEqual(publish.storedRecord, { file: 'contracts/msgr-12-8-desktop.yaml', sha256: sha256(proposalText), byteIdenticalToProposal: true });
  assert.deepEqual(publish.referencedFiles, [{ file: 'contracts/schemas/linked-history-transfer-v1.json', sha256: provenance.schema.sha256, resolves: true, matchesProducerSchema: true }]);
  assert.equal(publish.published, true);
});
