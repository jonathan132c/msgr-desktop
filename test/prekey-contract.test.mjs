// MSGR-12.5-DESKTOP AC3/AC5/AC6: wire compatibility with the existing msgr-server PUT /v1/keys (msgr-prekey-upload-v1,
// MSGR-1.5/1.10-SERVER) and the blackboard proposal contracts/msgr-12-5-desktop.yaml. The counterpart side is the
// server's own retained native vectors plus a rule-for-rule transcription of its parser (fixtures/prekeys/); the
// desktop side is the PRODUCTION encoder (maintainPrekeys -> uploadBody) driven with the real native generator. The
// retained contract_gate.py receipts are pinned to the exact proposal and upstream record bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PublicKey } from '@signalapp/libsignal-client';
import { linkedDeviceContextFields, linkedDeviceStates } from '../dist/main/identity-adapter.js';
import { keyUploadFields, maintainPrekeys, prekeyWire } from '../dist/main/prekeys.js';
import { mutateEntry } from '../scripts/contract-receipts.mjs';
import { consumedNames, consumerMutations, exposedNames, proposalFile, receiptsFile, upstreamMutations, upstreams }
  from '../scripts/prekey-contract-receipts.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { controlledServer, spiedNativeGenerator } from './fixtures/fake-prekey-deps.mjs';
import { KEY_UPLOAD_FIELDS, KYBER_PUBLIC_KEY_BYTES, counterpart, serverParse } from './fixtures/prekeys/server-parse.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const proposalText = await read(proposalFile);
const record = parseYamlSubset(proposalText);
const depends = Object.fromEntries(record.dependsOn.map((d) => [d.name, d]));
const vectors = JSON.parse(await read(counterpart.vectors));
const memoryStore = () => { const m = new Map(); return { get: (ns, id) => structuredClone(m.get(`${ns}/${id}`)), put: async (ns, id, v) => { m.set(`${ns}/${id}`, structuredClone(v)); } }; };
async function productionBody() {
  const gen = spiedNativeGenerator(), server = controlledServer();
  assert.equal((await maintainPrekeys({ store: memoryStore(), now: Date.UTC(2026, 9, 26), generator: gen.generator, publisher: server.publisher })).ok, true);
  return { text: JSON.stringify(server.spy.uploads[0]), body: server.spy.uploads[0], gen };
}

test('AC3 counterpart: the server\'s own native vectors (libsignal 0.105.0) pass the transcribed server parser', () => {
  assert.equal(vectors.provenance.library, '@signalapp/libsignal-client'); assert.equal(vectors.provenance.version, '0.105.0');
  assert.equal(vectors.provenance.material, 'public-only');
  assert.deepEqual(Object.keys(vectors.body), [...KEY_UPLOAD_FIELDS]);
  assert.equal(serverParse(JSON.stringify(vectors.body)).status, 204, 'the transcription accepts what the real server accepts');
  assert.deepEqual([vectors.formats.kyber1024.wireForm, vectors.formats.kyber1024.wireBytes, vectors.formats.curve25519.wireBytes], ['raw', 1568, 33]);
});
test('AC3 counterpart: the desktop pins the same libsignal the server measured its vectors with', async () => {
  const lock = JSON.parse(await read('package-lock.json'));
  assert.equal(lock.packages['node_modules/@signalapp/libsignal-client'].version, vectors.provenance.version);
});
test('AC3: the production body has the exact server field set, order and formats, and the server parser accepts it', async () => {
  const { text, body, gen } = await productionBody();
  assert.deepEqual([...keyUploadFields], [...KEY_UPLOAD_FIELDS]); assert.deepEqual(Object.keys(body), [...KEY_UPLOAD_FIELDS]);
  for (const field of KEY_UPLOAD_FIELDS) assert.notEqual(body[field], null, `${field} is never null`);
  assert.equal(serverParse(text).status, 204);
  assert.deepEqual(Object.keys(body.signedPreKey), Object.keys(vectors.body.signedPreKey));
  assert.deepEqual(Object.keys(body.pqOneTimePreKeys[0]), Object.keys(vectors.body.pqOneTimePreKeys[0]));
  assert.deepEqual(Object.keys(body.oneTimePreKeys[0]), Object.keys(vectors.body.oneTimePreKeys[0]));
  const len = (b64) => Buffer.from(b64, 'base64').length;
  assert.equal(len(body.pqLastResortPreKey.publicKey), len(vectors.body.pqLastResortPreKey.publicKey), 'no padding or truncation vs the server vector');
  assert.equal(len(body.pqLastResortPreKey.publicKey), prekeyWire.kemWireBytes); assert.equal(KYBER_PUBLIC_KEY_BYTES, prekeyWire.kemWireBytes);
  assert.ok(Buffer.from(body.identityKey, 'base64').equals(gen.identityKey));
});
test('AC3: native serialization and server parsing agree on the signed bytes (real XEdDSA over 0x08 || raw for Kyber)', async () => {
  const { body } = await productionBody();
  const verify = (identity, key, kem) => PublicKey.deserialize(new Uint8Array(Buffer.from(identity, 'base64'))).verify(
    new Uint8Array(kem ? Buffer.concat([Buffer.of(0x08), Buffer.from(key.publicKey, 'base64')]) : Buffer.from(key.publicKey, 'base64')),
    new Uint8Array(Buffer.from(key.signature, 'base64')));
  for (const [identity, b, label] of [[body.identityKey, body, 'desktop'], [vectors.body.identityKey, vectors.body, 'server vector']]) {
    assert.ok(verify(identity, b.signedPreKey, false), `${label}: signedPreKey`);
    assert.ok(verify(identity, b.pqLastResortPreKey, true), `${label}: pqLastResortPreKey`);
    for (const k of b.pqOneTimePreKeys) assert.ok(verify(identity, k, true), `${label}: pqOneTimePreKeys`);
  }
  const forged = { ...body.signedPreKey, signature: vectors.body.signedPreKey.signature };
  assert.equal(verify(body.identityKey, forged, false), false, 'canary: a foreign signature does not verify');
});
test('AC3: the counterpart parser refuses the serialized Kyber form, a missing or null field, and fabricated lengths', async () => {
  const { body } = await productionBody();
  const withKem = (pk) => JSON.stringify({ ...body, pqLastResortPreKey: { ...body.pqLastResortPreKey, publicKey: pk } });
  const raw = Buffer.from(body.pqLastResortPreKey.publicKey, 'base64');
  assert.match(serverParse(withKem(Buffer.concat([Buffer.of(0x08), raw]).toString('base64'))).message, /without libsignal's 0x08 type byte/);
  assert.equal(serverParse(withKem(Buffer.concat([raw, Buffer.of(0)]).toString('base64'))).status, 400, 'padding is refused');
  assert.equal(serverParse(withKem(raw.subarray(1).toString('base64'))).status, 400, 'truncation is refused');
  for (const field of KEY_UPLOAD_FIELDS) {
    const { [field]: _gone, ...without } = body;
    assert.equal(serverParse(JSON.stringify(without)).status, 400, `${field} absent`);
    assert.equal(serverParse(JSON.stringify({ ...body, [field]: null })).status, 400, `${field} null`);
  }
  assert.equal(serverParse(JSON.stringify({ ...body, preKeys: [] })).status, 400, 'an extra (old proposal) field is refused');
});
test('AC5: the proposal exposes nothing and depends on exactly the two assigned names, structured, with a registered checker', () => {
  assert.equal(record.key, 'MSGR-12.5-DESKTOP');
  assert.deepEqual(record.exposes, [...exposedNames]);
  assert.deepEqual(record.dependsOn.map((d) => d.name), [...consumedNames]);
  for (const d of record.dependsOn) {
    assert.deepEqual(Object.keys(d), ['name', 'requires']); assert.deepEqual(Object.keys(d.requires), ['fields', 'wire']);
    assert.deepEqual(Object.keys(d.requires.wire), d.requires.fields, `${d.name}: one wire entry per field, in order`);
    for (const [field, facts] of Object.entries(d.requires.wire)) assert.equal(facts.name, field);
  }
  assert.doesNotMatch(proposalText, /^- MSGR-\d/m, 'no bare ticket-key dependency');
  assert.doesNotMatch(proposalText, /type: artifact/);
  assert.deepEqual(upstreams.map((u) => [u.key, u.names[0]]), [['MSGR-1.10-SERVER', 'msgr-prekey-upload-v1'], ['MSGR-12.6-DESKTOP', 'msgr-linked-device-context-v1']]);
});
test('AC5: msgr-prekey-upload-v1 requirements are the production encoder\'s: five required, non-null fields in wire order', async () => {
  const req = depends['msgr-prekey-upload-v1'].requires;
  assert.deepEqual(req.fields, [...keyUploadFields]);
  for (const field of req.fields) assert.deepEqual(req.wire[field], { name: field, nullable: false, optional: false }, field);
  const { body } = await productionBody();
  assert.deepEqual(Object.keys(body), req.fields);
});
test('AC5: msgr-linked-device-context-v1 requirements are what prekey-ports reads, with the adapter\'s exact states', async () => {
  const req = depends['msgr-linked-device-context-v1'].requires;
  assert.deepEqual(req.fields, ['state', 'identityKeyPair', 'deviceAuth']);
  for (const field of req.fields) assert.ok(linkedDeviceContextFields.includes(field), field);
  assert.deepEqual(req.wire.state.enum, [...linkedDeviceStates]);
  assert.deepEqual([req.wire.identityKeyPair.optional, req.wire.deviceAuth.optional, req.wire.state.optional], [true, true, false]);
  const ports = await read('src/main/prekey-ports.ts');
  for (const used of ['context.state', 'context.identityKeyPair()', 'context.deviceAuth()']) assert.ok(ports.includes(used), used);
  assert.doesNotMatch(ports, /context\.(aci|deviceId|registrationId|profileKey)\b/, 'no undeclared context member is read');
});
test('AC6: every receipt mutation applies exactly once to the bytes it claims', () => {
  for (const m of consumerMutations) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
});
test('AC6: the retained contract_gate.py receipts checked these exact records and every scenario held', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.ticket, 'MSGR-12.5-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.consumerProposal, { record: proposalFile, sha256: sha256(proposalText) }, 're-run `npm run contract:prekey-receipts`');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: [...consumedNames] });
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  for (const u of upstreams) {
    const ok = byName[`consumed: compatible pair (published ${u.key} vs candidate consumer)`];
    assert.equal(ok.exit, 0); assert.equal(ok.pass, true);
    assert.equal(ok.producer.sha256, receipts.upstreamProducers.find((p) => p.key === u.key).sha256);
    for (const name of u.names) {
      assert.deepEqual(ok.consumers[name].find((c) => c.key === 'MSGR-12.5-DESKTOP'),
        { key: 'MSGR-12.5-DESKTOP', coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(proposalText) }, name);
      assert.ok(receipts.resolved[u.key][name].producers.includes(u.key), `${name}: the lane resolved the producer`);
    }
  }
  for (const m of upstreamMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, 1, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-12.5-DESKTOP'), `${m.scenario}: names this consumer`);
  }
  for (const m of consumerMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, m.expectedExit, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.equal(s.consumers[m.name][0].sha256, sha256(mutateEntry(proposalText, m.name, m.from, m.to)), `${m.scenario}: the changed consumer participated`);
  }
  for (const kind of ['required-field removal', 'wire-name mismatch', 'nullable boundary', 'optional boundary', 'enum boundary', 'unverifiable']) {
    assert.ok(receipts.scenarios.some((s) => s.scenario.includes(kind)), kind);
  }
  const noop = receipts.scenarios.find((s) => s.scenario.startsWith('consumed: store without this consumer'));
  assert.equal(noop.exit, 0); assert.equal(noop.countsAsEvidence, false, 'a zero exit with no consumer is never compatibility evidence');
  assert.doesNotMatch(JSON.stringify(receipts), /\/Users\/|\/home\/|\/private\/|\/var\/folders\//, 'no host path is retained');
});
