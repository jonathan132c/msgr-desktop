import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createCipheriv, hkdfSync } from 'node:crypto';
import { profileCodec, profileCodecForVectorTests, profileAvatarMaxBytes, profileOverhead } from '../dist/main/profile-codec.js';

const vectors = JSON.parse(await readFile(new URL('./fixtures/profiles/ios-vectors.json', import.meta.url), 'utf8'));
const key = Buffer.from(vectors.profileKeyHex, 'hex'), nonce = Buffer.from(vectors.nonceHex, 'hex'), fixed = profileCodecForVectorTests(nonce);
const refused = (work, message) => assert.throws(work, { name: 'Error', message: 'profile cipher refused' }, message);
for (const [field, seal, open] of [['name', 'sealName', 'openName'], ['about', 'sealAbout', 'openAbout'], ['avatar', 'sealAvatar', 'openAvatar']]) {
  test(`iOS literal ${field} vector: field key, exact sealing bytes and opening`, () => {
    const v = vectors[field], bytes = field === 'avatar', plain = bytes ? Buffer.from(v.plaintextHex, 'hex') : v.plaintext;
    assert.equal(Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `msgr-profile-v1/${field}`, 32)).toString('hex'), v.fieldKeyHex);
    const sealed = fixed[seal](key, plain);
    assert.equal(bytes ? sealed.toString('hex') : sealed, bytes ? v.sealedHex : v.sealedBase64);
    assert.deepEqual(fixed[open](key, bytes ? Buffer.from(v.sealedHex, 'hex') : v.sealedBase64), plain);
  });
}
test('wrong version, truncated framing, authentication failure, wrong key and cross-field ciphertext each give one payload-free error', () => {
  const sealed = Buffer.from(vectors.name.sealedBase64, 'base64');
  const version = Buffer.from(sealed); version[0] = 2;
  const tampered = Buffer.from(sealed); tampered[tampered.length - 1] ^= 1;
  for (const bytes of [version, sealed.subarray(0, 10), sealed.subarray(0, -1), tampered]) refused(() => fixed.openName(key, bytes.toString('base64')));
  refused(() => fixed.openName(Buffer.alloc(32, 8), vectors.name.sealedBase64));
  refused(() => fixed.openAbout(key, vectors.name.sealedBase64));
  refused(() => fixed.openAvatar(key, Buffer.from(vectors.name.sealedBase64, 'base64')), 'cross-field authentication, not just a text-bucket mismatch');
  for (const value of ['not base64', vectors.name.sealedBase64.replace(/=+$/, ''), '', 'AAAA\n']) refused(() => fixed.openName(key, value));
  for (const bad of [Buffer.alloc(0), Buffer.alloc(31), Buffer.alloc(33)]) refused(() => fixed.sealName(bad, 'Mara'));
});
test('exact-name/about/avatar-limits: Unicode characters AND bytes, no truncation, no embedded NUL or invalid Unicode', () => {
  for (const text of ['', '\0', 'Mara\0L', 'a'.repeat(65), '界'.repeat(43), '\ud800']) refused(() => fixed.sealName(key, text));
  for (const text of ['a'.repeat(64), 'é'.repeat(64), '界'.repeat(42), '🙂'.repeat(32), 'e\u0301'.repeat(42)]) {
    assert.equal(fixed.openName(key, fixed.sealName(key, text)), text);
  }
  for (const text of ['\0', 'a'.repeat(141), '🙂'.repeat(129), '\udc00']) refused(() => fixed.sealAbout(key, text));
  for (const text of ['', 'a'.repeat(140), '🙂'.repeat(128)]) assert.equal(fixed.openAbout(key, fixed.sealAbout(key, text)), text);
  const max = Buffer.alloc(profileAvatarMaxBytes - profileOverhead, 0xff);
  assert.equal(fixed.sealAvatar(key, max).length, profileAvatarMaxBytes);
  assert.deepEqual(fixed.openAvatar(key, fixed.sealAvatar(key, max)), max);
  refused(() => fixed.sealAvatar(key, Buffer.alloc(max.length + 1)));
  refused(() => fixed.openAvatar(key, Buffer.alloc(profileAvatarMaxBytes + 1)));
});
/** Independent native sealing of hostile *authenticated* plaintext, to exercise the production opener's validation. */
function hostile(field, bytes) {
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `msgr-profile-v1/${field}`, 32)), nonce);
  return Buffer.concat([Buffer.from([1]), nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]).toString('base64');
}
test('authenticated invalid UTF-8, empty/NUL/oversized names and wrong text buckets are refused on open too', () => {
  for (const bytes of [Buffer.alloc(127), Buffer.alloc(129), Buffer.alloc(128), Buffer.concat([Buffer.from([0xff]), Buffer.alloc(127)]),
    Buffer.concat([Buffer.from('A\0B'), Buffer.alloc(125)]), Buffer.from('a'.repeat(128))]) refused(() => fixed.openName(key, hostile('name', bytes)));
  refused(() => fixed.openAbout(key, hostile('about', Buffer.alloc(511))));
});
test('production-nonce-is-fresh: repeated production seals differ and still open', () => {
  const values = Array.from({ length: 32 }, () => profileCodec.sealName(key, vectors.name.plaintext));
  assert.equal(new Set(values).size, values.length);
  for (const value of values) assert.equal(profileCodec.openName(key, value), vectors.name.plaintext);
});
