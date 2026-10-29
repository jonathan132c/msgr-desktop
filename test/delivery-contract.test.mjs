// MSGR-12.12-DESKTOP AC3/AC4: the blackboard proposal contracts/msgr-12-12-desktop.yaml against the PRODUCTION codec
// (dist/main/delivery-codec.js) and the retained msgr-server counterpart vectors (fixtures/delivery/), plus the retained
// contract_gate.py receipts pinned to the exact proposal and upstream record bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { compatErrorCodes, compatNullable, compatOptional, compatWire, decodeCompatRefusal, decodeEnvelopeFrame, decodeSendAnswer,
  encodeAck, encodeSendBody, envelopeFields, envelopeTypes, incompatibleCode, incompatibleStatus, protocolHeaders, protocolVersion } from '../dist/main/delivery-codec.js';
import { httpsSendMessages, observingCompat } from '../dist/main/delivery-ports.js';
import { linkedDeviceContextFields, linkedDeviceStates } from '../dist/main/identity-adapter.js';
import { authedHeaders } from '../dist/main/unlink-ports.js';
import { mutateEntry } from '../scripts/contract-receipts.mjs';
import { consumedNames, consumerMutations, exposedNames, proposalFile, receiptsFile, upstreamMutations, upstreams }
  from '../scripts/delivery-contract-receipts.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { batch, recipient } from './fixtures/delivery/harness.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const proposalText = await read(proposalFile);
const record = parseYamlSubset(proposalText);
const depends = Object.fromEntries(record.dependsOn.map((d) => [d.name, d]));
const compatVectors = JSON.parse(await read('test/fixtures/delivery/server-compat-vectors.json'));
const deliveryVectors = JSON.parse(await read('test/fixtures/delivery/server-delivery-vectors.json'));
const bytes = (value) => new Uint8Array(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)));

test('AC3: the proposal exposes nothing and depends on exactly the two assigned names, as structured {name, requires: {fields, wire}} maps', () => {
  assert.equal(record.key, 'MSGR-12.12-DESKTOP');
  assert.deepEqual(record.exposes, [...exposedNames]); assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), [...consumedNames]);
  assert.deepEqual(consumedNames, ['msgr-protocol-compatibility-v1', 'msgr-linked-device-context-v1']);
  for (const d of record.dependsOn) {
    assert.deepEqual(Object.keys(d), ['name', 'requires']); assert.deepEqual(Object.keys(d.requires), ['fields', 'wire']);
    assert.ok(d.requires.fields.length > 0, `${d.name}: not an empty declaration`);
    assert.deepEqual(Object.keys(d.requires.wire), d.requires.fields, `${d.name}: one wire entry per field, in order`);
  }
  assert.doesNotMatch(proposalText, /^- MSGR-\d/m, 'no bare ticket-key dependency');
  assert.doesNotMatch(proposalText, /type: artifact/, 'artifact is not a registered checker');
  assert.deepEqual(upstreams.map((u) => [u.key, u.names[0]]), [['MSGR-1.11-SERVER', 'msgr-protocol-compatibility-v1'], ['MSGR-12.6-DESKTOP', 'msgr-linked-device-context-v1']]);
});
test('AC3: msgr-protocol-compatibility-v1 facts are the production codec\'s exported names, nullability, optionality and exact enum', () => {
  const req = depends['msgr-protocol-compatibility-v1'].requires;
  assert.deepEqual(req.fields, Object.keys(compatWire));
  for (const field of req.fields) {
    assert.equal(req.wire[field].name, compatWire[field], `${field}: serialized name`);
    assert.equal(req.wire[field].nullable, compatNullable.includes(field), `${field}: nullable`);
    assert.equal(req.wire[field].optional, compatOptional.includes(field), `${field}: optional`);
  }
  assert.deepEqual(req.wire['error.code'].enum, [...compatErrorCodes]); assert.deepEqual([...compatErrorCodes], ['PROTOCOL_INCOMPATIBLE']);
  const sent = protocolHeaders('0.1.0', 'darwin');
  assert.deepEqual(Object.keys(sent), [compatWire['x-msgr-protocol'], compatWire['x-msgr-client']], 'the header names this client sends');
  assert.deepEqual(sent, { 'x-msgr-protocol': String(protocolVersion), 'x-msgr-client': 'msgr-desktop/0.1.0 darwin' });
  assert.equal(protocolHeaders('0.1.0', 'bad\tplatform'), null, 'metadata outside the server rule is never sent');
  assert.equal(protocolHeaders('1'.repeat(60), 'darwin'), null, 'nor over 64 characters');
});
test('AC3 counterpart: the server\'s retained compat vectors decode exactly; every off-contract variant is refused', () => {
  const { status, body } = compatVectors.responses.incompatible;
  assert.deepEqual([status, compatVectors.producer], [incompatibleStatus, 'MSGR-1.11-SERVER']);
  assert.deepEqual(decodeCompatRefusal(status, bytes(body)), body.compat);
  assert.deepEqual(decodeCompatRefusal(status, bytes({ ...body, compat: { ...body.compat, updateUrl: null } })).updateUrl, null, 'updateUrl is nullable');
  assert.equal(decodeCompatRefusal(compatVectors.responses.malformedProtocol.status, bytes(compatVectors.responses.malformedProtocol.body)), null, '400 is not a refusal');
  const variants = [{ ...body, compat: undefined }, { ...body, extra: 1 }, { ...body, error: { ...body.error, code: incompatibleCode.toLowerCase() } },
    { ...body, error: { code: incompatibleCode, message: 'm' } }, { ...body, compat: { acceptedMin: 1, acceptedMax: 1 } },
    { ...body, compat: { ...body.compat, acceptedMin: '1' } }, { ...body, compat: { ...body.compat, updateUrl: 5 } }];
  for (const v of variants) assert.equal(decodeCompatRefusal(status, bytes(v)), null, JSON.stringify(v));
  assert.equal(decodeCompatRefusal(426, bytes('<html>')), null); assert.equal(decodeCompatRefusal(200, bytes(body)), null);
  // The request side of the vectors: the compatible request carries exactly the two header names this client sends.
  assert.deepEqual(Object.keys(compatVectors.requests.compatible.headers), Object.keys(protocolHeaders('0.1.0', 'darwin')));
});
test('AC3 counterpart: delivered-envelope frames, the ack frame, the PUT body and its answers match the server vectors', () => {
  assert.deepEqual([...envelopeTypes], deliveryVectors.provenance.envelopeTypes);
  for (const [name, text] of Object.entries(deliveryVectors.frames)) {
    const decoded = decodeEnvelopeFrame(text);
    assert.ok(decoded, name); assert.deepEqual(decoded, JSON.parse(text), `${name}: decoded exactly`);
    assert.deepEqual(Object.keys(JSON.parse(text)).slice(0, envelopeFields.length), [...envelopeFields]);
  }
  for (const [name, text] of Object.entries(deliveryVectors.refusedFrames)) assert.equal(decodeEnvelopeFrame(text), null, name);
  assert.equal(encodeAck(JSON.parse(deliveryVectors.ack).ack), deliveryVectors.ack);
  assert.throws(() => encodeAck('not-a-guid'), /ack refused/);
  assert.deepEqual(JSON.parse(encodeSendBody(7, batch(1))), { timestamp: 7, messages: batch(1) });
  assert.throws(() => encodeSendBody(7, []), /send refused/); assert.throws(() => encodeSendBody(7, [...batch(1), ...batch(1)]), /send refused/);
  const a = deliveryVectors.answers;
  assert.deepEqual(decodeSendAnswer(a.stored.status, bytes(a.stored.body)), { kind: 'sent' });
  assert.deepEqual(decodeSendAnswer(a.blocked.status, bytes(a.blocked.body)), { kind: 'sent' }, 'a block is indistinguishable, by design');
  assert.deepEqual(decodeSendAnswer(a.mismatched.status, bytes(a.mismatched.body)), { kind: 'mismatched-devices', missingDevices: [3], extraDevices: [] });
  assert.deepEqual(decodeSendAnswer(a.stale.status, bytes(a.stale.body)), { kind: 'stale-devices', staleDevices: [2] });
  assert.deepEqual(decodeSendAnswer(a.unknownRecipient.status, bytes(a.unknownRecipient.body)), { kind: 'unknown-recipient' });
  assert.deepEqual(decodeSendAnswer(a.rateLimited.status, bytes(a.rateLimited.body)), { kind: 'retry' });
  assert.deepEqual(decodeSendAnswer(409, bytes({ error: {} })), { kind: 'retry' }, 'an off-schema 409 never parks');
  assert.deepEqual(decodeSendAnswer(401, bytes({})), { kind: 'retry' }, 'a 401 is the revocation watcher\'s to decide');
  assert.deepEqual(decodeSendAnswer(426, bytes(compatVectors.responses.incompatible.body)).kind, 'incompatible');
});
test('AC3: requests carry the compatibility headers without ever replacing auth, and the probe reports a 426 without calling it a revocation', async () => {
  const auth = { username: `${recipient}.2`, password: 'p'.repeat(24) };
  const sent = authedHeaders(auth, Buffer.from('{}'), { ...protocolHeaders('0.1.0', 'darwin'), authorization: 'Basic forged' });
  assert.equal(sent.authorization, `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`, 'extra headers cannot replace the credential');
  assert.deepEqual([sent['x-msgr-protocol'], sent['x-msgr-client'], sent['content-length']], ['1', 'msgr-desktop/0.1.0 darwin', '2']);
  const seen = [];
  const refusing = observingCompat(async () => ({ status: 426, body: bytes(compatVectors.responses.incompatible.body) }), (advice) => seen.push(advice));
  const answer = await httpsSendMessages(refusing)(auth, { id: 'a', destinationAci: recipient, timestamp: 1, messages: batch(1), state: 'pending', reason: null });
  assert.equal(answer.kind, 'incompatible'); assert.deepEqual(seen, [compatVectors.responses.incompatible.body.compat]);
  const { httpsProbe } = await import('../dist/main/unlink-ports.js');
  assert.equal(await httpsProbe(refusing)(auth), 'network', 'a 426 on the probe is never a revocation');
  assert.equal(seen.length, 2, 'and it reports the incompatibility');
});
test('AC3: msgr-linked-device-context-v1 requirements are what delivery reads, re-carrying the published facts unchanged', async () => {
  const req = depends['msgr-linked-device-context-v1'].requires;
  assert.deepEqual(req.fields, ['state', 'deviceAuth']);
  for (const field of req.fields) assert.ok(linkedDeviceContextFields.includes(field), field);
  assert.deepEqual(req.wire.state, { name: 'state', nullable: false, optional: false, enum: [...linkedDeviceStates] });
  assert.deepEqual(req.wire.deviceAuth, { name: 'deviceAuth', nullable: false, optional: true });
  const session = await read('src/main/delivery.ts');
  for (const used of ['ctx.state', 'ctx.deviceAuth()']) assert.ok(session.includes(used), used);
  assert.doesNotMatch(session, /ctx\.(aci|deviceId|registrationId|profileKey|identityKeyPair)\b/, 'no undeclared context member is read');
});
test('AC3: every referenced vector path resolves', async () => {
  const cited = [...proposalText.matchAll(/test\/fixtures\/delivery\/[\w.-]+\.json/g)].map((m) => m[0]);
  assert.deepEqual([...new Set(cited)].sort(), ['test/fixtures/delivery/server-compat-vectors.json', 'test/fixtures/delivery/server-delivery-vectors.json']);
  for (const path of cited) assert.ok((await stat(new URL(path, root))).isFile(), path);
});
test('AC4: every receipt mutation applies exactly once to the bytes it claims', () => {
  for (const m of consumerMutations) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
  for (const m of consumerMutations) assert.throws(() => mutateEntry(proposalText, m.name, '      missing:\n', ''), /not unique|mutation target/);
});
test('AC4: the retained contract_gate.py receipts checked these exact records and every scenario held', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.ticket, 'MSGR-12.12-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.consumerProposal, { record: proposalFile, sha256: sha256(proposalText) }, 're-run `npm run contract:delivery-receipts`');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: [...consumedNames] });
  assert.ok(receipts.isolatedStore.publishedRecords.every((r) => r.key !== 'MSGR-12.12-DESKTOP'), 'an older published record of this ticket is never a participant');
  for (const r of receipts.isolatedStore.supersededByCandidate) assert.equal(r.file, `contracts/${proposalFile.split('/').pop()}`, 'replaced in place by the candidate');
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  for (const u of upstreams) {
    const ok = byName[`consumed: compatible pair (published ${u.key} vs candidate consumer)`];
    assert.equal(ok.exit, 0); assert.equal(ok.pass, true);
    assert.equal(ok.producer.sha256, receipts.upstreamProducers.find((p) => p.key === u.key).sha256);
    assert.ok(ok.verdict.contracts.some((c) => c.name === u.names[0] && c.type === 'mock'), `${u.key}: a registered checker (mock) ran`);
    for (const name of u.names) {
      assert.deepEqual(ok.consumers[name].find((c) => c.key === 'MSGR-12.12-DESKTOP'),
        { key: 'MSGR-12.12-DESKTOP', coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(proposalText) }, name);
      assert.ok(receipts.resolved[u.key][name].producers.includes(u.key), `${name}: the lane resolved the producer`);
      for (const c of ok.consumers[name]) assert.ok(['registered-store', 'implemented-candidate-proposal', 'expectation-fixture'].includes(c.coverage), c.key);
    }
  }
  for (const m of upstreamMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, 1, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-12.12-DESKTOP'), `${m.scenario}: names this consumer`);
  }
  for (const m of consumerMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, m.expectedExit, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.equal(s.consumers[m.name][0].sha256, sha256(mutateEntry(proposalText, m.name, m.from, m.to)), `${m.scenario}: the changed consumer participated`);
  }
  for (const kind of ['required-field removal', 'wire-name mismatch', 'nullable boundary', 'optional boundary', 'enum boundary', 'unverifiable']) {
    assert.ok(receipts.scenarios.some((s) => s.scenario.includes(kind)), kind);
  }
  const unverifiable = receipts.scenarios.find((s) => s.scenario.includes('unverifiable'));
  assert.equal(unverifiable.exit, 2, 'could not run is exit 2, never a pass');
  const noop = receipts.scenarios.find((s) => s.scenario.startsWith('consumed: store without this consumer'));
  assert.equal(noop.exit, 0); assert.equal(noop.countsAsEvidence, false, 'a zero exit with no consumer is never compatibility evidence');
  assert.doesNotMatch(JSON.stringify(receipts), /\/Users\/|\/home\/|\/private\/|\/var\/folders\//, 'no host path is retained');
});
