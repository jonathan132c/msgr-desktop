// MSGR-12.11-DESKTOP AC3/AC4: the blackboard proposal contracts/msgr-12-11-desktop.yaml against the PRODUCTION codec
// (dist/main/account-sync-codec.js), the retained MSGR-7.5-IOS producer vectors and the published closed schema (both copied
// verbatim into fixtures/account-sync/, sha256-pinned in fixtures/account-sync/provenance.json), plus the retained
// contract_gate.py receipts pinned to the exact proposal, producer record and schema bytes. Closure, enums, padding and the
// canonical bytes are checked here by the production parser/serializer, because the mock checker proves field/wire facts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { accountEventKinds, accountStateEnums, accountStateNullable, accountStateOptional, accountStateWire, decodeAccountDocument,
  encodeAccountDocument, refusalOf, sentContentKinds } from '../dist/main/account-sync-codec.js';
import { pad, paddingBlock } from '../dist/main/sync-codec.js';
import { mutateEntry } from '../scripts/contract-receipts.mjs';
import { consumedNames, consumerMutations, exposedNames, proposalFile, receiptsFile, upstreamMutations, upstreams } from '../scripts/account-sync-contract-receipts.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { canonical, conformsToSchema, events, folder, provenance, schema, schemaText, sha256, vectors, vectorsText } from './fixtures/account-sync/phone.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const proposalText = await read(proposalFile);
const record = parseYamlSubset(proposalText);
const req = record.dependsOn[0].requires;
// MSGR-11.75-DESKTOP: the published MSGR-7.5-IOS record is retained VERBATIM in this repo (sha256-pinned in provenance.json, as
// the vectors and schema are), so the re-carry and upstream-mutation checks run in every checkout, CI included, and a missing
// or drifted copy fails instead of silently skipping (the earlier read left the repo for ../../../boards).
const producerText = await read('test/fixtures/account-sync/msgr-7-5-ios.yaml');
// The live published record, where a checkout sits beside the MSGR board store (the delivery-lane worktree); absent elsewhere.
const liveProducerUrl = new URL('../../../boards/MSGR/contracts/msgr-7-5-ios.yaml', root);
const liveProducerText = await readFile(liveProducerUrl, 'utf8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
const decodes = (value) => decodeAccountDocument(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8'));

test('AC3: the proposal exposes nothing and depends on exactly msgr-linked-account-state-v1, as a structured {name, requires: {fields, wire}} map', () => {
  assert.equal(record.key, 'MSGR-12.11-DESKTOP');
  assert.deepEqual(record.exposes, [...exposedNames]); assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), [...consumedNames]); assert.deepEqual(consumedNames, ['msgr-linked-account-state-v1']);
  const [d] = record.dependsOn;
  assert.deepEqual(Object.keys(d), ['name', 'requires']); assert.deepEqual(Object.keys(d.requires), ['fields', 'wire']);
  assert.ok(d.requires.fields.length > 0, 'not an empty declaration');
  assert.deepEqual(Object.keys(d.requires.wire), d.requires.fields, 'one wire entry per field, in order');
  assert.doesNotMatch(proposalText, /^- MSGR-\d/m, 'no bare ticket-key dependency');
  assert.doesNotMatch(proposalText, /type: artifact/, 'artifact is not a registered checker');
  assert.deepEqual(upstreams.map((u) => [u.key, u.names[0], u.record]), [['MSGR-7.5-IOS', 'msgr-linked-account-state-v1', 'contracts/msgr-7-5-ios.yaml']]);
});

test('AC3: every field/wire fact is the production decoder\'s exported name, nullability, optionality and exact enum spelling', () => {
  assert.deepEqual(req.fields, Object.keys(accountStateWire));
  for (const field of req.fields) {
    const w = req.wire[field];
    assert.equal(w.name, accountStateWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, accountStateNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, accountStateOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, accountStateEnums[field] ? [...accountStateEnums[field]] : undefined, `${field}: enum`);
  }
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.deepEqual([...sentContentKinds], ['text', 'reaction', 'edit', 'pin', 'timerUpdate']);
});

test('AC3: the proposal re-carries every published producer fact unchanged (the published MSGR-7.5-IOS record)', () => {
  assert.equal(sha256(producerText), provenance.producerRecord.sha256, 'fixtures/account-sync/msgr-7-5-ios.yaml is the producer record the proposal was transcribed from, unchanged');
  const published = parseYamlSubset(producerText).exposes.find((e) => e.name === 'msgr-linked-account-state-v1');
  assert.deepEqual(req.fields, published.spec.fields);
  assert.deepEqual(req.wire, published.spec.wire);
});

test('MSGR-11.75: the vendored MSGR-7.5-IOS record is byte-identical to the live published record wherever the board store is present',
  { skip: liveProducerText === null ? 'no MSGR board store beside this checkout; the vendored, sha256-pinned copy above is the baseline' : false }, () => {
    assert.equal(producerText, liveProducerText, 'MSGR-7.5-IOS republished its contract: re-vendor fixtures/account-sync/msgr-7-5-ios.yaml and re-pin provenance.json');
  });

test('AC3 schema: the retained published schema resolves and its required sets, enums and closure equal the decoder\'s, object by object', async () => {
  assert.equal(sha256(schemaText), provenance.schema.sha256, 'fixtures/account-sync/linked-account-state-v1.json is the published schema, unchanged');
  assert.equal(schema.$id, 'msgr-linked-account-state-v1');
  const contractDefs = { text: ['body', 'timestamp'], reaction: ['timestamp', 'targetTimestamp', 'targetAuthorAci', 'emoji', 'remove'], edit: ['timestamp', 'targetTimestamp', 'body'],
    pin: ['timestamp', 'targetTimestamp', 'targetAuthorAci', 'unpin'], timerUpdate: ['timestamp', 'expireTimerSeconds'] };
  for (const [def, fields] of Object.entries(contractDefs)) {
    for (const f of fields) assert.ok(schema.$defs[def].required.includes(f), `${def}.${f} is required by the schema`);
  }
  for (const kind of ['readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']) {
    const def = schema.$defs[kind];
    assert.equal(def.additionalProperties, false, `${kind} is closed`);
    assert.deepEqual([...def.required].sort(), Object.keys(def.properties).sort(), `${kind}: every field required`);
    const published = Object.keys(accountStateWire).filter((k) => k.startsWith(`${kind}.`) && k.split('.').length === 2).map((k) => k.split('.')[1]);
    assert.deepEqual([...published].sort(), Object.keys(def.properties).filter((p) => p !== 'v').sort(), `${kind}: contract fields = schema properties`);
    assert.deepEqual(def.properties.kind.enum, [...accountStateEnums[`${kind}.kind`]]);
  }
  assert.deepEqual(schema.$defs.readSync.properties.type.enum, [...accountStateEnums['readSync.type']]);
  assert.deepEqual(schema.$defs.folder.required, ['id', 'name', 'memberAcis', 'memberGroupIds']);
  assert.deepEqual(['sentSyncText', 'sentSyncReaction', 'sentSyncEdit', 'sentSyncPin', 'sentSyncTimerUpdate'].map((d) => schema.$defs[d].properties.content.$ref.split('/').pop()),
    [...accountStateEnums['sentSync.content.kind']], 'sentSync.content.kind = the nested defs');
  for (const path of ['test/fixtures/account-sync/ios-vectors.json', 'test/fixtures/account-sync/linked-account-state-v1.json']) assert.ok((await stat(new URL(path, root))).isFile(), path);
  assert.ok(proposalText.includes('test/fixtures/account-sync/ios-vectors.json'), 'the proposal cites the retained producer bytes');
});

test('AC3 counterpart: every retained MSGR-7.5-IOS producer vector decodes, round-trips byte-for-byte through the production encoder and conforms to the schema', () => {
  assert.equal(sha256(vectorsText), provenance.vector.sha256, 'fixtures/account-sync/ios-vectors.json is the producer file, unchanged');
  assert.deepEqual([vectors.contract, vectors.producer, vectors.consumer], ['msgr-linked-account-state-v1', 'MSGR-7.5-IOS', 'MSGR-12.11-DESKTOP']);
  assert.equal(vectors.vectors.length, 11);
  for (const { name, json } of [...vectors.vectors, { name: 'conflict a', json: vectors.conflict.a }, { name: 'conflict b', json: vectors.conflict.b }]) {
    const event = decodes(json);
    assert.ok(event, `${name} decodes`);
    assert.deepEqual(event, JSON.parse(json), `${name}: nothing dropped or added`);
    const padded = encodeAccountDocument(event);
    assert.equal(padded.length % paddingBlock, 0);
    assert.deepEqual(padded, pad(Buffer.from(json, 'utf8')), `${name}: the production encoder writes the producer's exact bytes`);
    assert.deepEqual(decodeAccountDocument(padded), event, `${name}: padded bytes decode`);
    assert.ok(conformsToSchema(JSON.parse(json)), `${name}: schema-valid`);
    assert.equal(canonical(JSON.parse(json)), json, `${name}: the independent fixture writer agrees`);
  }
});

test('AC3 closed inventory: an unknown kind, unknown/null/mistyped field, wrong enum spelling, v != 1 or a bad folder list refuses the WHOLE document', () => {
  const v = (name) => JSON.parse(vectors.vectors.find((x) => x.name === name).json);
  const mutate = (name, fn) => { const d = v(name); fn(d); return d; };
  const refused = {
    'appearance kind': { v: 1, kind: 'appearanceSync', timestamp: 1, theme: 'dark' },
    'local conversation delete kind': { v: 1, kind: 'deleteConversation', timestamp: 1, conversationId: 'conv-alice' },
    'unknown top-level property': mutate('blockSync', (d) => { d.reason = 'spam'; }),
    'unknown nested property': mutate('sentSync reaction', (d) => { d.content.color = 'red'; }),
    'null field': mutate('privacySync', (d) => { d.linkPreviews = null; }),
    'missing field': mutate('deleteSync', (d) => { delete d.targetTimestamp; }),
    'enum spelling DELIVERY': mutate('readSync delivery', (d) => { d.type = 'DELIVERY'; }),
    'content kind timer-update': mutate('sentSync timer stop', (d) => { d.content.kind = 'timer-update'; }),
    'sentSync of an unknown content': mutate('sentSync text (MSGR-7.3-IOS, unchanged)', (d) => { d.content.kind = 'appearance'; }),
    'uppercase aci': mutate('blockSync', (d) => { d.peerAci = d.peerAci.toUpperCase(); }),
    'string timestamp': mutate('deleteSync', (d) => { d.timestamp = '1'; }),
    'negative timer': mutate('privacySync', (d) => { d.defaultTimerSeconds = -1; }),
    'v 2': mutate('blockSync', (d) => { d.v = 2; }),
    'nested v 2': mutate('sentSync edit', (d) => { d.content.v = 2; }),
    'repeated folder id': mutate('folderSync', (d) => { d.folders.push({ ...d.folders[0], name: 'Other' }); }),
    'case-insensitive repeated folder name': mutate('folderSync', (d) => { d.folders.push({ ...d.folders[0], id: 'aaaaaaaa-0000-4000-8000-000000000009', name: 'WORK' }); }),
    'blank folder name': mutate('folderSync', (d) => { d.folders[0].name = ' '; }),
    'untrimmed folder name': mutate('folderSync', (d) => { d.folders[0].name = 'Work '; }),
    'non-uuid folder id': mutate('folderSync', (d) => { d.folders[0].id = 'work'; }),
    'quote with an extra field': events.text('6f1c2b9e-8d3a-4c57-9e21-0a4b5c6d7e8f', 1, 'x', { quote: { timestamp: 1, authorAci: '6f1c2b9e-8d3a-4c57-9e21-0a4b5c6d7e8f', text: 'q', extra: 1 } }),
    'profileKey of 31 bytes': events.text('6f1c2b9e-8d3a-4c57-9e21-0a4b5c6d7e8f', 1, 'x', { profileKey: Buffer.alloc(31).toString('base64') }),
  };
  for (const [name, value] of Object.entries(refused)) assert.equal(decodes(value), null, name);
  assert.equal(decodeAccountDocument(Buffer.from([0xff, 0xfe])), null, 'not UTF-8');
  assert.equal(decodes('{"v":1'), null, 'not JSON');
  assert.equal(refusalOf(Buffer.from(JSON.stringify(refused['appearance kind']))), 'unsupported');
  assert.equal(refusalOf(Buffer.from(JSON.stringify(refused['null field']))), 'malformed');
  // The text document's own optional fields (MSGR-7.3-IOS/5.13-IOS) are accepted per the schema, not required by the contract.
  const full = events.text('6f1c2b9e-8d3a-4c57-9e21-0a4b5c6d7e8f', 5, 'hello', { expireTimerSeconds: 60, profileKey: Buffer.alloc(32, 1).toString('base64'),
    quote: { timestamp: 1, authorAci: '6f1c2b9e-8d3a-4c57-9e21-0a4b5c6d7e8f', text: 'q' }, linkPreview: { url: 'https://example.com', title: 't' } });
  assert.deepEqual(decodes(full), full);
  assert.ok(conformsToSchema(full));
  assert.deepEqual(decodes(events.folderSync(1, [folder('aaaaaaaa-0000-4000-8000-000000000001', 'A'), folder('aaaaaaaa-0000-4000-8000-000000000002', 'B')])).folders.length, 2);
});

test('AC4: every mutation applies exactly once to the record bytes it claims', () => {
  for (const m of consumerMutations) assert.notEqual(mutateEntry(proposalText, m.name, m.from, m.to), proposalText, m.scenario);
  for (const m of upstreamMutations) assert.notEqual(mutateEntry(producerText, m.name, m.from, m.to), producerText, m.scenario);
});

test('AC4: the retained contract_gate.py receipts checked these exact records and schema, and every scenario held', async () => {
  const receipts = JSON.parse(await read(receiptsFile));
  assert.equal(receipts.ticket, 'MSGR-12.11-DESKTOP'); assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.consumerProposal, { record: proposalFile, sha256: sha256(proposalText), publishedFormSha256: sha256(proposalText) },
    're-run `npm run contract:account-sync-receipts`; publishedFormSha256 is the record contract_gate.py --publish stored, read back');
  assert.doesNotMatch(proposalText, /^\s*#/m, 'no comment: --publish drops comments, so a commented proposal can never read back byte-identical');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: [...consumedNames] });
  assert.deepEqual(receipts.upstreamProducers[0].schemas, [{ file: 'contracts/schemas/linked-account-state-v1.json', sha256: provenance.schema.sha256 }],
    'the schema the gate saw is the one the closed-schema tests read');
  assert.equal(receipts.upstreamProducers[0].sha256, provenance.producerRecord.sha256, 'the producer record the gate saw');
  assert.ok(receipts.isolatedStore.publishedRecords.every((r) => r.key !== 'MSGR-12.11-DESKTOP'), 'an older published record of this ticket is never a participant');
  const byName = Object.fromEntries(receipts.scenarios.map((s) => [s.scenario, s]));
  const ok = byName['consumed: compatible pair (published MSGR-7.5-IOS vs candidate consumer)'];
  assert.equal(ok.exit, 0); assert.equal(ok.pass, true);
  assert.equal(ok.producer.coverage, 'registered-store');
  assert.ok(ok.verdict.contracts.some((c) => c.name === 'msgr-linked-account-state-v1' && c.type === 'mock'), 'a registered checker (mock) ran');
  assert.deepEqual(ok.consumers['msgr-linked-account-state-v1'].find((c) => c.key === 'MSGR-12.11-DESKTOP'),
    { key: 'MSGR-12.11-DESKTOP', coverage: 'implemented-candidate-proposal', record: proposalFile, sha256: sha256(proposalText) });
  assert.ok(receipts.resolved['MSGR-7.5-IOS']['msgr-linked-account-state-v1'].producers.includes('MSGR-7.5-IOS'), 'the lane resolved the producer');
  for (const c of ok.consumers['msgr-linked-account-state-v1']) assert.ok(['registered-store', 'implemented-candidate-proposal', 'expectation-fixture'].includes(c.coverage), c.key);
  for (const m of upstreamMutations) {
    const s = byName[m.scenario];
    assert.equal(s.exit, 1, m.scenario); assert.equal(s.pass, true, m.scenario);
    assert.ok(s.verdict.breaking_consumers.includes('MSGR-12.11-DESKTOP'), `${m.scenario}: names this consumer`);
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
  assert.match(publish.command, /contract_gate\.py <isolated>\/<instance> MSGR-12\.11-DESKTOP --worktree <worktree> --publish$/);
  assert.match(publish.target, /^isolated-store-copy/, 'never the live store');
  assert.equal(publish.exit, 0);
  assert.equal(publish.verdict.key, 'MSGR-12.11-DESKTOP');
  assert.equal(publish.verdict.published, true); assert.equal(publish.verdict.error, false);
  assert.deepEqual(publish.storedRecord, { file: 'contracts/msgr-12-11-desktop.yaml', sha256: sha256(proposalText), byteIdenticalToProposal: true });
  assert.deepEqual(publish.referencedFiles, [{ file: 'contracts/schemas/linked-account-state-v1.json', sha256: provenance.schema.sha256, resolves: true, matchesProducerSchema: true }]);
  assert.ok(proposalText.includes('contracts/schemas/linked-account-state-v1.json'), 'the proposal references that schema');
  assert.equal(publish.published, true);
});
