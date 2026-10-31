// MSGR-12.7-DESKTOP AC3/AC4: the blackboard proposal contracts/msgr-12-7-desktop.yaml against the PRODUCTION codec
// (dist/main/sync-codec.js), the retained MSGR-7.4-IOS producer vector and the published closed schema (both copied
// verbatim into fixtures/sync/, sha256-pinned in fixtures/sync/provenance.json), plus the retained contract_gate.py
// receipts pinned to the exact proposal, producer record and schema bytes. Schema closure, byte lengths, padding and
// chunk bounds are checked here by the production parser, because the mock checker proves field/wire facts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { bundleWire, canonicalJson, chunkFields, decodeKeyBundle, decodeLinkedState, decodeSyncDocument, encodeRequest, linkedStateEnums,
  linkedStateNullable, linkedStateOptional, linkedStateWire, maxChunkBytes, maxChunks, pad, paddingBlock, requestFields, unpad } from '../dist/main/sync-codec.js';
import { mutateEntry } from '../scripts/contract-receipts.mjs';
import { consumedNames, consumerMutations, exposedNames, proposalFile, receiptsFile, upstreamMutations, upstreams } from '../scripts/sync-contract-receipts.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { chunkDocument, pad160, provenance, signalDevice, vector, vectorSha256 } from './fixtures/sync/phone.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const proposalText = await read(proposalFile);
const record = parseYamlSubset(proposalText);
const req = record.dependsOn[0].requires;
const schemaText = await read('test/fixtures/sync/linked-initial-state-v1.json');
const schema = JSON.parse(schemaText);
const snapshot = Buffer.from(vector.snapshot, 'utf8');
const doc = () => JSON.parse(vector.snapshot);
const decodes = (value) => decodeLinkedState(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8'));

test('AC3: the proposal exposes nothing and depends on exactly msgr-linked-initial-state-v1, as a structured {name, requires: {fields, wire}} map', () => {
  assert.equal(record.key, 'MSGR-12.7-DESKTOP');
  assert.deepEqual(record.exposes, [...exposedNames]); assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), [...consumedNames]); assert.deepEqual(consumedNames, ['msgr-linked-initial-state-v1']);
  const [d] = record.dependsOn;
  assert.deepEqual(Object.keys(d), ['name', 'requires']); assert.deepEqual(Object.keys(d.requires), ['fields', 'wire']);
  assert.ok(d.requires.fields.length > 0, 'not an empty declaration');
  assert.deepEqual(Object.keys(d.requires.wire), d.requires.fields, 'one wire entry per field, in order');
  assert.doesNotMatch(proposalText, /^- MSGR-\d/m, 'no bare ticket-key dependency');
  assert.doesNotMatch(proposalText, /type: artifact/, 'artifact is not a registered checker');
  assert.deepEqual(upstreams.map((u) => [u.key, u.names[0], u.record]), [['MSGR-7.4-IOS', 'msgr-linked-initial-state-v1', 'contracts/msgr-7-4-ios.yaml']]);
});

test('AC3: every field/wire fact is the production decoder\'s exported name, nullability, optionality and exact enum spelling', () => {
  assert.deepEqual(req.fields, Object.keys(linkedStateWire));
  for (const field of req.fields) {
    const w = req.wire[field];
    assert.equal(w.name, linkedStateWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, linkedStateNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, linkedStateOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, linkedStateEnums[field] ? [...linkedStateEnums[field]] : undefined, `${field}: enum`);
  }
  assert.deepEqual([...requestFields], ['kind', 'timestamp', 'v']); assert.deepEqual([...chunkFields], ['data', 'index', 'kind', 'snapshotId', 'timestamp', 'total', 'v']);
});

test('AC3 schema: the retained published schema resolves and its required/optional sets and enums equal the decoder\'s, object by object', async () => {
  assert.equal(sha256(schemaText), provenance.schema.sha256, 'fixtures/sync/linked-initial-state-v1.json is the published schema, unchanged');
  assert.equal(schema.$id, 'msgr-linked-initial-state-v1');
  const prefixes = { '': schema, 'contacts.': schema.$defs.contact, 'groups.': schema.$defs.group, 'groups.permissions.': schema.$defs.permissions,
    'groups.members.': schema.$defs.member, 'conversations.': schema.$defs.conversation, 'settings.': schema.$defs.settings,
    'snapshotRequest.': schema.$defs.snapshotRequest, 'snapshotChunk.': schema.$defs.snapshotChunk };
  const fromSchema = [], optional = [], enums = {};
  for (const [prefix, def] of Object.entries(prefixes)) {
    assert.equal(def.additionalProperties, false, `${prefix || 'document'} is closed`);
    for (const [name, spec] of Object.entries(def.properties)) {
      if (prefix.startsWith('snapshot') && name === 'v') continue;
      const field = `${prefix}${name}`;
      fromSchema.push(field);
      if (!def.required.includes(name)) optional.push(field);
      if (spec.enum) enums[field] = spec.enum;
    }
  }
  assert.deepEqual([...fromSchema].sort(), Object.keys(linkedStateWire).sort(), 'every schema property is a contract field and vice versa');
  assert.deepEqual([...optional].sort(), [...linkedStateOptional].sort(), 'optional = properties minus required');
  assert.deepEqual(Object.fromEntries(Object.entries(enums).sort()), Object.fromEntries(Object.entries(linkedStateEnums).map(([k, v]) => [k, [...v]]).sort()));
  for (const path of ['test/fixtures/sync/ios-vector.json', 'test/fixtures/sync/linked-initial-state-v1.json']) assert.ok((await stat(new URL(path, root))).isFile(), path);
  assert.ok(proposalText.includes('test/fixtures/sync/ios-vector.json'), 'the proposal cites the retained producer bytes');
});

test('AC3 counterpart: the retained MSGR-7.4-IOS producer vector decodes exactly, round-trips canonically, and its chunk and request bytes match', () => {
  assert.equal(vectorSha256, provenance.vector.sha256, 'fixtures/sync/ios-vector.json is the producer file, unchanged');
  assert.deepEqual([provenance.vector.producer, vector.contract], ['MSGR-7.4-IOS', 'msgr-linked-initial-state-v1']);
  assert.equal(snapshot.length, 1735);
  const decoded = decodeLinkedState(snapshot);
  assert.deepEqual(decoded, doc());
  assert.equal(canonicalJson(decoded), vector.snapshot, 'the production canonical writer reproduces the producer bytes');
  const padded = pad160(Buffer.from(vector.chunks[0], 'utf8'));
  assert.deepEqual([padded.length], vector.paddedChunkLengths);
  assert.deepEqual(pad(Buffer.from(vector.chunks[0], 'utf8')), padded, 'production padding = the producer bucket');
  const chunk = decodeSyncDocument(padded);
  assert.deepEqual({ ...chunk, data: chunk.data.toString('utf8') }, { kind: 'chunk', timestamp: vector.timestamp, snapshotId: vector.snapshotId, index: 0, total: 1, data: vector.snapshot });
  assert.deepEqual(encodeRequest(vector.timestamp), pad160(Buffer.from(vector.request, 'utf8')), 'the request this computer sends is the producer\'s request vector');
  assert.equal(encodeRequest(vector.timestamp).length, 160);
  assert.deepEqual(decodeSyncDocument(pad160(Buffer.from(vector.filler))), { kind: 'filler' }, 'the filler reads as nothing');
  // msgr-ios docs/content-schema.md minimal vectors (150 and 58 bytes before padding, 160 after).
  const minimal = '{"data":"eyJ2IjoxfQ==","index":0,"kind":"snapshotChunk","snapshotId":"5b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e","timestamp":1800000900000,"total":1,"v":1}';
  assert.deepEqual([Buffer.byteLength(minimal), pad(Buffer.from(minimal)).length], [150, 160]);
  assert.equal(decodeSyncDocument(pad(Buffer.from(minimal))).data.toString(), '{"v":1}');
  assert.equal(chunkDocument({ data: Buffer.from('{"v":1}'), index: 0, snapshotId: vector.snapshotId, timestamp: vector.timestamp, total: 1 }), minimal, 'the phone fixture writes producer-identical chunk documents');
});

test('AC3 closed schema: an unknown property, a null for an omitted optional, a wrong enum spelling or type, or a repeated merge key refuses the WHOLE document', () => {
  const mutate = (fn) => { const d = doc(); fn(d); return d; };
  const refused = {
    'unknown top-level property': mutate((d) => { d.history = []; }),
    'unknown contact property': mutate((d) => { d.contacts[0].phoneNumber = '+15555550100'; }),
    'unknown group property': mutate((d) => { d.groups[0].avatar = 'x'; }),
    'unknown permissions property': mutate((d) => { d.groups[0].permissions.callMembers = 'admins'; }),
    'unknown member property': mutate((d) => { d.groups[0].members[0].label = 'host'; }),
    'unknown conversation property': mutate((d) => { d.conversations[0].unread = 4; }),
    'unknown settings property': mutate((d) => { d.settings.appLock = true; }),
    'null for an omitted optional (profileKey)': mutate((d) => { d.contacts[1].profileKey = null; }),
    'null for an omitted optional (title)': mutate((d) => { d.conversations[1].title = null; }),
    'enum spelling note-to-self': mutate((d) => { d.conversations[3].kind = 'note-to-self'; }),
    'enum spelling Accepted': mutate((d) => { d.conversations[0].requestState = 'Accepted'; }),
    'enum spelling of a role': mutate((d) => { d.groups[0].members[0].role = 'owner'; }),
    'repeated contacts.aci': mutate((d) => { d.contacts.push({ ...d.contacts[0] }); }),
    'repeated conversations.id': mutate((d) => { d.conversations.push({ ...d.conversations[0] }); }),
    'repeated groups.groupId': mutate((d) => { d.groups.push({ ...d.groups[0] }); }),
    'recipientAci on a group conversation': mutate((d) => { d.conversations[2].recipientAci = d.contacts[0].aci; }),
    'groupId not among groups': mutate((d) => { d.conversations[2].groupId = '55555555-5555-4555-8555-555555555555'; }),
    'v 2': mutate((d) => { d.v = 2; }),
    'profileKey of 31 bytes': mutate((d) => { d.contacts[0].profileKey = Buffer.alloc(31).toString('base64'); }),
    'group key of 33 bytes': mutate((d) => { d.groups[0].key = Buffer.alloc(33).toString('base64'); }),
    'string revision': mutate((d) => { d.groups[0].revision = '3'; }),
    'negative timer': mutate((d) => { d.settings.defaultTimerSeconds = -1; }),
    'missing settings': mutate((d) => { delete d.settings; }),
    'missing numberHashes': mutate((d) => { delete d.contacts[2].numberHashes; }),
  };
  for (const [name, value] of Object.entries(refused)) assert.equal(decodes(value), null, name);
  assert.equal(decodeLinkedState(Buffer.from([0xff, 0xfe])), null, 'not UTF-8');
  assert.equal(decodes('{"v":1'), null, 'not JSON');
  assert.deepEqual(decodes({ v: 1, contacts: [], groups: [], conversations: [], settings: doc().settings }).contacts, [], 'an empty account is a valid document');
});

test('AC3 transport bounds: chunk data 1..32768 bytes, total 1..1024, index < total, lowercase snapshotId, v 1; padding buckets of 160', () => {
  const chunk = (o) => pad(Buffer.from(JSON.stringify({ v: 1, kind: 'snapshotChunk', timestamp: 1, snapshotId: vector.snapshotId, index: 0, total: 1, data: 'eyJ2IjoxfQ==', ...o })));
  assert.equal(decodeSyncDocument(chunk({ data: Buffer.alloc(maxChunkBytes, 0x61).toString('base64') })).data.length, maxChunkBytes);
  assert.equal(decodeSyncDocument(chunk({ data: Buffer.alloc(maxChunkBytes + 1, 0x61).toString('base64') })), null, '32769 bytes');
  assert.equal(decodeSyncDocument(chunk({ data: '' })), null, 'empty data');
  assert.equal(decodeSyncDocument(chunk({ total: maxChunks, index: maxChunks - 1 })).total, 1024);
  for (const [name, o] of Object.entries({ 'total 0': { total: 0 }, 'total 1025': { total: 1025, index: 0 }, 'index = total': { index: 1 },
    'negative index': { index: -1 }, 'uppercase snapshotId': { snapshotId: vector.snapshotId.toUpperCase() }, 'v 2': { v: 2 },
    'string timestamp': { timestamp: '1' }, 'unpadded base64': { data: 'eyJ2IjoxfQ' } })) assert.equal(decodeSyncDocument(chunk(o)), null, name);
  assert.equal(decodeSyncDocument(pad(Buffer.from('{"v":1,"kind":"sentSync","timestamp":1}'))).kind, 'other', 'another kind is recorded, never applied');
  assert.equal(decodeSyncDocument(pad(Buffer.from('not json'))), null);
  assert.deepEqual([pad(Buffer.alloc(159, 0x61)).length, pad(Buffer.alloc(160, 0x61)).length, paddingBlock], [160, 320, 160]);
  assert.deepEqual(unpad(Buffer.concat([Buffer.from('{}'), Buffer.alloc(10)])), Buffer.from('{}'));
});

test('AC3 counterpart: GET /v1/keys bundles decode in msgr-server\'s exact wire shape (Kyber raw); anything else is refused', () => {
  const phone = signalDevice({ aci: '6f1a2b3c-4d5e-4f60-8172-8394a5b6c7d8', deviceId: 1 });
  const body = phone.bundleBody();
  const bytes = (v) => new Uint8Array(Buffer.from(JSON.stringify(v)));
  const b = decodeKeyBundle(bytes(body), 1);
  assert.deepEqual([b.deviceId, b.registrationId, b.signedPreKey.keyId, b.preKey.keyId, b.pqPreKey.keyId, b.pqPreKey.publicKey.length, b.identityKey.length],
    [1, phone.registrationId, 7, 11, 9, bundleWire.kyberRawBytes, bundleWire.curveBytes]);
  const d = body.devices[0];
  const { preKey: _omit, ...withoutPreKey } = d;
  assert.equal(decodeKeyBundle(bytes({ ...body, devices: [withoutPreKey] }), 1).preKey, null, 'preKey is optional (pool empty)');
  const refused = {
    'another device': [body, 2], 'two devices': [{ ...body, devices: [d, { ...d, deviceId: 2 }] }, 1],
    'serialized Kyber key (with its type byte)': [{ ...body, devices: [{ ...d, pqPreKey: { ...d.pqPreKey, publicKey: Buffer.concat([Buffer.of(8), Buffer.from(d.pqPreKey.publicKey, 'base64')]).toString('base64') } }] }, 1],
    'missing pqPreKey': [{ ...body, devices: [{ ...d, pqPreKey: undefined }] }, 1], 'extra field': [{ ...body, extra: 1 }, 1],
    'short identity key': [{ ...body, identityKey: Buffer.alloc(32).toString('base64') }, 1],
  };
  for (const [name, [v, id]] of Object.entries(refused)) assert.equal(decodeKeyBundle(bytes(v), id), null, name);
});

test('AC4: every consumer mutation applies exactly once to the proposal bytes it claims', () => {
  for (const m of consumerMutations) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
  for (const m of consumerMutations) assert.throws(() => mutateEntry(proposalText, m.name, '      missing:\n', ''), /not unique|mutation target/);
});

test('AC4: the retained contract_gate.py receipts checked these exact records and schema, and every scenario held', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.ticket, 'MSGR-12.7-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.consumerProposal, { record: proposalFile, sha256: sha256(proposalText), publishedFormSha256: sha256(proposalText) },
    're-run `npm run contract:sync-receipts`; publishedFormSha256 is the record contract_gate.py --publish stored, read back');
  assert.doesNotMatch(proposalText, /^\s*#/m, 'no comment: --publish drops comments, so a commented proposal can never read back byte-identical');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: [...consumedNames] });
  assert.deepEqual(receipts.upstreamProducers[0].schemas, [{ file: 'contracts/schemas/linked-initial-state-v1.json', sha256: provenance.schema.sha256 }],
    'the schema the gate saw is the one the closed-schema tests read');
  assert.equal(receipts.upstreamProducers[0].sha256, provenance.producerRecord.sha256, 'the producer record the gate saw');
  assert.ok(receipts.isolatedStore.publishedRecords.every((r) => r.key !== 'MSGR-12.7-DESKTOP'), 'an older published record of this ticket is never a participant');
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  const ok = byName['consumed: compatible pair (published MSGR-7.4-IOS vs candidate consumer)'];
  assert.equal(ok.exit, 0); assert.equal(ok.pass, true);
  assert.equal(ok.producer.coverage, 'registered-store');
  assert.ok(ok.verdict.contracts.some((c) => c.name === 'msgr-linked-initial-state-v1' && c.type === 'mock'), 'a registered checker (mock) ran');
  assert.deepEqual(ok.consumers['msgr-linked-initial-state-v1'].find((c) => c.key === 'MSGR-12.7-DESKTOP'),
    { key: 'MSGR-12.7-DESKTOP', coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(proposalText) });
  assert.ok(receipts.resolved['MSGR-7.4-IOS']['msgr-linked-initial-state-v1'].producers.includes('MSGR-7.4-IOS'), 'the lane resolved the producer');
  for (const c of ok.consumers['msgr-linked-initial-state-v1']) assert.ok(['registered-store', 'implemented-candidate-proposal', 'expectation-fixture'].includes(c.coverage), c.key);
  for (const m of upstreamMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, 1, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-12.7-DESKTOP'), `${m.scenario}: names this consumer`);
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
  assert.ok(publish, 're-run `npm run contract:sync-receipts`: no publish receipt');
  assert.match(publish.command, /contract_gate\.py <isolated>\/<instance> MSGR-12\.7-DESKTOP --worktree <worktree> --publish$/);
  assert.match(publish.target, /^isolated-store-copy/, 'never the live store');
  assert.equal(publish.exit, 0);
  assert.equal(publish.verdict.key, 'MSGR-12.7-DESKTOP');
  assert.equal(publish.verdict.published, true, 'the gate verified its own store copy before reporting published');
  assert.equal(publish.verdict.error, false);
  assert.deepEqual(publish.storedRecord, { file: 'contracts/msgr-12-7-desktop.yaml', sha256: sha256(proposalText), byteIdenticalToProposal: true },
    'the stored record read back is this proposal byte for byte');
  assert.deepEqual(publish.referencedFiles, [{ file: 'contracts/schemas/linked-initial-state-v1.json', sha256: provenance.schema.sha256, resolves: true, matchesProducerSchema: true }],
    'the schema the proposal references resolves in the published store, unchanged');
  assert.ok(proposalText.includes('contracts/schemas/linked-initial-state-v1.json'), 'the proposal references that schema');
  assert.equal(publish.published, true);
});
