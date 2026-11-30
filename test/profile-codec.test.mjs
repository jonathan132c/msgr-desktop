import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { avatarMaxSealedBytes, createProfileCodec, profileCodec, profileFieldKey, ProfileCipherError } from '../dist/main/profile-codec.js';
import { decodePeerDocument } from '../dist/main/messages-codec.js';

const vectors = JSON.parse(await readFile(new URL('./fixtures/profile/vectors.json', import.meta.url), 'utf8'));
const key = Buffer.from(vectors.profileKeyHex, 'hex');
const nonce = Buffer.from(vectors.nonceHex, 'hex');
const codec = createProfileCodec(() => nonce);
const failed = { name: 'ProfileCipherError', message: 'profile cipher failed' };

test('iOS vectors pin profile field keys, padded names and about, and the raw avatar seal', () => {
  for (const field of ['name', 'about', 'avatar']) assert.equal(profileFieldKey(key, field).toString('hex'), vectors[field].fieldKeyHex);
  for (const field of ['name', 'about']) {
    const { plaintext, sealedBase64 } = vectors[field];
    assert.equal(codec.sealText(key, field, plaintext), sealedBase64);
    assert.equal(codec.openText(key, field, sealedBase64), plaintext);
  }
  const input = Buffer.from(vectors.avatar.plaintextHex, 'hex');
  assert.equal(codec.sealAvatar(key, input).toString('hex'), vectors.avatar.sealedHex);
  assert.deepEqual(codec.openAvatar(key, Buffer.from(vectors.avatar.sealedHex, 'hex')), input);
});

test('native codec enforces UTF-8 byte buckets, sealed avatar cap and fresh production nonces', () => {
  for (const [field, text, bucket] of [['name', '🙂'.repeat(32), 128], ['about', '🙂'.repeat(128), 512]]) {
    const sealed = profileCodec.sealText(key, field, text), bytes = Buffer.from(sealed, 'base64');
    assert.equal(bytes.length, 1 + 12 + bucket + 16);
    assert.equal(bytes[0], 1);
    assert.equal(codec.openText(key, field, sealed), text);
    assert.notDeepEqual(bytes.subarray(1, 13), Buffer.from(profileCodec.sealText(key, field, text), 'base64').subarray(1, 13));
    assert.throws(() => codec.sealText(key, field, text + 'a'), failed);
  }
  const largest = Buffer.alloc(avatarMaxSealedBytes - 29, 0x7c);
  const sealed = codec.sealAvatar(key, largest);
  assert.equal(sealed.length, avatarMaxSealedBytes);
  assert.deepEqual(codec.openAvatar(key, sealed), largest);
  assert.throws(() => codec.sealAvatar(key, Buffer.alloc(largest.length + 1)), failed);
  assert.throws(() => codec.openAvatar(key, Buffer.alloc(avatarMaxSealedBytes + 1)), failed);
  for (const name of ['', 'contains\0nul', '\ud800']) assert.throws(() => codec.sealText(key, 'name', name), failed);
});

test('wrong version, truncation, tag, field, key and base64 refuse with one payload-free error', () => {
  const sealed = Buffer.from(vectors.name.sealedBase64, 'base64'), wrong = Buffer.from(sealed), tag = Buffer.from(sealed);
  wrong[0]++; tag[tag.length - 1] ^= 1;
  for (const value of [wrong.toString('base64'), sealed.subarray(0, -1).toString('base64'), tag.toString('base64'), vectors.name.sealedBase64.trimEnd() + '\n']) {
    assert.throws(() => codec.openText(key, 'name', value), failed);
  }
  assert.throws(() => codec.openText(Buffer.alloc(32), 'name', vectors.name.sealedBase64), ProfileCipherError);
  assert.throws(() => codec.openAvatar(key, sealed), ProfileCipherError);
});

test('only a canonical optional peer key survives decoding and a malformed key leaves the text usable', () => {
  const text = { v: 1, kind: 'text', timestamp: 42, body: 'test' };
  const decode = (doc) => decodePeerDocument(Buffer.from(JSON.stringify(doc)));
  const encoded = key.toString('base64');
  assert.equal(decode({ ...text, profileKey: encoded }).profileKey, encoded);
  for (const bad of [null, 1, 'EREREQ==', encoded.replace(/=+$/, ''), encoded + '\n']) {
    assert.deepEqual(decode({ ...text, profileKey: bad }), decode(text));
  }
});
