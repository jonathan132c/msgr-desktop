// MSGR-12.4-DESKTOP: the OS secret store adapter that wraps the device-store database key. A fake safeStorage
// stands in for Electron's (plain node, no OS keystore); the real Keychain path is exercised by `npm run probe`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import * as secretStoreModule from '../dist/main/secret-store.js';
import { fakeSafeStorage } from './fixtures/fake-secret-store.mjs';

const { electronSecretStore } = secretStoreModule;

test('the module exports only the adapter (no recovery-key or registration surface)', () => {
  assert.deepEqual(Object.keys(secretStoreModule), ['electronSecretStore']);
});
test('an available OS store wraps and unwraps the database key; the blob holds no key bytes or hex', async () => {
  const store = electronSecretStore(fakeSafeStorage(), 'darwin');
  assert.equal(await store.availability(), 'available');
  const key = randomBytes(32), blob = await store.wrapKey(key);
  assert.equal(blob.includes(key), false); assert.equal(blob.includes(Buffer.from(key.toString('hex'))), false);
  assert.deepEqual(await store.unwrapKey(blob), key);
});
test('an OS store reporting no encryption is unavailable and never encrypts', async () => {
  const safe = fakeSafeStorage({ available: false }), store = electronSecretStore(safe, 'win32');
  assert.equal(await store.availability(), 'unavailable');
  await assert.rejects(store.wrapKey(randomBytes(32)), /secret store refused/);
  assert.equal(safe.calls.encrypt, 0);
});
test('Linux basic_text (hardcoded-password file key) and an undetermined backend are refused as unavailable', async () => {
  for (const backend of ['basic_text', 'unknown']) {
    const safe = fakeSafeStorage({ backend }), store = electronSecretStore(safe, 'linux');
    assert.equal(await store.availability(), 'unavailable', backend);
    await assert.rejects(store.wrapKey(randomBytes(32)), /secret store refused/, backend);
    assert.equal(safe.calls.encrypt, 0, backend);
  }
  for (const backend of ['gnome_libsecret', 'kwallet5']) assert.equal(await electronSecretStore(fakeSafeStorage({ backend }), 'linux').availability(), 'available');
});
test('a locked OS store refuses to unwrap, without detail', async () => {
  const safe = fakeSafeStorage(), store = electronSecretStore(safe, 'darwin');
  const blob = await store.wrapKey(randomBytes(32));
  safe.state.locked = true;
  await assert.rejects(store.unwrapKey(blob), (error) => error.message === 'secret store refused');
});
test('a foreign or malformed blob is refused, never returned as a key', async () => {
  const safe = fakeSafeStorage(), store = electronSecretStore(safe, 'darwin');
  await assert.rejects(store.unwrapKey(safe.encrypt('not-a-key')), /secret store refused/);
  await assert.rejects(store.unwrapKey(Buffer.from('garbage')), /secret store refused/);
  await assert.rejects(store.wrapKey(randomBytes(16)), /secret store refused/);
});
test('an adapter that throws while probing availability fails closed as unavailable', async () => {
  const store = electronSecretStore({ ...fakeSafeStorage(), isAsyncEncryptionAvailable: async () => { throw new Error('boom'); } }, 'darwin');
  assert.equal(await store.availability(), 'unavailable');
});
