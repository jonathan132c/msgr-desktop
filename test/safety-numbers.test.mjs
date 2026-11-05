// MSGR-15.2-DESKTOP AC1 (known protocol fixtures): the safety number and QR payload through the REAL pinned libsignal, against
// the two vectors msgr-ios docs/safety-numbers.md (MSGR-2.7-IOS) publishes (fixtures/safety/vectors.json, transcribed
// verbatim), and the QR matrix the capability carries decoded by an independent reader (fixtures/safety/qr-read.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Fingerprint, PublicKey } from '@signalapp/libsignal-client';
import { safetyFingerprint, safetyIterations, safetyVersion } from '../dist/main/link-native.js';
import { createSafetyNumbers, digitGroups } from '../dist/main/safety-numbers.js';
import { encodeQr, qrRows } from '../dist/main/qr.js';
import { readQrV6 } from './fixtures/safety/qr-read.mjs';

const vectors = JSON.parse(await readFile(new URL('./fixtures/safety/vectors.json', import.meta.url), 'utf8'));
const key = (name) => Buffer.from(vectors.keys[name], 'hex');
const alice = (aci = vectors.msgr.aliceAci) => ({ aci, identityKey: key('alice') }), bob = (aci = vectors.msgr.bobAci) => ({ aci, identityKey: key('bob') });

test('the fingerprint parameters are the producer\'s: 5200 iterations, version 2 (docs/safety-numbers.md)', () => {
  assert.deepEqual([safetyIterations, safetyVersion], [vectors.iterations, vectors.version]);
});

test('AC1 upstream libsignal v2 vector: the same parameters over the phone-number identifiers give the published digits and scannable bytes', () => {
  const ids = [vectors.upstream.aliceIdentifier, vectors.upstream.bobIdentifier].map((s) => new Uint8Array(Buffer.from(s, 'utf8')));
  const f = Fingerprint.new(safetyIterations, safetyVersion, ids[0], PublicKey.deserialize(new Uint8Array(key('alice'))), ids[1],
    PublicKey.deserialize(new Uint8Array(key('bob'))));
  assert.equal(f.displayableFingerprint().toString(), vectors.upstream.displayable);
  assert.equal(Buffer.from(f.scannableFingerprint().toBuffer()).toString('hex'), vectors.upstream.aliceScannableHex);
});

test('AC1 msgr ACI vector through the production safetyFingerprint: exactly the pinned 60 digits on BOTH sides, and Alice\'s QR payload', () => {
  const mine = safetyFingerprint(alice(), bob()), theirs = safetyFingerprint(bob(), alice());
  assert.equal(mine.displayable, vectors.msgr.displayable);
  assert.equal(theirs.displayable, vectors.msgr.displayable, 'the same number whichever side computes it');
  assert.match(mine.displayable, /^\d{60}$/);
  assert.equal(mine.scannable, vectors.msgr.aliceQrPayload, 'standard base64 WITH padding of the scannable fingerprint');
  assert.notEqual(theirs.scannable, mine.scannable, 'each side\'s QR carries its own fingerprint first');
});

test('AC1 the ACI is matched case-insensitively and encoded as its 16 raw bytes; a wrong identifier or key changes the number', () => {
  assert.equal(safetyFingerprint(alice(vectors.msgr.aliceAci.toUpperCase()), bob()).displayable, vectors.msgr.displayable);
  const other = safetyFingerprint(alice('3f2c6a3e-1b7d-4c39-9a51-2d8e7f6b4c11'), bob());
  assert.notEqual(other.displayable, vectors.msgr.displayable, 'a different ACI is a different number');
  assert.notEqual(safetyFingerprint(alice(), { aci: vectors.msgr.bobAci, identityKey: key('alice') }).displayable, vectors.msgr.displayable);
  for (const bad of ['', 'not-an-aci', vectors.msgr.aliceAci.replace(/-/g, '')]) assert.equal(safetyFingerprint(alice(bad), bob()), null, bad);
  assert.equal(safetyFingerprint(alice(), { aci: vectors.msgr.bobAci, identityKey: Buffer.alloc(33) }), null, 'not a public key');
});

test('AC1 the 60 digits are shown as exactly 12 groups of 5, in order; anything else is no groups', () => {
  const groups = digitGroups(vectors.msgr.displayable);
  assert.equal(groups.length, 12);
  assert.ok(groups.every((g) => /^\d{5}$/.test(g)));
  assert.equal(groups.join(''), vectors.msgr.displayable);
  for (const bad of ['', '1'.repeat(59), '1'.repeat(61), `${'1'.repeat(59)}a`]) assert.deepEqual(digitGroups(bad), [], bad);
});

test('AC1 status() derives the number from this account\'s PUBLIC identity key only: the private key pair is never read', () => {
  const ref = 'a'.repeat(32), peer = vectors.msgr.bobAci.toLowerCase();
  const ctx = { aci: vectors.msgr.aliceAci.toLowerCase(), identityKeyPair: () => { throw new Error('the private key pair was read'); }, identityPublicKey: () => Buffer.from(key('alice')) };
  const safety = createSafetyNumbers({ ready: () => ({ ctx, store: { get: () => undefined } }), peers: () => ({ pinnedIdentity: () => Buffer.from(key('bob')), repin: async () => false }),
    fetchBundle: async () => null, members: () => [{ row: { ref, kind: 'direct' }, aci: peer }], emit: async () => 'refused',
    exclusive: (work) => work(), release: async () => undefined, now: () => 0 });
  for (let i = 0; i < 2; i++) {
    const s = safety.status(ref);
    assert.deepEqual([s.state, s.digits], ['unverified', vectors.msgr.displayable], `read ${i + 1}`);
    assert.equal(readQrV6(s.qr.split('/')).text, vectors.msgr.aliceQrPayload);
  }
});

test('AC1 the QR matrix (byte mode, level M) decodes, independently, to exactly the vector\'s QR payload with valid Reed-Solomon blocks', () => {
  const read = readQrV6(qrRows(encodeQr(vectors.msgr.aliceQrPayload)).split('/'));
  assert.deepEqual([read.ecl, read.mode], [0, 0b0100], 'level M, byte mode');
  assert.deepEqual(read.syndromes.flat().filter((v) => v !== 0), [], 'every block is a valid Reed-Solomon codeword');
  assert.equal(read.text, vectors.msgr.aliceQrPayload);
});
