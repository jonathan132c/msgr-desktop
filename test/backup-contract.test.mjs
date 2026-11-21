// MSGR-16.9-DESKTOP AC2 "fixtures verify MSGR-9.3..9.6 remain phone-only and 9.7 is read-only": the blackboard proposal
// contracts/msgr-16-9-desktop.yaml against the PRODUCTION codec (dist/main/account-sync-codec.js) and policy (dist/main/backups.js):
// every field/wire fact of the proposed msgr-linked-backup-status-v1 is the decoder's exported name, optionality, nullability and
// exact enum spelling; the encoder writes the independently written canonical bytes; the published MSGR-7.5-IOS inventory is
// unchanged; the record exposes only the read-only backups.status, no registration or recovery-key API, and names 9.3..9.6 as
// phone-only and 9.7 as the (deferred) producer, with no receipts script claimed (no published producer record exists).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateWire, backupPlans, backupStates, backupStatusEnums, backupStatusKinds, backupStatusNullable,
  backupStatusOptional, backupStatusWire, decodeAccountDocument, encodeAccountDocument, refusalOf } from '../dist/main/account-sync-codec.js';
import { maxReportSkewMs, staleAfterMs } from '../dist/main/backups.js';
import { pad, paddingBlock } from '../dist/main/sync-codec.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const text = await read('contracts/msgr-16-9-desktop.yaml');
const record = parseYamlSubset(text);
const T = 1_800_000_900_000;

test('MSGR-16.9 AC2: the proposal exposes ONLY the read-only backups.status and msgr-linked-backup-status-v1; no registration or recovery-key API', () => {
  assert.equal(record.key, 'MSGR-16.9-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['backups.status'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes.map((e) => [e.name, e.type]), [['msgr-linked-backup-status-v1', 'mock']]);
  assert.match(record.exposes[0].spec.producerPaths, /^none on desktop/, 'desktop produces no backup status');
});

test('MSGR-16.9 AC2: MSGR-9.3..9.6-IOS are named phone-only and MSGR-9.7-IOS the deferred producer; no receipts are claimed without a published record', async () => {
  assert.match(record.prerequisites.phoneOnly, /MSGR-9\.3-IOS[\s\S]*MSGR-9\.4-IOS[\s\S]*MSGR-9\.5-IOS[\s\S]*MSGR-9\.6-IOS[\s\S]*phone-only/);
  assert.match(record.prerequisites.phoneProducer, /MSGR-9\.7-IOS/);
  assert.match(record.prerequisites.deferredObservations, /^NOT passed here: a live phone emitting backupStatusSync/);
  assert.match(text, /NO PUBLISHED PRODUCER RECORD/);
  const pkg = JSON.parse(await read('package.json'));
  assert.deepEqual(Object.keys(pkg.scripts).filter((s) => /backup/i.test(s)), [], 'no contract:*-receipts script pretends a producer gate');
});

test('MSGR-16.9 AC2: every field/wire fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { spec } = record.exposes[0];
  assert.deepEqual(spec.fields, Object.keys(backupStatusWire));
  assert.deepEqual(Object.keys(spec.wire), spec.fields, 'one wire entry per field, in order');
  for (const field of spec.fields) {
    const w = spec.wire[field];
    assert.equal(w.name, backupStatusWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, backupStatusNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, backupStatusOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, backupStatusEnums[field] ? [...backupStatusEnums[field]] : undefined, `${field}: enum`);
  }
  assert.deepEqual([[...backupStatusKinds], [...backupStates], [...backupPlans]], [['backupStatusSync'], ['off', 'pendingFirstBackup', 'on'], ['free', 'paid']],
    'msgr-ios BackupState / BackupTier raw values');
  assert.deepEqual([...backupStatusNullable], ['backupStatusSync.plan', 'backupStatusSync.lastSuccessAt'], 'required AND nullable, never optional');
  assert.equal(record.display.staleAfterMs, staleAfterMs, 'the stated threshold is the production one');
  assert.equal(record.display.maxReportSkewMs, maxReportSkewMs, 'MSGR-11.149: the stated future-skew allowance is the production one');
  assert.match(record.display.staleRule, /timestamp > now \+ maxReportSkewMs/, 'MSGR-11.149: the rule names the future-dated case');
});

test('MSGR-16.9 AC2: the published MSGR-7.5-IOS inventory is unchanged: no backup kind or field joins it', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.equal(Object.keys(accountStateWire).some((k) => /backup/i.test(k)), false);
});

test('MSGR-16.9 AC2: the production encoder writes the independently written canonical bytes (nulls kept) and decodes them back; off-schema is malformed', () => {
  for (const doc of [{ v: 1, kind: 'backupStatusSync', timestamp: T, state: 'on', plan: 'paid', lastSuccessAt: T - 1 },
    { v: 1, kind: 'backupStatusSync', timestamp: T, state: 'off', plan: null, lastSuccessAt: null }]) {
    const bytes = encodeAccountDocument(doc);
    assert.equal(bytes.length % paddingBlock, 0);
    assert.deepEqual(bytes, pad(Buffer.from(canonical(doc), 'utf8')));
    assert.deepEqual(decodeAccountDocument(bytes), doc);
  }
  const bad = { v: 1, kind: 'backupStatusSync', timestamp: T, state: 'on', plan: 'free', lastSuccessAt: T - 1, archiveKey: 'x' };
  assert.equal(decodeAccountDocument(pad(Buffer.from(canonical(bad)))), null);
  assert.equal(refusalOf(pad(Buffer.from(canonical(bad)))), 'malformed', 'a known kind off-schema: malformed, not unsupported');
  assert.throws(() => encodeAccountDocument(bad), /account event refused/);
});
