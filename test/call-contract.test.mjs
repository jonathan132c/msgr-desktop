// MSGR-15.9-DESKTOP: the proposed contract record (contracts/msgr-15-9-desktop.yaml) against the PRODUCTION constants it
// describes, so the record cannot drift from the code: the content-document-call and turn-credentials-response field
// lists, the six call capabilities in registry order, the call states and reasons, and the relay-only policy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { callDocumentFields, callDocumentOptional, turnFields } from '../dist/main/call-codec.js';
import { callStates, endedReasons, offerTimeoutMs } from '../dist/main/call.js';
import { linkedDeviceContextFields } from '../dist/main/identity-adapter.js';
import { capabilities } from '../dist/main/security.js';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { mutateEntry } from '../scripts/contract-receipts.mjs';
import { consumedNames, consumerMutations, proposalFile, receiptsFile, upstreamMutations, upstreams } from '../scripts/call-contract-receipts.mjs';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const proposalText = await readFile(new URL(`../${proposalFile}`, import.meta.url), 'utf8');
const record = parseYamlSubset(proposalText);
const dep = (name) => record.dependsOn.find((d) => d.name === name);

test('the record is MSGR-15.9-DESKTOP\'s, exposes no handoff and names exactly the call capabilities, in registry order', () => {
  assert.equal(record.key, 'MSGR-15.9-DESKTOP');
  assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.exposedSurface.capabilities, Object.keys(capabilities).filter((c) => c.startsWith('call.')));
  assert.equal(record.exposedSurface.registrationApi, false); assert.equal(record.exposedSurface.recoveryKeyApi, false);
  assert.equal(record.exposedSurface.credentialField, 'call.mediaTask.relay');
  assert.ok(Object.hasOwn(capabilities['call.mediaTask'].response, 'relay'));
});
test('content-document-call: the fields, their order and which are optional match the production codec', () => {
  const d = dep('content-document-call').requires;
  assert.deepEqual(d.fields, [...callDocumentFields]);
  assert.deepEqual(Object.entries(d.wire).filter(([, w]) => w.optional).map(([f]) => f), [...callDocumentOptional]);
  for (const [field, w] of Object.entries(d.wire)) { assert.equal(w.name, field); assert.equal(w.nullable, false); }
});
test('turn-credentials-response: exactly the codec\'s required fields, none optional or nullable', () => {
  const d = dep('turn-credentials-response').requires;
  assert.deepEqual(d.fields, [...turnFields]);
  for (const w of Object.values(d.wire)) { assert.equal(w.optional, false); assert.equal(w.nullable, false); }
});
test('msgr-linked-device-context-v1: only context members the producer publishes, state enum unchanged', () => {
  const d = dep('msgr-linked-device-context-v1').requires;
  for (const f of d.fields) assert.ok(linkedDeviceContextFields.includes(f), f);
  assert.deepEqual(d.wire.state.enum, ['unlinked', 'unreadable', 'ready-for-initial-sync']);
});
test('the record\'s call facts are the production ones', () => {
  assert.equal(record.calls.iceTransportPolicy, 'relay');
  assert.equal(record.calls.offerTimeoutMs, offerTimeoutMs);
  assert.deepEqual(record.calls.states.split(', '), [...callStates]);
  assert.deepEqual(record.calls.endedReasons.split(', '), [...endedReasons]);
});
test('the record depends on exactly the consumed names the receipts collector checks', () => {
  assert.deepEqual(record.dependsOn.map((d) => d.name), [...consumedNames]);
  assert.deepEqual(upstreams.flatMap((u) => u.names).sort(), [...consumedNames].sort());
});
test('every receipt mutation applies exactly once to the bytes it claims', () => {
  for (const m of consumerMutations) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
  for (const m of consumerMutations) assert.throws(() => mutateEntry(proposalText, m.name, '      missing:\n', ''), /not unique|mutation target/);
});
test('the retained contract_gate.py receipts checked these exact records and every scenario held', async () => {
  const receipts = JSON.parse(await readFile(new URL(`../${receiptsFile}`, import.meta.url), 'utf8'));
  assert.equal(receipts.ticket, 'MSGR-15.9-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.equal(receipts.generatedBy, 'scripts/call-contract-receipts.mjs');
  assert.deepEqual(receipts.consumerProposal, { record: proposalFile, sha256: sha256(proposalText) }, 're-run `npm run contract:call-receipts`');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: [...consumedNames] });
  assert.ok(receipts.isolatedStore.publishedRecords.every((r) => r.key !== 'MSGR-15.9-DESKTOP'), 'an older published record of this ticket is never a participant');
  for (const r of receipts.isolatedStore.supersededByCandidate) assert.equal(r.file, 'contracts/msgr-15-9-desktop.yaml', 'replaced in place by the candidate');
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  for (const u of upstreams) {
    const ok = byName[`consumed: compatible pair (published ${u.key} vs candidate consumer)`];
    assert.equal(ok.exit, 0, u.key); assert.equal(ok.pass, true, u.key);
    for (const name of u.names) {
      assert.ok(ok.verdict.contracts.some((c) => c.name === name && c.type === 'mock'), `${name}: a registered checker (mock) ran`);
      assert.deepEqual(ok.consumers[name].find((c) => c.key === 'MSGR-15.9-DESKTOP'),
        { key: 'MSGR-15.9-DESKTOP', coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(proposalText) }, name);
      assert.ok(receipts.resolved[u.key][name].producers.includes(u.key), `${name}: the lane resolved the producer`);
    }
  }
  for (const m of upstreamMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, 1, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-15.9-DESKTOP'), `${m.scenario}: names this consumer`);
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
