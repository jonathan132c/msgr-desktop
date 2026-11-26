// MSGR-15.18-DESKTOP AC2: the ONE profile codec (src/main/profile-codec.ts) against the producer's own vectors
// (msgr-ios docs/profile-cipher.md, MSGR-2.9-IOS), copied byte for byte into test/fixtures/profile/vectors.json (sha256 of the
// source in provenance.json). Seals with the fixed key and nonce must equal the iOS bytes EXACTLY and open back to the
// plaintext; every refusal is the ONE codec error type and never a truncated value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createProfileCodec, maxSealedAvatarBytes, nameBucket, aboutBucket, profileCodec, profileFieldKey, ProfileCipherError } from '../dist/main/profile-codec.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/profile/vectors.json', import.meta.url), 'utf8'));
const key = Buffer.from(fixture.profileKeyHex, 'hex'), nonce = Buffer.from(fixture.nonceHex, 'hex');
const vector = (field) => fixture.vectors.find((v) => v.field === field);
/** The vector test's ONLY seam: a fixed nonce source (production draws a fresh random one per seal). */
const fixed = createProfileCodec(() => Buffer.from(nonce));
const isCodecError = (e) => e instanceof ProfileCipherError;

test('MSGR-15.18 AC2 the fixture holds the producer\'s three vectors, key 32 x 0x11 and nonce 12 x 0x22', () => {
  assert.deepEqual(fixture.vectors.map((v) => v.field), ['name', 'about', 'avatar']);
  assert.equal(key.length, 32); assert.ok(key.every((b) => b === 0x11));
  assert.equal(nonce.length, 12); assert.ok(nonce.every((b) => b === 0x22));
});

test('MSGR-15.18 AC2 each field key is HKDF-SHA256(profile key, empty salt, msgr-profile-v1/<field>) as the producer derives it', () => {
  for (const v of fixture.vectors) assert.equal(profileFieldKey(key, v.field).toString('hex'), v.fieldKeyHex, v.field);
});

test('MSGR-15.18 AC2 name: seals to exactly the iOS bytes and opens back to the plaintext', () => {
  const v = vector('name');
  assert.equal(fixed.sealName(key, v.plaintextUtf8), v.sealedBase64);
  assert.equal(profileCodec.openName(key, v.sealedBase64), v.plaintextUtf8);
  assert.equal(Buffer.from(v.sealedBase64, 'base64').length, 1 + 12 + nameBucket + 16, 'a sealed name is always 157 bytes');
});

test('MSGR-15.18 AC2 about: seals to exactly the iOS bytes and opens back to the plaintext', () => {
  const v = vector('about');
  assert.equal(fixed.sealAbout(key, v.plaintextUtf8), v.sealedBase64);
  assert.equal(profileCodec.openAbout(key, v.sealedBase64), v.plaintextUtf8);
  assert.equal(Buffer.from(v.sealedBase64, 'base64').length, 1 + 12 + aboutBucket + 16);
});

for (const field of ['Name', 'About']) test(`MSGR-15.18 AC2 ${field.toLowerCase()}: opening preserves a leading U+FEFF and removes only trailing NUL padding`, () => {
  const plaintext = '\uFEFFMara Lindqvist';
  const sealed = fixed[`seal${field}`](key, plaintext);
  assert.equal(profileCodec[`open${field}`](key, sealed), plaintext, 'the encrypted UTF-8 text survives unchanged');
});

test('MSGR-15.18 AC2 avatar: seals to exactly the iOS bytes (unpadded) and opens back to the plaintext', () => {
  const v = vector('avatar');
  assert.equal(fixed.sealAvatar(key, Buffer.from(v.plaintextHex, 'hex')).toString('hex'), v.sealedHex);
  assert.equal(profileCodec.openAvatar(key, Buffer.from(v.sealedHex, 'hex')).toString('hex'), v.plaintextHex);
});

test('MSGR-15.18 AC2 production seals draw a fresh random nonce each time (never the fixed one)', () => {
  const a = profileCodec.sealName(key, 'Mara Lindqvist'), b = profileCodec.sealName(key, 'Mara Lindqvist');
  assert.notEqual(a, b);
  assert.notEqual(a, vector('name').sealedBase64);
  assert.equal(profileCodec.openName(key, a), 'Mara Lindqvist');
});

test('MSGR-15.18 AC2 refusal: a wrong version byte is the ONE codec error', () => {
  const sealed = Buffer.from(vector('name').sealedBase64, 'base64'); sealed[0] = 0x02;
  assert.throws(() => profileCodec.openName(key, sealed.toString('base64')), isCodecError);
});

test('MSGR-15.18 AC2 refusal: a truncated value is the ONE codec error', () => {
  const sealed = Buffer.from(vector('name').sealedBase64, 'base64');
  assert.throws(() => profileCodec.openName(key, sealed.subarray(0, sealed.length - 5).toString('base64')), isCodecError);
  assert.throws(() => profileCodec.openAvatar(key, Buffer.from(vector('avatar').sealedHex, 'hex').subarray(0, 20)), isCodecError);
});

test('MSGR-15.18 AC2 refusal: a flipped tag byte is the ONE codec error', () => {
  const sealed = Buffer.from(vector('about').sealedBase64, 'base64'); sealed[sealed.length - 1] ^= 0x01;
  assert.throws(() => profileCodec.openAbout(key, sealed.toString('base64')), isCodecError);
  const avatar = Buffer.from(vector('avatar').sealedHex, 'hex'); avatar[avatar.length - 3] ^= 0x80;
  assert.throws(() => profileCodec.openAvatar(key, avatar), isCodecError);
});

test('MSGR-15.18 AC2 refusal: a ciphertext never opens as another field or under another key', () => {
  assert.throws(() => profileCodec.openAbout(key, vector('name').sealedBase64), isCodecError);
  assert.throws(() => profileCodec.openName(Buffer.alloc(32, 0x12), vector('name').sealedBase64), isCodecError);
  assert.throws(() => profileCodec.openName(key, 'not base64!'), isCodecError);
});

test('MSGR-15.18 AC2 refusal: sealing a name over 128 UTF-8 bytes is refused, never truncated', () => {
  let out = null;
  assert.throws(() => { out = fixed.sealName(key, 'é'.repeat(65)); }, isCodecError);
  assert.equal(out, null, 'no sealed value was produced');
  assert.equal(profileCodec.openName(key, fixed.sealName(key, 'a'.repeat(128))), 'a'.repeat(128), 'exactly 128 bytes still seals whole');
});

test('MSGR-15.18 AC2 refusal: sealing a name containing NUL is refused', () => {
  assert.throws(() => fixed.sealName(key, 'Mara\u0000Lindqvist'), isCodecError);
});

test('MSGR-15.18 AC2 refusal: sealing the empty name is refused', () => {
  assert.throws(() => fixed.sealName(key, ''), isCodecError);
});

test('MSGR-15.18 AC2 refusal: an avatar over 1,048,576 sealed bytes is refused, never truncated', () => {
  const overhead = 1 + 12 + 16;
  assert.throws(() => fixed.sealAvatar(key, Buffer.alloc(maxSealedAvatarBytes - overhead + 1, 0xff)), isCodecError);
  assert.equal(fixed.sealAvatar(key, Buffer.alloc(maxSealedAvatarBytes - overhead, 0xff)).length, maxSealedAvatarBytes, 'exactly the bound seals whole');
  assert.throws(() => profileCodec.openAvatar(key, Buffer.alloc(maxSealedAvatarBytes + 1, 1)), isCodecError);
});

test('MSGR-15.18 AC2 refusal: an about over the 512-byte bucket is refused, never truncated', () => {
  assert.throws(() => fixed.sealAbout(key, 'x'.repeat(513)), isCodecError);
});
