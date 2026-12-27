// MSGR-16.14-DESKTOP AC5 / AC6: the blackboard proposal contracts/msgr-16-14-desktop.yaml against the PRODUCTION codecs (update-manifest.ts, updater.ts, security.ts),
// the retained fixtures it references, and the retained contract_gate.py receipts pinned to the exact proposal and producer record bytes. The `mock` checker proves
// field / wire facts only; the signature, digest, trust-root and authorization behavior is proven here and in the release-* suites by the production parsers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { importDist, importScript, subjectPath } from './fixtures/release/subject.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { envelope, manifestBytes, manifestFor, trusted } from './fixtures/update/make-fixtures.mjs';

const { artifactFields, manifestFields, manifestFormat, verifyEnvelope } = await importDist('update-manifest.js');
const { updateReasons, updateStates } = await importDist('updater.js');
const { capabilities } = await importDist('security.js');
const { mutateEntry } = await importScript('contract-receipts.mjs');
const { consumedNames, consumerMutations, exposedNames, proposalFile, receiptsFile, upstreamMutations, upstreams, referencedVectors } = await importScript('release-contract-receipts.mjs');

const read = (path) => readFile(subjectPath(path), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const proposalText = await read(proposalFile);
const record = parseYamlSubset(proposalText);
const requires = (name) => record.dependsOn.find((d) => d.name === name).requires;

/** What the lane and the ticket require of the shape; empty when the text is a valid proposal. */
function shapeProblems(text) {
  const parsed = parseYamlSubset(text), problems = [];
  if (!Array.isArray(parsed.exposes) || parsed.exposes.length !== 0) problems.push('exposes is not the empty list');
  if (!Array.isArray(parsed.dependsOn) || parsed.dependsOn.length === 0) problems.push('dependsOn is empty');
  for (const d of Array.isArray(parsed.dependsOn) ? parsed.dependsOn : []) {
    if (typeof d !== 'object' || d === null || Array.isArray(d)) { problems.push(`bare dependsOn item ${JSON.stringify(d)}`); continue; }
    if (JSON.stringify(Object.keys(d)) !== '["name","requires"]' || JSON.stringify(Object.keys(d.requires ?? {})) !== '["fields","wire"]') problems.push(`${d.name}: not {name, requires: {fields, wire}}`);
    else if (JSON.stringify(Object.keys(d.requires.wire)) !== JSON.stringify(d.requires.fields.filter((f) => f !== 'schemaVersion'))) problems.push(`${d.name}: one wire entry per read field`);
  }
  if (/^- MSGR-\d/m.test(text)) problems.push('a bare ticket-key dependency');
  if (/type: artifact/.test(text)) problems.push('artifact is not a registered checker');
  if (/^\s*#/m.test(text)) problems.push('a comment (--publish drops it, so it could never read back byte-identical)');
  return problems;
}

test('AC5: the proposal exposes nothing and depends on exactly the assigned and preserved names, as structured {name, requires: {fields, wire}} maps', () => {
  assert.equal(record.key, 'MSGR-16.14-DESKTOP');
  assert.deepEqual(record.exposes, [...exposedNames]); assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), [...consumedNames]);
  assert.deepEqual(consumedNames, ['msgr-update-manifest', 'desktop-capability-update-status', 'desktop-capability-update-install'], 'the assigned name plus the two preserved update records');
  assert.deepEqual(shapeProblems(proposalText), []);
  assert.deepEqual(upstreams.map((u) => [u.key, u.record, u.names.length]), [['MSGR-16.17-DESKTOP', 'contracts/msgr-16-17-desktop.yaml', 3]]);
});

test('AC5 failure boundary: a bare ticket key, an artifact checker, a comment, an empty or malformed declaration is refused', () => {
  const bad = {
    'bare key': proposalText.replace(/dependsOn:\n(?:.*\n)*?vectors:/, "dependsOn:\n- MSGR-16.17-DESKTOP\nvectors:"),
    artifact: `${proposalText}type: artifact\n`, comment: `# note\n${proposalText}`, empty: proposalText.replace(/dependsOn:\n(?:.*\n)*?vectors:/, 'dependsOn: []\nvectors:'),
    exposesSomething: proposalText.replace('exposes: []', 'exposes:\n- name: x\n  type: mock'),
    extraKey: proposalText.replace('  requires:\n    fields:', '  extra: 1\n  requires:\n    fields:'),
  };
  for (const [name, text] of Object.entries(bad)) {
    assert.notEqual(text, proposalText, `${name} mutation applied`);
    assert.notDeepEqual(shapeProblems(text), [], name);
  }
});

test('AC5 msgr-update-manifest: every field/wire fact is the production parser\'s exact name, nullability, optionality and enum spelling', () => {
  const req = requires('msgr-update-manifest');
  assert.deepEqual(req.fields, [...manifestFields]);
  assert.deepEqual(Object.keys(req.wire), req.fields);
  for (const field of req.fields) assert.deepEqual([req.wire[field].name, req.wire[field].nullable, req.wire[field].optional], [field, false, false], field);
  assert.deepEqual(req.wire.format.enum, [manifestFormat]); assert.equal(manifestFormat, 'msgr-update-manifest/1');
  for (const field of ['version', 'platform', 'notes', 'artifact']) assert.equal(req.wire[field].enum, undefined, `${field} has no enum`);
  assert.deepEqual([...artifactFields], ['file', 'size', 'sha256']);
  // Counterpart: the production parser refuses exactly what the wire facts say it must (a null, an absent field, a second spelling, an extra field).
  const good = manifestFor('1.2.3', 'notes'), send = (manifest) => verifyEnvelope(envelope(manifestBytes(manifest), trusted.privateKey), trusted.trustRoot).ok;
  assert.equal(send({ ...good, platform: 'linux-x64' }), true, 'the control: a well-formed signed manifest verifies');
  for (const field of manifestFields) {
    assert.equal(send({ ...good, platform: 'linux-x64', [field]: null }), false, `null ${field}`);
    const { [field]: _omitted, ...without } = { ...good, platform: 'linux-x64' };
    assert.equal(send(without), false, `missing ${field}`);
  }
  assert.equal(send({ ...good, platform: 'linux-x64', format: 'msgr-update-manifest/2' }), false, 'a second format spelling');
  assert.equal(send({ ...good, platform: 'linux-x64', extra: 1 }), false, 'an extra field');
  assert.equal(send({ ...good, platform: 'linux-x64', artifact: { ...good.artifact, sha256: null } }), false);
  const signedByStranger = verifyEnvelope(envelope(manifestBytes({ ...good, platform: 'linux-x64' }), trusted.privateKey), manifestBytes({}));
  assert.equal(signedByStranger.ok, false, 'a trust root that is not an Ed25519 public key verifies nothing');
});

test('AC5 update.status / update.install: the preserved requirement records are security.ts\'s own response fields and updater.ts\'s own enum spellings', () => {
  for (const [name, channel] of [['desktop-capability-update-status', 'update.status'], ['desktop-capability-update-install', 'update.install']]) {
    const req = requires(name);
    assert.deepEqual(req.fields, Object.keys(capabilities[channel].response), `${name} fields`);
    assert.equal(req.wire.state.nullable, false); assert.equal(req.wire.state.optional, false);
    assert.deepEqual(req.wire.state.enum, [...updateStates], `${name} state enum`);
  }
  const status = requires('desktop-capability-update-status');
  assert.deepEqual(status.wire.reason.enum, ['', ...updateReasons].filter((r, i, all) => all.indexOf(r) === i));
  for (const field of ['offeredVersion', 'notes']) assert.deepEqual([status.wire[field].nullable, status.wire[field].optional, status.wire[field].enum], [false, false, undefined]);
  // The attended update evidence of the release gate reads these very answers (release-evidence.ts updateAnswer, through the same response spec).
  assert.deepEqual(Object.keys(capabilities['update.status'].response), ['schemaVersion', 'state', 'reason', 'offeredVersion', 'notes']);
});

test('AC5 vectors: every referenced path resolves, and the evidence fixture is the one the release suites run on', async () => {
  const vectors = referencedVectors(proposalText);
  assert.deepEqual(vectors, record.vectors);
  assert.ok(vectors.length >= 3);
  for (const path of vectors) assert.ok((await stat(subjectPath(path))).isFile(), path);
  assert.ok(vectors.includes('test/fixtures/release/make-evidence.mjs') && vectors.includes('test/fixtures/update/make-fixtures.mjs') && vectors.includes('test/fixtures/update/retained/trusted.json'));
  assert.ok(record.retainedEvidence.command === 'npm run release:evidence' && record.retainedEvidence.receipts === receiptsFile);
});

test('AC5 incomplete: the proposal mirrors every kind of the release-readiness manifest, all incomplete and owned by the MSGR operator', async () => {
  const { obligations, obligationKinds } = await importDist('release-readiness.js');
  assert.deepEqual(record.incomplete.map((row) => row.manifest.replace(/^src\/main\/release-readiness\.ts kind /, '')), [...obligationKinds]);
  for (const row of record.incomplete) assert.deepEqual([row.status, row.owner, row.releaseBlocking], ['incomplete', 'MSGR operator', 'MSGR-16.14-DESKTOP']);
  assert.ok(obligations().every((row) => row.status === 'incomplete'));
});

test('AC6: every consumer mutation applies exactly once to the proposal bytes it claims', () => {
  for (const m of consumerMutations) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
  for (const m of consumerMutations) assert.throws(() => mutateEntry(proposalText, m.name, '      missing:\n', ''), /not unique|mutation target/);
});

test('AC6: the retained contract_gate.py receipts checked these exact records and fixtures, and every scenario held', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.ticket, 'MSGR-16.14-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.consumerProposal, { record: proposalFile, sha256: sha256(proposalText), publishedFormSha256: sha256(proposalText) },
    're-run `npm run contract:release-receipts`; publishedFormSha256 is the record contract_gate.py --publish stored, read back');
  assert.doesNotMatch(proposalText, /^\s*#/m, 'no comment: --publish drops comments, so a commented proposal can never read back byte-identical');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: [...consumedNames] });
  assert.equal(receipts.schemasBound, true);
  assert.deepEqual(receipts.referencedSchemas.filter((s) => s.referencedBy === 'MSGR-16.14-DESKTOP').map((s) => s.file), record.vectors);
  for (const s of receipts.referencedSchemas.filter((x) => x.referencedBy === 'MSGR-16.14-DESKTOP')) assert.equal(s.sha256, sha256(await read(s.file)), `${s.file}: the vector bytes the gate saw`);
  assert.ok(receipts.isolatedStore.publishedRecords.every((r) => r.key !== 'MSGR-16.14-DESKTOP'), 'an older published record of this ticket is never a participant');
  assert.equal(receipts.upstreamProducers[0].key, 'MSGR-16.17-DESKTOP');
  assert.match(receipts.upstreamProducers[0].sha256, /^[0-9a-f]{64}$/);
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  const ok = byName['consumed: compatible pair (published MSGR-16.17-DESKTOP vs candidate consumer)'];
  assert.equal(ok.exit, 0); assert.equal(ok.pass, true); assert.equal(ok.producer.coverage, 'registered-store');
  for (const name of consumedNames) {
    assert.ok(ok.verdict.contracts.some((c) => c.name === name && c.type === 'mock'), `${name}: a registered checker (mock) ran`);
    assert.deepEqual(ok.consumers[name].find((c) => c.key === 'MSGR-16.14-DESKTOP'), { key: 'MSGR-16.14-DESKTOP', coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(proposalText) });
    assert.ok(receipts.resolved['MSGR-16.17-DESKTOP'][name].producers.includes('MSGR-16.17-DESKTOP'), `${name}: the lane resolved the producer`);
    assert.ok(receipts.resolved['MSGR-16.17-DESKTOP'][name].consumers.some((c) => c.key === 'MSGR-16.14-DESKTOP'), `${name}: the lane resolved this consumer`);
    for (const c of ok.consumers[name]) assert.ok(['registered-store', 'implemented-candidate-proposal', 'expectation-fixture'].includes(c.coverage), `${name} ${c.key}`);
  }
  for (const m of upstreamMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, 1, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-16.14-DESKTOP'), `${m.scenario}: names this consumer`);
    assert.match(s.producer.sha256, /^[0-9a-f]{64}$/); assert.notEqual(s.producer.sha256, receipts.upstreamProducers[0].sha256, `${m.scenario}: the MUTATED producer bytes were checked`);
    assert.deepEqual(s.producer.mutation, { from: m.from, to: m.to });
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
  assert.ok(noop.consumers['msgr-update-manifest'].every((c) => c.key !== 'MSGR-16.14-DESKTOP'), 'the no-op store had no consumer of ours');
  assert.doesNotMatch(JSON.stringify(receipts), /\/Users\/|\/home\/|\/private\/|\/var\/folders\//, 'no host path is retained');
});

test('AC6 publish: the real contract_gate.py --publish wrote this exact proposal into an isolated store copy, and its read-back matches', async () => {
  const { publish } = JSON.parse(await read(receiptsFile));
  assert.ok(publish, 're-run `npm run contract:release-receipts`: no publish receipt');
  assert.match(publish.command, /contract_gate\.py <isolated>\/<instance> MSGR-16\.14-DESKTOP --worktree <worktree> --publish$/);
  assert.match(publish.target, /^isolated-store-copy/, 'never the live store');
  assert.equal(publish.exit, 0); assert.equal(publish.verdict.key, 'MSGR-16.14-DESKTOP');
  assert.equal(publish.verdict.published, true, 'the gate verified its own store copy before reporting published'); assert.equal(publish.verdict.error, false);
  assert.deepEqual(publish.storedRecord, { file: 'contracts/msgr-16-14-desktop.yaml', sha256: sha256(proposalText), byteIdenticalToProposal: true },
    'the stored record read back is this proposal byte for byte');
  assert.deepEqual(publish.referencedFiles.map((f) => f.file), record.vectors);
  assert.ok(publish.referencedFiles.every((f) => f.resolves === true && /^[0-9a-f]{64}$/.test(f.sha256)), 'every referenced vector resolves');
  assert.equal(publish.published, true);
});
