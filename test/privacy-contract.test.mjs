// MSGR-16.1-DESKTOP: the blackboard proposal contracts/msgr-16-1-desktop.yaml against the PRODUCTION codec
// (dist/main/account-sync-codec.js): every field/wire fact of the proposed msgr-linked-number-privacy-v1 is the decoder's exported
// name, optionality, nullability and exact enum spelling (the snapshot's own settings enums), the production encoder writes the
// independently written canonical bytes, the reducer orders it last-writer-wins, and the published MSGR-7.5-IOS inventory
// (privacySync's four fields included) stays exactly as transcribed. As for the other desktop-PROPOSED kinds (acceptSync,
// convPinSync), there is no published producer to gate a consumer receipt against: the lane's Contracts phase gates the proposal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateWire, decodeAccountDocument, encodeAccountDocument, findByNumberValues, numberPrivacyEnums, numberPrivacyKinds,
  numberPrivacyNullable, numberPrivacyOptional, numberPrivacyWire, numberVisibilities, refusalOf } from '../dist/main/account-sync-codec.js';
import { accountReducers, numberPrivacyKey } from '../dist/main/account-sync-reducers.js';
import { linkedStateEnums as initialStateEnums, pad, paddingBlock } from '../dist/main/sync-codec.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const record = parseYamlSubset(await read('contracts/msgr-16-1-desktop.yaml'));
const vector = JSON.parse(await read('test/fixtures/privacy/number-vector.json'));

test('MSGR-16.1 the proposal exposes msgr-linked-number-privacy-v1 and the two capabilities, naming its prerequisites and deferred observations', () => {
  assert.equal(record.key, 'MSGR-16.1-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['privacy.status', 'privacy.set'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes.map((e) => [e.name, e.type]), [['msgr-linked-number-privacy-v1', 'mock']]);
  for (const fact of ['accountSync', 'receipts', 'typing', 'phoneTranscription', 'designArtboard', 'deferredObservations']) assert.ok(record.prerequisites[fact], fact);
  assert.match(record.prerequisites.deferredObservations, /NOT passed/);
  assert.match(record.localState.numberEnforcement, /no number discovery or lookup path/);
  assert.match(record.prerequisites.phoneTranscription, /^OUT OF SCOPE per AC1: .*MSGR-483 \(Android\) and MSGR-484 \(iOS\)/);
});

test('MSGR-16.1 every field/wire fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { spec } = record.exposes[0];
  assert.deepEqual(spec.fields, Object.keys(numberPrivacyWire));
  assert.deepEqual(Object.keys(spec.wire), spec.fields, 'one wire entry per field, in order');
  for (const field of spec.fields) {
    const w = spec.wire[field];
    assert.equal(w.name, numberPrivacyWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, numberPrivacyNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, numberPrivacyOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, numberPrivacyEnums[field] ? [...numberPrivacyEnums[field]] : undefined, `${field}: enum`);
  }
  assert.deepEqual([...numberPrivacyKinds], ['numberPrivacySync']);
  // The same spellings the closed initial-state snapshot uses for the two settings (MSGR-7.4-IOS), never new ones.
  assert.deepEqual([...numberVisibilities], [...initialStateEnums['settings.numberVisibility']]);
  assert.deepEqual([...findByNumberValues], [...initialStateEnums['settings.findByNumber']]);
  assert.equal(typeof accountReducers.numberPrivacySync, 'function', 'one reducer for the extension');
});

test('MSGR-16.1 the published MSGR-7.5-IOS inventory is unchanged: privacySync keeps exactly its four fields, ten families', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.deepEqual(Object.keys(accountStateWire).filter((k) => k.startsWith('privacySync.')),
    ['privacySync.kind', 'privacySync.timestamp', 'privacySync.readReceipts', 'privacySync.typingIndicators', 'privacySync.linkPreviews', 'privacySync.defaultTimerSeconds']);
  assert.equal(Object.keys(accountStateWire).some((k) => k.startsWith('numberPrivacySync.')), false);
  // A privacySync naming a number setting is off-schema (refused whole), so no number setting can ride the published kind.
  const doc = { v: 1, kind: 'privacySync', timestamp: 1, readReceipts: true, typingIndicators: true, linkPreviews: false, defaultTimerSeconds: 0 };
  assert.ok(decodeAccountDocument(pad(Buffer.from(canonical(doc), 'utf8'))));
  assert.equal(decodeAccountDocument(pad(Buffer.from(canonical({ ...doc, numberVisibility: 'everyone' }), 'utf8'))), null);
});

test('MSGR-16.1 the production encoder writes the independently written canonical bytes and decodes them back; off-schema is refused whole', () => {
  const doc = vector.document;
  const bytes = encodeAccountDocument(doc);
  const expected = Buffer.alloc(vector.paddedBytes); expected.write(vector.canonicalJson, 'utf8');
  assert.deepEqual(bytes, expected, 'independent retained bytes, not bytes from the production padding/canonicalizer');
  assert.equal(bytes.length % paddingBlock, 0);
  assert.deepEqual(bytes, pad(Buffer.from(canonical(doc), 'utf8')));
  assert.deepEqual(decodeAccountDocument(bytes), doc);
  for (const off of [{ ...doc, numberVisibility: 'contacts' }, { ...doc, findByNumber: 'myContacts' }, { ...doc, numberVisibility: null }, { ...doc, extra: 1 }, { ...doc, v: 2 },
    { ...doc, timestamp: -1 }, (({ findByNumber, ...rest }) => rest)(doc), (({ numberVisibility, ...rest }) => rest)(doc)]) {
    assert.equal(decodeAccountDocument(pad(Buffer.from(canonical(off), 'utf8'))), null, JSON.stringify(off));
    assert.throws(() => encodeAccountDocument(off), /account event refused/);
  }
  assert.equal(refusalOf(pad(Buffer.from(canonical({ ...doc, numberVisibility: 'contacts' }), 'utf8'))), 'malformed', 'a known kind, off-schema');
});

test('MSGR-16.1 the local receipt producer binds the exact proposal, independent vector and compiled codec; live evidence stays deferred', async () => {
  const { collectPrivacyReceipts } = await import('../scripts/privacy-contract-receipts.mjs');
  const receipt = await collectPrivacyReceipts();
  assert.equal(receipt.ticket, 'MSGR-16.1-DESKTOP');
  for (const digest of [receipt.proposal.sha256, receipt.vector.sha256, receipt.vector.paddedSha256, receipt.codec.sourceSha256, receipt.codec.compiledSha256])
    assert.match(digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(receipt.wire, numberPrivacyWire);
  assert.ok(receipt.deferred.includes('live numberPrivacySync phone convergence'));
});

test('MSGR-16.1 the reducer: last-writer-wins as ONE value under numberPrivacy (newer wins, older and equal-replay are no-ops, UTF-8 tie-break)', () => {
  const state = (versions) => ({ format: 'msgr-account-state/1', versions });
  const doc = { v: 1, kind: 'numberPrivacySync', timestamp: 10, numberVisibility: 'everyone', findByNumber: 'everyone' };
  const first = accountReducers.numberPrivacySync(state({}), doc, 'own');
  assert.deepEqual(first.set, { [numberPrivacyKey]: [10, '{"findByNumber":"everyone","numberVisibility":"everyone"}'] });
  assert.equal(typeof first.effect, 'function', 'the winner rewrites the synced settings');
  const after = state(first.set);
  assert.equal(accountReducers.numberPrivacySync(after, doc, 'own'), null, 'a replay changes nothing');
  assert.equal(accountReducers.numberPrivacySync(after, { ...doc, timestamp: 9, numberVisibility: 'nobody' }, 'own'), null, 'an older change never overrides');
  const tie = accountReducers.numberPrivacySync(after, { ...doc, findByNumber: 'nobody' }, 'own');
  assert.ok(tie, 'equal time: the later UTF-8 value wins');
  assert.equal(accountReducers.numberPrivacySync(state(tie.set), doc, 'own'), null, 'equal time: the earlier UTF-8 value loses, whichever arrives last');
  assert.ok(accountReducers.numberPrivacySync(after, { ...doc, timestamp: 11, numberVisibility: 'nobody' }, 'own'));
});
