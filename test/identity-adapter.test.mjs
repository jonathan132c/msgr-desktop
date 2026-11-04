// MSGR-12.6-DESKTOP AC4: the linked-device context (msgr-linked-device-context-v1) that later prekey (MSGR-12.5) and
// delivery (MSGR-12.12) composition roots consume. It is read from the real encrypted store, re-verified through the
// native libsignal adapter, never served to the renderer, and fixture keys stay in the test build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { IdentityKeyPair } from '@signalapp/libsignal-client';
import { linkedDeviceContextFields, linkedDeviceRecordId, linkedDeviceStates, readLinkedDevice } from '../dist/main/identity-adapter.js';
import { linkNative } from '../dist/main/link-native.js';
import { capabilities } from '../dist/main/security.js';
import { freshStore, linkHarness, phoneEnvelope } from './fixtures/provisioning/flow.mjs';
import { aci, iosVector } from './fixtures/provisioning/phone.mjs';

async function linkedStore() {
  const s = await freshStore();
  const h = linkHarness({ store: s.store });
  const phone = phoneEnvelope(await h.flow.newCode());
  h.channels[0].deliver(phone.frame);
  assert.equal((await h.flow.settled()).state, 'ready-for-initial-sync');
  return { s, phone, put: h.puts[0] };
}

test('AC4: a later composition root reads identity, profile key and device auth from the reopened encrypted store', async () => {
  const { s, phone, put } = await linkedStore();
  try {
    s.store.close();
    const reopened = await s.reopen();
    // What MSGR-12.5's prekey root and MSGR-12.12's delivery root need, through the production adapter only.
    const ctx = readLinkedDevice(reopened.store, linkNative);
    assert.equal(ctx.state, 'ready-for-initial-sync');
    assert.deepEqual([ctx.state, ctx.aci, ctx.deviceId, ctx.registrationId], ['ready-for-initial-sync', aci, 2, put.registrationId]);
    assert.ok(ctx.identityKeyPair().equals(phone.identity));
    const pair = IdentityKeyPair.deserialize(new Uint8Array(ctx.identityKeyPair()));
    assert.ok(Buffer.from(pair.publicKey.serialize()).equals(ctx.identityPublicKey()), 'a usable libsignal identity for prekey signing');
    assert.ok(ctx.profileKey().equals(phone.profileKey));
    assert.deepEqual(ctx.deviceAuth(), { username: `${aci}.2`, password: put.device.password });
    const copy = ctx.identityKeyPair(); copy.fill(0);
    assert.ok(ctx.identityKeyPair().equals(phone.identity), 'accessors hand out copies');
    assert.equal(Object.isFrozen(ctx), true);
    reopened.store.close();
  } finally { await s.cleanup(); }
});
test('AC4: the context names its members and readiness states exactly', () => {
  assert.deepEqual([...linkedDeviceContextFields], ['state', 'aci', 'deviceId', 'registrationId', 'identityKeyPair', 'profileKey', 'deviceAuth']);
  assert.deepEqual([...linkedDeviceStates], ['unlinked', 'unreadable', 'ready-for-initial-sync']);
});
test('AC4: the adapter verifies authentic libsignal identity bytes and rejects tampered or mismatched pairs', () => {
  const a = Buffer.from(IdentityKeyPair.generate().serialize()), b = Buffer.from(IdentityKeyPair.generate().serialize());
  assert.ok(linkNative.identity(a)?.publicKey.length === 33, 'an authentic serialized identity key pair');
  // libsignal's IdentityKeyPair wire form: 0x0a 0x21 <33-byte public> 0x12 0x20 <32-byte private>.
  assert.deepEqual([a[0], a[1], a[35], a[36], a.length], [0x0a, 0x21, 0x12, 0x20, 69]);
  const spliced = Buffer.concat([a.subarray(0, 35), b.subarray(35)]);
  assert.equal(linkNative.identity(spliced), null, 'a public key that the private key does not derive is refused');
  const flipped = Buffer.from(a); flipped[10] ^= 1;
  assert.equal(linkNative.identity(flipped), null, 'a tampered public key is refused');
  for (const bad of [Buffer.alloc(0), Buffer.from([0]), a.subarray(0, 60)]) assert.equal(linkNative.identity(bad), null);
});
test('AC4: a tampered, foreign-shaped or unreadable stored record is unreadable, never a partial context', async () => {
  const { s } = await linkedStore();
  try {
    const good = s.store.get('protocol', linkedDeviceRecordId);
    const reads = async (value) => { await s.store.put('protocol', linkedDeviceRecordId, value); return readLinkedDevice(s.store, linkNative).state; };
    const pair = Buffer.from(good.identityKeyPair, 'base64'); pair[12] ^= 1;
    assert.equal(await reads({ ...good, identityKeyPair: pair.toString('base64') }), 'unreadable', 'tampered identity');
    assert.equal(await reads({ ...good, deviceCredential: 'x' }), 'unreadable', 'an extra field');
    assert.equal(await reads({ ...good, profileKey: 'AA==' }), 'unreadable', 'a short profile key');
    assert.equal(await reads({ ...good, deviceId: 1 }), 'unreadable', 'the primary device id');
    assert.equal(await reads(good), 'ready-for-initial-sync', 'the untouched record still reads');
    assert.equal(readLinkedDevice({ get: () => { throw new Error('closed'); } }, linkNative).state, 'unreadable');
    assert.equal(readLinkedDevice({ get: () => undefined }, linkNative).state, 'unlinked');
  } finally { await s.cleanup(); }
});
test('AC4: no renderer capability can carry the linked identity, profile key or device auth', () => {
  // The exact channel.field pairs exempt from `auth` only: MSGR-14.4-DESKTOP's messages.list quoteAuthor / author are display
  // names (You / a title / Someone), never device auth. Every other pair keeps the full-strength regex, and these two still
  // face every other term.
  const authorNames = new Set(['messages.list.quoteAuthor', 'messages.list.author']);
  for (const [channel, spec] of Object.entries(capabilities)) {
    for (const field of [...Object.keys(spec.request), ...Object.keys(spec.response)]) {
      const pair = `${channel}.${field}`;
      assert.doesNotMatch(field, /identity|profile|password|aci|registration|linkCode|key/i, pair);
      if (!authorNames.has(pair)) assert.doesNotMatch(field, /auth/i, pair);
    }
  }
  for (const pair of authorNames) assert.ok(Object.keys(capabilities[pair.split('.').slice(0, 2).join('.')]?.response ?? {}).includes(pair.split('.')[2]), `${pair} is a live field`);
});
test('AC4: fixture keys are confined to the test build: no production module carries or imports them', async () => {
  const dir = new URL('../dist/main/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('link-native.js') && files.includes('provisioning.js'));
  for (const file of files) {
    const text = await readFile(new URL(file, dir), 'utf8');
    for (const fixture of [iosVector.newDevicePrivateHex, iosVector.ephemeralPrivateHex, iosVector.envelope.ciphertext, 'fixtures/provisioning']) {
      assert.ok(!text.includes(fixture), `${file} must not carry ${fixture.slice(0, 16)}`);
    }
  }
});
