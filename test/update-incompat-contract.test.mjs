// MSGR-16.13-DESKTOP AC4/AC5: the blackboard proposal contracts/msgr-16-13-desktop.yaml against the PRODUCTION codec and
// updater constants (dist/main/delivery-codec.js, update-manifest.js, updater.js, security.js), the published facts it
// re-carries, and the retained contract_gate.py receipts pinned to the exact proposal and upstream record bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { compatErrorCodes, compatNullable, compatOptional, compatWire } from '../dist/main/delivery-codec.js';
import { capabilities } from '../dist/main/security.js';
import { manifestFields, manifestFormat } from '../dist/main/update-manifest.js';
import { updateReasons, updateStates } from '../dist/main/updater.js';
import { mutateEntry } from '../scripts/contract-receipts.mjs';
import { consumedNames, consumerMutations, exposedNames, proposalFile, receiptsFile, referencedVectors, upstreamMutations, upstreams }
  from '../scripts/update-incompat-contract-receipts.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const proposalText = await read(proposalFile);
const record = parseYamlSubset(proposalText);
const depends = Object.fromEntries(record.dependsOn.map((d) => [d.name, d]));
const expectation = parseYamlSubset(await read('test/fixtures/contracts/msgr-16-13-desktop.expectation.yaml'));
const sibling = parseYamlSubset(await read('contracts/msgr-12-12-desktop.yaml'));
const producer1617Text = await read('contracts/msgr-16-17-desktop.yaml');
const producer1617 = parseYamlSubset(producer1617Text);

test('AC4: the proposal exposes nothing and depends on the two assigned names (plus the preserved update capability records), as structured {name, requires: {fields, wire}} maps', () => {
  assert.equal(record.key, 'MSGR-16.13-DESKTOP');
  assert.deepEqual(record.exposes, [...exposedNames]); assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), [...consumedNames]);
  assert.deepEqual(consumedNames.slice(0, 2), ['msgr-protocol-compatibility-v1', 'msgr-update-manifest'], 'the blackboard assignment');
  for (const d of record.dependsOn) {
    assert.deepEqual(Object.keys(d), ['name', 'requires']); assert.deepEqual(Object.keys(d.requires), ['fields', 'wire']);
    assert.ok(d.requires.fields.length > 0, `${d.name}: not an empty declaration`);
    for (const field of Object.keys(d.requires.wire)) assert.ok(d.requires.fields.includes(field), `${d.name}: wire ${field} is a declared field`);
  }
  assert.doesNotMatch(proposalText, /^- MSGR-\d/m, 'no bare ticket-key dependency');
  assert.doesNotMatch(proposalText, /type: artifact/, 'artifact is not a registered checker');
  assert.deepEqual(upstreams.map((u) => [u.key, u.names]), [['MSGR-1.11-SERVER', ['msgr-protocol-compatibility-v1']],
    ['MSGR-16.17-DESKTOP', ['msgr-update-manifest', 'desktop-capability-update-status', 'desktop-capability-update-install']]]);
});
test('AC4: msgr-protocol-compatibility-v1 facts are the production codec\'s names, nullability, optionality and exact enum, re-carried unchanged', () => {
  const req = depends['msgr-protocol-compatibility-v1'].requires;
  assert.deepEqual(req.fields, Object.keys(compatWire));
  for (const field of req.fields) {
    assert.equal(req.wire[field].name, compatWire[field], `${field}: serialized name`);
    assert.equal(req.wire[field].nullable, compatNullable.includes(field), `${field}: nullable`);
    assert.equal(req.wire[field].optional, compatOptional.includes(field), `${field}: optional`);
  }
  assert.deepEqual(req.wire['error.code'].enum, [...compatErrorCodes]);
  assert.deepEqual(req, sibling.dependsOn.find((d) => d.name === 'msgr-protocol-compatibility-v1').requires, 'the same published facts MSGR-12.12-DESKTOP consumes');
});
test('AC4: msgr-update-manifest facts are the production manifest\'s fields and format, re-carried from the published MSGR-16.17 record', () => {
  const req = depends['msgr-update-manifest'].requires;
  assert.deepEqual(req.fields, [...manifestFields]);
  assert.deepEqual(req.wire.format.enum, [manifestFormat]);
  for (const field of req.fields) assert.deepEqual(req.wire[field], producer1617.exposes.find((e) => e.name === 'msgr-update-manifest').spec.wire[field], field);
});
test('AC4: the update capability records are preserved from the expectation fixture and match the production updater\'s exact spellings and the registry', () => {
  for (const name of ['desktop-capability-update-status', 'desktop-capability-update-install']) {
    assert.deepEqual(depends[name], expectation.dependsOn.find((d) => d.name === name), `${name}: preserved unchanged`);
    assert.deepEqual(depends[name].requires.fields, Object.keys(capabilities[name === 'desktop-capability-update-status' ? 'update.status' : 'update.install'].response));
    assert.deepEqual(depends[name].requires.wire.state.enum, [...updateStates]);
  }
  assert.deepEqual(depends['desktop-capability-update-status'].requires.wire.reason.enum, [...updateReasons]);
});
test('AC3/AC4: provenance cites the original spec and coverage map; every referenced vector and retained path resolves; native rows stay incomplete', async () => {
  assert.equal(record.provenance.source, 'input/desktop-2026-10-23/original-spec.md');
  assert.equal(record.provenance.ownershipMap, 'input/desktop-2026-10-23/coverage.md');
  assert.match(record.provenance.sourceLines[0], /^line 338: .*too old for the protocol is blocked with an update prompt, never silently degraded\.$/);
  assert.match(record.provenance.ownershipLines[0], /^line 74 \(MSGR-16\.13-DESKTOP\): .*too-old protocol gets explicit update prompt\.$/);
  const paths = [...record.vectors, record.retainedEvidence.runner, ...record.retainedEvidence.cases.map((c) => c.file)];
  for (const path of paths) assert.ok((await stat(new URL(path, root))).isFile(), path);
  assert.ok(record.incomplete.length >= 3 && record.incomplete.every((r) => r.status === 'incomplete'), 'never marked passed');
  assert.doesNotMatch(proposalText, /status: passed/);
});
test('AC5: every receipt mutation applies exactly once to the bytes it claims', () => {
  for (const m of consumerMutations) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
  for (const m of consumerMutations) assert.throws(() => mutateEntry(proposalText, m.name, '      missing:\n', ''), /not unique|mutation target/);
});
test('AC5: the retained contract_gate.py receipts checked these exact records and every scenario held', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.ticket, 'MSGR-16.13-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.consumerProposal, { record: proposalFile, sha256: sha256(proposalText) }, 're-run `npm run contract:update-incompat-receipts`');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: ['msgr-protocol-compatibility-v1', 'msgr-update-manifest'] });
  assert.deepEqual(receipts.consumedNames, [...consumedNames]);
  assert.deepEqual(receipts.engine.map((e) => e.file), ['contract_gate.py', 'contract_checkers.py', 'lane_contracts.py']);
  for (const e of receipts.engine) assert.match(e.sha256, /^[0-9a-f]{64}$/, `${e.file}: engine bytes bound`);
  assert.ok(receipts.isolatedStore.publishedRecords.every((r) => r.key !== 'MSGR-16.13-DESKTOP'), 'an older published record of this ticket is never a participant');
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  for (const u of upstreams) {
    const ok = byName[`consumed: compatible pair (published ${u.key} vs candidate consumer)`];
    assert.equal(ok.exit, 0); assert.equal(ok.pass, true);
    assert.equal(ok.producer.sha256, receipts.upstreamProducers.find((p) => p.key === u.key).sha256);
    for (const name of u.names) {
      assert.ok(ok.verdict.contracts.some((c) => c.name === name && c.type === 'mock'), `${name}: a registered checker (mock) ran`);
      assert.deepEqual(ok.consumers[name].find((c) => c.key === 'MSGR-16.13-DESKTOP'),
        { key: 'MSGR-16.13-DESKTOP', coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(proposalText) }, name);
      assert.ok(receipts.resolved[u.key][name].producers.includes(u.key), `${name}: the lane resolved the producer`);
      for (const c of ok.consumers[name]) assert.ok(['registered-store', 'implemented-candidate-proposal', 'expectation-fixture'].includes(c.coverage), c.key);
    }
  }
  for (const m of upstreamMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, 1, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-16.13-DESKTOP'), `${m.scenario}: names this consumer`);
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
  const noops = receipts.scenarios.filter((s) => s.scenario.startsWith('consumed: store without this consumer'));
  assert.equal(noops.length, upstreams.length);
  for (const noop of noops) { assert.equal(noop.exit, 0); assert.equal(noop.countsAsEvidence, false, 'a zero exit with no consumer is never compatibility evidence'); }
  assert.doesNotMatch(JSON.stringify(receipts), /\/Users\/|\/home\/|\/private\/|\/var\/folders\//, 'no host path is retained');
});
test('AC5: referencedVectors reads every vectors list of a record, top-level and nested, exactly as the YAML parser does', () => {
  assert.deepEqual(referencedVectors(proposalText), record.vectors);
  const nested = producer1617.exposes.flatMap((e) => e.spec?.vectors ?? []);
  assert.ok(nested.length > 0, 'the published MSGR-16.17-DESKTOP record references vectors');
  assert.deepEqual(referencedVectors(producer1617Text), [...new Set(nested)]);
  assert.deepEqual(referencedVectors('key: X\nexposes: []\n'), [], 'no vectors, nothing to bind');
});
test('AC5: the receipts bind the exact referenced schema/vector bytes behind every compatible pair', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.schemasBound, true);
  const consumerFiles = record.vectors;
  const producerFiles = { 'MSGR-1.11-SERVER': [], 'MSGR-16.17-DESKTOP': referencedVectors(producer1617Text) };
  assert.deepEqual(receipts.referencedSchemas.map((s) => [s.referencedBy, s.file]),
    [...consumerFiles.map((f) => ['MSGR-16.13-DESKTOP', f]), ...upstreams.flatMap((u) => producerFiles[u.key].map((f) => [u.key, f]))],
    'every vectors path of the candidate proposal and of each published producer record');
  for (const s of receipts.referencedSchemas) {
    assert.equal(s.resolvedIn, 'worktree', `${s.file}: a DESKTOP record's vectors resolve in this checkout`);
    assert.equal(s.sha256, sha256(await read(s.file)), `${s.file}: schema bytes bound (re-run \`npm run contract:update-incompat-receipts\`)`);
  }
  for (const u of upstreams) {
    const ok = receipts.scenarios.find((s) => s.scenario === `consumed: compatible pair (published ${u.key} vs candidate consumer)`);
    assert.deepEqual(ok.schemas.map((s) => [s.referencedBy, s.file]),
      [...consumerFiles.map((f) => ['MSGR-16.13-DESKTOP', f]), ...producerFiles[u.key].map((f) => [u.key, f])], `${u.key}: the pair's schemas`);
    for (const s of ok.schemas) assert.equal(s.sha256, receipts.referencedSchemas.find((r) => r.referencedBy === s.referencedBy && r.file === s.file).sha256);
  }
});
