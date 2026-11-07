// MSGR-16.4-DESKTOP: the blackboard proposal contracts/msgr-16-4-desktop.yaml against the PRODUCTION code: every field/wire fact
// of the proposed msgr-linked-username-v1 (and msgr-linked-username-link-v1) is the decoder's exported name, optionality, nullability and exact enum spelling, the
// production encoder writes the independently written canonical bytes, the published MSGR-7.5-IOS inventory stays exactly as
// transcribed, and the msgr-username-link-v1 facts are the constants username.ts / username-ports.ts use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateWire, decodeAccountDocument, encodeAccountDocument, usernameLinkStateEnums, usernameLinkStateKinds,
  usernameLinkStateNullable, usernameLinkStateOptional, usernameLinkStateWire, usernameStateEnums, usernameStateKinds, usernameStateNullable,
  usernameStateOptional, usernameStateWire } from '../dist/main/account-sync-codec.js';
import { accountReducers, usernameLinkStateKey, usernameStateKey } from '../dist/main/account-sync-reducers.js';
import { linkKeyBytes, linkNonceBytes, linkTagBytes, linkUrl } from '../dist/main/username.js';
import { linkIdPattern, linkPath, maxLinkCiphertextBytes } from '../dist/main/username-ports.js';
import { pad, paddingBlock } from '../dist/main/sync-codec.js';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const record = parseYamlSubset(await readFile(new URL('../contracts/msgr-16-4-desktop.yaml', import.meta.url), 'utf8'));

test('the proposal exposes the three proposed formats and the five capabilities, naming its prerequisites and deferred observations', () => {
  assert.equal(record.key, 'MSGR-16.4-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['username.status', 'username.check', 'username.change', 'username.copyLink', 'username.resetLink'],
    registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes.map((e) => [e.name, e.type]), [['msgr-linked-username-v1', 'mock'], ['msgr-username-link-v1', 'mock'],
    ['msgr-linked-username-link-v1', 'mock']]);
  for (const fact of ['onboarding', 'accountSync', 'server', 'phoneTranscription', 'designArtboard', 'namedGaps', 'deferredObservations']) assert.ok(record.prerequisites[fact], fact);
  assert.match(record.prerequisites.deferredObservations, /NOT passed/);
  assert.match(record.serverRoutes.mint, new RegExp(`^POST ${linkPath} `));
});

test('every usernameSync field/wire fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { spec } = record.exposes[0];
  assert.deepEqual(spec.fields, Object.keys(usernameStateWire));
  assert.deepEqual(Object.keys(spec.wire), spec.fields);
  for (const field of spec.fields) {
    const w = spec.wire[field];
    assert.equal(w.name, usernameStateWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, usernameStateNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, usernameStateOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, usernameStateEnums[field] ? [...usernameStateEnums[field]] : undefined, `${field}: enum`);
  }
  assert.deepEqual([...usernameStateKinds], ['usernameSync']);
  assert.equal(typeof accountReducers.usernameSync, 'function', 'one reducer for the extension');
  assert.equal(usernameStateKey.includes(':'), false, 'an account-wide key: never evicted');
});

test('every usernameLinkSync field/wire fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { spec } = record.exposes[2];
  assert.deepEqual(spec.fields, Object.keys(usernameLinkStateWire));
  assert.deepEqual(Object.keys(spec.wire), spec.fields);
  for (const field of spec.fields) {
    const w = spec.wire[field];
    assert.equal(w.name, usernameLinkStateWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, usernameLinkStateNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, usernameLinkStateOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, usernameLinkStateEnums[field] ? [...usernameLinkStateEnums[field]] : undefined, `${field}: enum`);
  }
  assert.deepEqual([...usernameLinkStateKinds], ['usernameLinkSync']);
  assert.equal(typeof accountReducers.usernameLinkSync, 'function', 'one reducer for the extension');
  assert.equal(usernameLinkStateKey.includes(':'), false, 'an account-wide key: never evicted');
});

test('the published MSGR-7.5-IOS inventory is unchanged', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.equal(Object.keys(accountStateWire).some((k) => k.startsWith('usernameSync.') || k.startsWith('usernameLinkSync.')), false);
});

test('usernameLinkSync: the production encoder writes the canonical bytes and decodes them back; off-schema is refused whole', () => {
  const key = Buffer.alloc(32, 7).toString('base64url');
  const doc = { v: 1, kind: 'usernameLinkSync', timestamp: 1800000900000, username: 'rowan.42', linkId: '0'.repeat(31) + 'a', key };
  const bytes = encodeAccountDocument(doc);
  assert.deepEqual(bytes, pad(Buffer.from(canonical(doc), 'utf8')));
  assert.deepEqual(decodeAccountDocument(bytes), doc);
  for (const off of [{ ...doc, username: 'rowan' }, { ...doc, linkId: 'A'.repeat(32) }, { ...doc, linkId: '0'.repeat(31) }, { ...doc, key: `${key}=` },
    { ...doc, key: Buffer.alloc(31).toString('base64url') }, { ...doc, key: `${key.slice(0, 42)}B` }, { ...doc, extra: 1 }, { ...doc, key: null },
    (({ key: _k, ...rest }) => rest)(doc)]) {
    assert.equal(decodeAccountDocument(pad(Buffer.from(canonical(off), 'utf8'))), null, JSON.stringify(off));
    assert.throws(() => encodeAccountDocument(off), /account event refused/);
  }
});

test('the production encoder writes the canonical bytes and decodes them back; off-schema is refused whole', () => {
  const doc = { v: 1, kind: 'usernameSync', timestamp: 1800000900000, username: 'rowan.42' };
  const bytes = encodeAccountDocument(doc);
  assert.equal(bytes.length % paddingBlock, 0);
  assert.deepEqual(bytes, pad(Buffer.from(canonical(doc), 'utf8')));
  assert.deepEqual(decodeAccountDocument(bytes), doc);
  for (const off of [{ ...doc, username: 'Rowan.42' }, { ...doc, username: 'rowan' }, { ...doc, username: 'ro.42' }, { ...doc, username: 1 }, { ...doc, extra: 1 },
    { ...doc, v: 2 }, (({ username, ...rest }) => rest)(doc)]) {
    assert.equal(decodeAccountDocument(pad(Buffer.from(canonical(off), 'utf8'))), null, JSON.stringify(off));
    assert.throws(() => encodeAccountDocument(off), /account event refused/);
  }
});

test('msgr-username-link-v1: the proposal\'s cipher sizes, bound and link format are the constants the production code uses', () => {
  const { spec } = record.exposes[1];
  assert.deepEqual([spec.cipher, spec.keyBytes, spec.nonceBytes, spec.tagBytes, spec.maxCiphertextBytes], ['AES-256-GCM', linkKeyBytes, linkNonceBytes, linkTagBytes, maxLinkCiphertextBytes]);
  assert.equal(spec.sealedLayout, 'nonce || ciphertext || tag');
  assert.equal(linkUrl('<server origin>', '<linkId>', '<unpadded base64url key>'), spec.linkFormat);
  assert.ok(linkIdPattern.test('0'.repeat(32)) && !linkIdPattern.test('A'.repeat(32)), 'msgr-server LINK_ID_PATTERN');
});
