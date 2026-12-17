// MSGR-18.6-DESKTOP AC7 / AC8: the blackboard proposal contracts/msgr-18-6-desktop.yaml against the PRODUCTION codec
// (dist/main/account-sync-codec.js) and the retained byte-exact vectors, and the retained contract_gate.py receipts
// (test/fixtures/contracts/nickname-receipts.json, written by scripts/nickname-contract-receipts.mjs) bound to the exact
// proposal bytes: a compatible pair passes, required-field / wire-name / nullable / optional / enum mutations of the published
// MSGR-18.5-IOS producer exit 1 naming this consumer, a consumer rename exits 1, an unverifiable assertion exits 2, and a store
// without this consumer is labelled a no-op, never evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { accountFamilies, decodeAccountDocument, encodeAccountDocument, nicknameEnums, nicknameFieldOrder, nicknameNullable, nicknameOptional,
  nicknameWire } from '../dist/main/account-sync-codec.js';
import { capabilities } from '../dist/main/security.js';
import { unpad } from '../dist/main/sync-codec.js';
import { consumerMutations, upstream, upstreamMutations } from '../scripts/nickname-contract-receipts.mjs';
import { redactHostPaths } from '../scripts/quote-contract-receipts.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const proposalText = await read('contracts/msgr-18-6-desktop.yaml');
const record = parseYamlSubset(proposalText);
const vectors = JSON.parse(await read('test/fixtures/nicknames/vectors.json'));
const receipts = JSON.parse(await read('test/fixtures/contracts/nickname-receipts.json'));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

test('MSGR-18.6 AC7 the proposal names exactly its assignment: no exposed handoff, dependsOn msgr-nickname-sync-v1 as a structured map, a registered checker', () => {
  assert.equal(record.key, 'MSGR-18.6-DESKTOP');
  assert.deepEqual(record.exposes, [], 'no new exposed handoff');
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['msgr-nickname-sync-v1']);
  assert.ok(record.dependsOn.every((d) => typeof d === 'object' && d.requires && Array.isArray(d.requires.fields) && typeof d.requires.wire === 'object'),
    'structured {name, requires: {fields, wire}}, never a bare ticket key');
  assert.doesNotMatch(proposalText, /^- MSGR-/m, 'no bare ticket-key dependsOn item');
  assert.doesNotMatch(proposalText, /type: artifact/, 'artifact is not a registered checker');
  assert.deepEqual(record.exposedSurface, { capabilities: ['nicknames.status', 'nicknames.set'], registrationApi: false, recoveryKeyApi: false });
  for (const channel of record.exposedSurface.capabilities) assert.ok(Object.hasOwn(capabilities, channel), `${channel} is in the registry`);
  for (const fact of ['contactProfile', 'producer', 'accountSync', 'calls', 'designArtboard', 'deferredObservations']) assert.ok(record.prerequisites[fact], fact);
  assert.match(record.prerequisites.calls, /named gap/);
  assert.match(record.prerequisites.deferredObservations, /NOT passed/);
});

test('MSGR-18.6 AC7 every dependsOn fact is the production codec\'s serialized name, nullability, optionality and enum spelling', () => {
  const { requires } = record.dependsOn[0];
  assert.deepEqual(requires.fields, Object.keys(nicknameWire), 'every field the codec writes, in its order');
  assert.deepEqual(Object.values(nicknameWire), [...nicknameFieldOrder], 'the serialized names are the fixed key order');
  assert.deepEqual(Object.keys(requires.wire), requires.fields);
  for (const field of requires.fields) {
    assert.deepEqual(requires.wire[field], { name: nicknameWire[field], nullable: nicknameNullable.includes(field), optional: nicknameOptional.includes(field),
      ...(nicknameEnums[field] ? { enum: [...nicknameEnums[field]] } : {}) }, field);
  }
  assert.deepEqual([nicknameNullable.length, nicknameOptional.length], [0, 0], 'every field required, none nullable');
});

test('MSGR-18.6 AC7 the referenced vectors resolve and round-trip through the production codec; the published inventory is unchanged', () => {
  for (const text of [vectors.set, vectors.remove]) {
    const decoded = decodeAccountDocument(Buffer.from(text));
    assert.ok(decoded, 'the vector decodes');
    assert.equal(unpad(encodeAccountDocument(decoded)).toString('utf8'), text, 're-encoded byte for byte');
  }
  assert.equal(accountFamilies.length, 10, 'msgr-linked-account-state-v1 keeps its ten published families');
  assert.equal(accountFamilies.includes('nicknameSync'), false);
});

test('MSGR-18.6 AC8 the retained contract_gate.py receipts are bound to this proposal and cover compatible, breaking (exit 1), unverifiable (exit 2) and no-op runs', () => {
  assert.equal(receipts.ticket, 'MSGR-18.6-DESKTOP');
  assert.equal(receipts.allPass, true, 'every scenario met its expected exit');
  assert.equal(receipts.consumerProposal.sha256, sha256(proposalText), 'the receipts were taken over EXACTLY this proposal (re-run the collector after any change)');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: ['msgr-nickname-sync-v1'] });
  assert.match(receipts.command, /contract_gate\.py <isolated>\/<instance> MSGR-18\.5-IOS --worktree/);
  assert.deepEqual(receipts.upstreamProducers.map((p) => [p.key, p.record, p.names]), [[upstream.key, upstream.record, upstream.names]]);
  assert.match(receipts.upstreamProducers[0].sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(receipts.resolved[upstream.key]['msgr-nickname-sync-v1'].producers, ['MSGR-18.5-IOS'], 'the lane readers resolve the producer');
  assert.ok(receipts.resolved[upstream.key]['msgr-nickname-sync-v1'].consumers.some((c) => c.key === 'MSGR-18.6-DESKTOP'), '... and this consumer');
  const [compatible, ...rest] = receipts.scenarios;
  assert.equal(compatible.expectedExit, 0); assert.equal(compatible.exit, 0);
  assert.deepEqual(compatible.consumers['msgr-nickname-sync-v1'].find((c) => c.key === 'MSGR-18.6-DESKTOP'),
    { key: 'MSGR-18.6-DESKTOP', coverage: 'implemented-candidate-proposal', record: 'contracts/msgr-18-6-desktop.yaml', sha256: sha256(proposalText) });
  assert.ok(compatible.verdict.contracts.some((c) => c.name === 'msgr-nickname-sync-v1' && c.type === 'mock'), 'the checker really saw the pair');
  const breaking = rest.filter((s) => s.expectedExit === 1);
  assert.deepEqual(breaking.map((s) => s.scenario), [...upstreamMutations, ...consumerMutations].filter((m) => m.expectedExit === 1).map((m) => m.scenario));
  for (const s of breaking) {
    assert.equal(s.exit, 1, s.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-18.6-DESKTOP'), `${s.scenario} names the consumer`);
  }
  const unverifiable = rest.filter((s) => s.expectedExit === 2);
  assert.equal(unverifiable.length, 1);
  assert.equal(unverifiable[0].exit, 2, 'an unverifiable assertion never passes');
  const noop = rest.at(-1);
  assert.equal(noop.countsAsEvidence, false, 'a zero exit with no matching consumer is rejected as a no-op');
  assert.equal(noop.consumers['msgr-nickname-sync-v1'].some((c) => c.key === 'MSGR-18.6-DESKTOP'), false);
  assert.ok(receipts.isolatedStore.publishedRecords.every((r) => r.key !== 'MSGR-18.6-DESKTOP'), 'a candidate, never relabelled as registered');
  assert.doesNotMatch(JSON.stringify(receipts), /\/Users\/|\/home\//, 'no host path retained');
  // Review round (receipts nit): the gate's stderr names directories outside the scrubbed prefixes; none is retained.
  for (const s of receipts.scenarios) assert.doesNotMatch(s.stderr ?? '', /(?:^|[\s'"(=:])\/[^\s'"]/m, `${s.scenario}: no absolute host path in stderr`);
});

test('MSGR-18.6 review: the collector redacts every absolute path left in the gate\'s stderr, and nothing else', () => {
  assert.equal(redactHostPaths("fatal: cannot change to '/private/tmp/subprojects/repos/msgr-server': No such file\n/var/folders/x/y gone"),
    "fatal: cannot change to '<host-path>': No such file\n<host-path> gone");
  assert.equal(redactHostPaths('<isolated>/instance and <gantry>/.claude stay; a/b is relative'), '<isolated>/instance and <gantry>/.claude stay; a/b is relative');
});
