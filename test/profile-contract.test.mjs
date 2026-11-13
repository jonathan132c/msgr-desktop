import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeProfileRecord, profileRoutes, profileLocation } from '../dist/main/profile-ports.js';

const vectors = JSON.parse(await readFile(new URL('./fixtures/profiles/ios-vectors.json', import.meta.url), 'utf8'));
const record = { nameCiphertext: vectors.name.sealedBase64, aboutCiphertext: vectors.about.sealedBase64,
  identityKey: Buffer.concat([Buffer.of(5), Buffer.alloc(32, 1)]).toString('base64'), updatedAt: 'opaque-not-a-date' };
const bytes = (v) => Buffer.from(JSON.stringify(v));
test('the producer profile GET contract requires the opaque version; optional avatarUrl absent/null are no avatar', () => {
  assert.deepEqual(decodeProfileRecord(bytes(record)), record);
  assert.deepEqual(decodeProfileRecord(bytes({ ...record, avatarUrl: null })), record);
  assert.deepEqual(decodeProfileRecord(bytes({ ...record, avatarUrl: 'https://objects.example/avatar?sig=x' })), { ...record, avatarUrl: 'https://objects.example/avatar?sig=x' });
  const missing = { ...record }; delete missing.updatedAt;
  for (const v of [missing, { ...record, updatedAt: null }, { ...record, updatedAt: '' }, { ...record, profileKey: 'refused' },
    { ...record, avatarUrl: 1 }, { ...record, identityKey: 'not a key' }, { ...record, nameCiphertext: 'bad' }]) assert.equal(decodeProfileRecord(bytes(v)), null);
});
test('GET-only-no-publishing: exact authenticated GET target, no body or key, no publishing API', async () => {
  const requests = [], routes = profileRoutes(async (...args) => { requests.push(args); return { status: 200, body: bytes(record) }; });
  const aci = '11111111-1111-4111-8111-111111111111', auth = { username: 'fixture-device', password: 'fixture-password' };
  assert.deepEqual(await routes.get(aci, auth, new AbortController().signal), record);
  assert.deepEqual(requests, [['GET', `/v1/profile/${aci}`, auth]]);
  assert.deepEqual(Object.keys(routes), ['get']);
  await assert.rejects(routes.get('../other', auth, new AbortController().signal), { message: 'profile transport failed' });
  assert.equal(requests.length, 1);
});
test('avatar locations require bounded HTTPS with no embedded credentials, fragments or whitespace', () => {
  assert.ok(profileLocation('https://objects.example/avatar?signature=opaque'));
  for (const url of ['http://objects.example/a', 'file:///a', 'data:image/jpeg,x', 'https://user:password@objects.example/a',
    'https://objects.example/a#fragment', ' https://objects.example/a', 'https://objects.example/\n', 'x'.repeat(8193)]) assert.equal(profileLocation(url), null);
});
test('vector provenance distinguishes the literal cipher vector from decodable JPEG and unobserved native evidence', async () => {
  const provenance = JSON.parse(await readFile(new URL('./fixtures/profiles/provenance.json', import.meta.url), 'utf8'));
  assert.equal(provenance.normativeSource, 'msgr-ios/docs/profile-cipher.md');
  assert.match(provenance.method, /Literal copies/);
  assert.equal(Buffer.from(vectors.avatar.plaintextHex, 'hex').length, 10);
  assert.ok(provenance.pending.includes('Live phone and second-linked-device edit convergence'));
});
