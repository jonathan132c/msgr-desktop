// MSGR-12.4-DESKTOP: the encrypted device store, exercised through the production open path (openDeviceStore in
// dist/main/device-store.js, the module main.ts wires at app.whenReady) with controlled OS-secret-store fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as deviceStoreModule from '../dist/main/device-store.js';
import { electronSecretStore } from '../dist/main/secret-store.js';
import { fakeSafeStorage, fakeSecretStore, filesUnder, scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';

const { openDeviceStore, storeDirName } = deviceStoreModule;
const scratch = async (t) => { const dir = await mkdtemp(join(tmpdir(), 'msgr-store-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
// A linked-device fixture: one canary per namespace, plus an attachment carrying its own canary bytes.
const fixture = () => ({
  protocol: ['identity', { identityKeyPair: 'CANARY-protocol-identity-7f3a', registrationId: 4242 }],
  session: ['peer-1.1', { record: 'CANARY-session-ratchet-91bc', counter: 7 }],
  profile: ['self', { displayName: 'CANARY-profile-Ada-Lovelace', avatar: null }],
  inbox: ['segment-00000000', { envelopes: ['CANARY-inbox-envelope-2c6b'] }],
});
const attachment = Buffer.from('CANARY-attachment-bytes-5d2e'.repeat(64));
const canaries = ['CANARY-protocol-identity-7f3a', 'CANARY-session-ratchet-91bc', 'CANARY-profile-Ada-Lovelace', 'CANARY-inbox-envelope-2c6b',
  'CANARY-attachment-bytes-5d2e', 'CANARY'];
async function seeded(t) {
  const dataDir = await scratch(t), { store: secretStore, spy } = fakeSecretStore();
  const opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true);
  for (const [ns, [id, value]] of Object.entries(fixture())) await opened.store.put(ns, id, value);
  await opened.store.putAttachment('att-1', attachment);
  opened.store.close();
  return { dataDir, secretStore, spy };
}
const keyNeedles = (spy) => spy.wrappedKeys.flatMap((k) => [k, k.toString('hex'), k.toString('base64')]);

test('MSGR-11.110 N1 record tokens follow committed readable replacements, not queued, unrelated or failed writes; close refuses and reopen has a new identity', async (t) => {
  const dataDir = await scratch(t), { store: secret } = fakeSecretStore(), opened = await openDeviceStore(dataDir, secret);
  assert.equal(opened.ok, true);
  const store = opened.store, token = () => store.recordToken('profile', 'account-state');
  t.after(() => store.close());
  const missing = token(), input = { versions: { one: [1, 'first'] } };
  const queued = store.put('profile', 'account-state', input);
  assert.equal(token(), missing, 'a queued write has not committed');
  assert.equal(store.get('profile', 'account-state'), undefined);
  input.versions.one[1] = 'mutated before commit';
  await queued;
  const first = token();
  assert.notEqual(first, missing);
  const copy = store.get('profile', 'account-state'); copy.versions.one[1] = 'mutated copy';
  assert.equal(store.get('profile', 'account-state').versions.one[1], 'first');
  assert.equal(token(), first, 'get() copies never change the record');
  await store.put('profile', 'unrelated', { any: true });
  assert.equal(token(), first, 'a namespace rewrite of another record is not a replacement');
  const file = join(dataDir, storeDirName, 'profile.rec');
  await rm(file); await mkdir(file);
  await assert.rejects(store.put('profile', 'account-state', { versions: {} }), 'controlled rename failure');
  assert.equal(token(), first, 'failed persistence left the readable value and token intact');
  assert.equal(store.get('profile', 'account-state').versions.one[1], 'first');
  await rm(file, { recursive: true });
  await store.put('profile', 'account-state', { versions: {} });
  const second = token(); assert.notEqual(second, first);
  store.close();
  assert.throws(token, /device store refused/);
  const reopened = await openDeviceStore(dataDir, secret); assert.equal(reopened.ok, true);
  try {
    assert.notEqual(reopened.store.recordToken('profile', 'account-state'), second);
    assert.deepEqual(reopened.store.get('profile', 'account-state'), { versions: {} });
  } finally { reopened.store.close(); }
});

test('canary: the byte scanner finds planted plaintext and key material (the absence checks are not vacuous)', async (t) => {
  const dir = await scratch(t), key = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
  await writeFile(join(dir, 'journal.tmp'), Buffer.concat([Buffer.from('x CANARY-session-ratchet-91bc y'), key]));
  const found = await scanForSecrets(dir, ['CANARY-session-ratchet-91bc', key]);
  assert.equal(found.length, 2);
});
test('the module exposes only the open path and namespace list (no recovery-key or registration surface)', () => {
  assert.deepEqual(Object.keys(deviceStoreModule).sort(), ['namespaces', 'openDeviceStore', 'storeDirName']);
  assert.deepEqual([...deviceStoreModule.namespaces], ['protocol', 'session', 'profile', 'inbox']);
});
test('MSGR-11.119 record IDs enumerate authenticated stored records', async (t) => {
  const { dataDir, secretStore } = await seeded(t);
  const opened = await openDeviceStore(dataDir, secretStore); assert.equal(opened.ok, true);
  t.after(() => opened.store.close());
  for (const [ns, [id]] of Object.entries(fixture())) assert.deepEqual(opened.store.ids(ns), [id]);
  await opened.store.put('inbox', 'segment-00000002', { envelopes: ['later'] });
  await opened.store.put('profile', 'other', { label: 'second' });
  await opened.store.put('profile', 'other', { label: 'replaced' });
  opened.store.close();
  const reopened = await openDeviceStore(dataDir, secretStore); assert.equal(reopened.ok, true);
  t.after(() => reopened.store.close());
  const before = await snapshotTree(dataDir);
  assert.deepEqual([...reopened.store.ids('inbox')].sort(), ['segment-00000000', 'segment-00000002']);
  assert.deepEqual([...reopened.store.ids('profile')].sort(), ['other', 'self'], 'replacement never creates a second ID');
  assert.deepEqual(reopened.store.ids('session'), ['peer-1.1'], 'namespace IDs stay separate');
  assert.deepEqual(await snapshotTree(dataDir), before, 'enumeration does not touch sealed files');
});
test('MSGR-11.119 record IDs are an isolated snapshot', async (t) => {
  const dataDir = await scratch(t), secret = fakeSecretStore();
  const opened = await openDeviceStore(dataDir, secret.store); assert.equal(opened.ok, true);
  t.after(() => opened.store.close());
  const empty = opened.store.ids('inbox');
  assert.deepEqual(empty, []); assert.equal(Object.isFrozen(empty), true);
  await opened.store.put('inbox', 'segment-00000000', { envelopes: ['first'] });
  const first = opened.store.ids('inbox');
  assert.deepEqual(empty, [], 'a completed write does not mutate an older snapshot');
  assert.deepEqual(first, ['segment-00000000']); assert.equal(Object.isFrozen(first), true);
  assert.throws(() => first.push('injected'), TypeError);
  assert.throws(() => { first[0] = 'changed'; }, TypeError);
  assert.notEqual(opened.store.ids('inbox'), first, 'each caller receives a separate snapshot');
  await opened.store.put('inbox', 'segment-00000001', { envelopes: ['second'] });
  assert.deepEqual(first, ['segment-00000000']);
  assert.deepEqual(opened.store.ids('inbox'), ['segment-00000000', 'segment-00000001']);
  opened.store.close();
  assert.deepEqual(first, ['segment-00000000'], 'closing the store cannot mutate the returned snapshot');
});
test('MSGR-11.119 record IDs refuse invalid or closed namespaces', async (t) => {
  const dataDir = await scratch(t), secret = fakeSecretStore();
  const opened = await openDeviceStore(dataDir, secret.store); assert.equal(opened.ok, true);
  t.after(() => opened.store.close());
  for (const ns of ['contacts', 'attachments', '__proto__', '', null, undefined, 1, {}]) {
    assert.throws(() => opened.store.ids(ns), /^Error: device store refused$/);
  }
  opened.store.close();
  for (const ns of deviceStoreModule.namespaces) assert.throws(() => opened.store.ids(ns), /^Error: device store refused$/);
});
test('MSGR-15.18 record versions invalidate profile caches only after that record lands and refuse a closed store', async (t) => {
  const dataDir = await scratch(t), secret = fakeSecretStore(), opened = await openDeviceStore(dataDir, secret.store);
  assert.equal(opened.ok, true); t.after(() => opened.store.close());
  const store = opened.store, initial = store.version('inbox', 'profile/person');
  const pending = store.put('inbox', 'profile/person', { name: 'First' });
  assert.equal(store.version('inbox', 'profile/person'), initial, 'a queued write has not invalidated a readable value');
  await pending;
  const first = store.version('inbox', 'profile/person');
  assert.notEqual(first, initial);
  await store.put('inbox', 'unrelated', {}); await store.put('profile', 'profile/person', {});
  assert.equal(store.version('inbox', 'profile/person'), first, 'other records and namespaces do not invalidate it');
  await store.put('inbox', 'profile/person', null);
  assert.notEqual(store.version('inbox', 'profile/person'), first, 'a tombstone invalidates it too');
  const last = store.version('inbox', 'profile/person'), refused = store.put('inbox', 'profile/person', { name: 'Never landed' });
  store.close(); await assert.rejects(refused, /device store refused/);
  assert.throws(() => store.version('inbox', 'profile/person'), /device store refused/);
  const reopened = await openDeviceStore(dataDir, secret.store);
  assert.equal(reopened.ok, true); t.after(() => reopened.store.close());
  assert.equal(reopened.store.get('inbox', 'profile/person'), null, 'the refused write did not land');
  assert.notEqual(reopened.store.version('inbox', 'profile/person'), last, 'versions are scoped to one open store');
});
test('the per-record inbox namespace seals one file per record: a put rewrites only its own file (RED against one file per namespace)', async (t) => {
  const { dataDir, secretStore } = await seeded(t);
  const dir = join(dataDir, storeDirName), opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true);
  const before = await snapshotTree(dir);
  await opened.store.put('inbox', 'segment-00000001', { envelopes: ['second'] });
  const after = await snapshotTree(dir), changed = Object.keys(after).filter((p) => before[p] !== after[p]);
  assert.equal(changed.length, 1, 'exactly one new file and no other byte rewritten (session.rec and the first segment untouched)');
  assert.match(changed[0], /inbox[\\/][0-9a-f]{64}\.rec$/, 'its name is an HMAC, never the record id');
  await opened.store.put('inbox', 'segment-00000001', { envelopes: ['second', 'third'] });
  assert.equal((await readdir(join(dir, 'inbox'))).length, 2, 'a re-put replaces its own file in place');
  opened.store.close();
  const reopened = await openDeviceStore(dataDir, secretStore);
  assert.deepEqual(reopened.store.get('inbox', 'segment-00000001'), { envelopes: ['second', 'third'] });
  assert.deepEqual(reopened.store.get('inbox', 'segment-00000000'), fixture().inbox[1]);
  reopened.store.close();
  const [a, b] = (await readdir(join(dir, 'inbox'))).sort();
  await writeFile(join(dir, 'inbox', a), await readFile(join(dir, 'inbox', b)));
  assert.deepEqual(await openDeviceStore(dataDir, secretStore), { ok: false, reason: 'store-unreadable', recoverable: false },
    'a record file copied under another record\'s name is refused, not decrypted');
});
test('restart restores the linked-device protocol/session/profile state and attachment from encrypted storage', async (t) => {
  const { dataDir, secretStore } = await seeded(t);
  const reopened = await openDeviceStore(dataDir, secretStore);
  assert.equal(reopened.ok, true);
  for (const [ns, [id, value]] of Object.entries(fixture())) assert.deepEqual(reopened.store.get(ns, id), value, ns);
  assert.deepEqual(await reopened.store.getAttachment('att-1'), attachment);
  assert.equal(reopened.store.get('session', 'unknown-peer'), undefined);
  assert.equal(await reopened.store.getAttachment('unknown'), undefined);
});
test('scanning the database, journals and attachment files reveals no fixture plaintext or key material', async (t) => {
  const { dataDir, spy } = await seeded(t);
  assert.equal(spy.wrappedKeys.length, 1, 'exactly one database key was generated and wrapped');
  const files = await filesUnder(dataDir);
  assert.ok(files.length >= 5, 'the scan saw the key blob, three namespace files and the attachment');
  assert.deepEqual(await scanForSecrets(dataDir, [...canaries, ...keyNeedles(spy), 'att-1', 'peer-1.1', 'segment-00000000', 'identityKeyPair']), []);
  assert.deepEqual(files.filter((f) => f.path.endsWith('.tmp')), [], 'no write-ahead/temp residue after completed writes');
});
test('a crash-interrupted write leaves only ciphertext, and the next open cleans it up', async (t) => {
  const { dataDir, secretStore, spy } = await seeded(t);
  const before = await filesUnder(join(dataDir, storeDirName));
  const sample = before.find((f) => f.path.endsWith('session.rec'));
  const stale = join(dataDir, storeDirName, 'session.rec.deadbeef.tmp');
  await writeFile(stale, sample.bytes);
  assert.deepEqual(await scanForSecrets(dataDir, [...canaries, ...keyNeedles(spy)]), []);
  const reopened = await openDeviceStore(dataDir, secretStore);
  assert.equal(reopened.ok, true);
  assert.deepEqual((await readdir(join(dataDir, storeDirName))).filter((n) => n.endsWith('.tmp')), []);
});
test('records are bound to their namespace: a swapped file is refused, not decrypted', async (t) => {
  const { dataDir, secretStore } = await seeded(t);
  const dir = join(dataDir, storeDirName);
  await writeFile(join(dir, 'profile.rec'), await readFile(join(dir, 'session.rec')));
  assert.deepEqual(await openDeviceStore(dataDir, secretStore), { ok: false, reason: 'store-unreadable', recoverable: false });
});

/**
 * The fail-closed contract: a typed recoverable result, no file or byte written (so no plaintext or file-key
 * fallback), no new database key generated, and the SAME open succeeding once the secret store is usable again
 * (recoverability is the retry succeeding, not a flag).
 */
async function assertFailsClosed(dataDir, secretStore, spy, { reason, heal }) {
  const before = await snapshotTree(dataDir), listing = (await readdir(dataDir, { recursive: true })).sort(), wraps = spy.wrapCalls;
  assert.deepEqual(await openDeviceStore(dataDir, secretStore), { ok: false, reason, recoverable: true });
  assert.deepEqual((await readdir(dataDir, { recursive: true })).sort(), listing, 'no file or directory was created');
  assert.deepEqual(await snapshotTree(dataDir), before, 'no byte changed: no plaintext or file-key fallback');
  assert.equal(spy.wrapCalls, wraps, 'no new database key was generated or wrapped');
  heal();
  const retried = await openDeviceStore(dataDir, secretStore);
  assert.equal(retried.ok, true, 'the same open succeeds once the secret store is usable again');
  return retried.store;
}
for (const [state, reason] of [['missing', 'secret-store-missing'], ['locked', 'secret-store-locked'], ['unavailable', 'secret-store-unavailable']]) {
  test(`state=${state}: the OS secret store fails closed on a fresh install: recoverable, nothing written`, async (t) => {
    const dataDir = await scratch(t), { store, spy } = fakeSecretStore(state);
    await assertFailsClosed(dataDir, store, spy, { reason, heal: () => { spy.availability = 'available'; } });
  });
  test(`state=${state}: the OS secret store fails closed on an existing linked store: recoverable, nothing written, state intact`, async (t) => {
    const { dataDir, secretStore, spy } = await seeded(t);
    spy.availability = state;
    const store = await assertFailsClosed(dataDir, secretStore, spy, { reason, heal: () => { spy.availability = 'available'; } });
    assert.deepEqual(store.get('profile', 'self'), fixture().profile[1]);
  });
}
test('a keychain that refuses to unwrap the stored key fails closed as locked (decrypt failure, distinct from a lost blob)', async (t) => {
  const { dataDir, secretStore, spy } = await seeded(t);
  spy.lockedUnwrap = true;
  const store = await assertFailsClosed(dataDir, secretStore, spy, { reason: 'secret-store-locked', heal: () => { spy.lockedUnwrap = false; } });
  assert.deepEqual(store.get('session', 'peer-1.1'), fixture().session[1]);
});
test('a secret store that refuses to wrap a new key on a fresh install fails closed and writes nothing', async (t) => {
  const dataDir = await scratch(t), { store, spy } = fakeSecretStore();
  spy.refuseWrap = true;
  assert.deepEqual(await openDeviceStore(dataDir, store), { ok: false, reason: 'secret-store-locked', recoverable: true });
  assert.deepEqual(await readdir(dataDir), []); assert.deepEqual(spy.wrappedKeys, []);
  spy.refuseWrap = false;
  assert.equal((await openDeviceStore(dataDir, store)).ok, true);
});
test('Linux basic_text through the production adapter fails closed: no file-key fallback is created', async (t) => {
  const dataDir = await scratch(t), safe = fakeSafeStorage({ backend: 'basic_text' });
  assert.deepEqual(await openDeviceStore(dataDir, electronSecretStore(safe, 'linux')),
    { ok: false, reason: 'secret-store-unavailable', recoverable: true });
  assert.deepEqual(await readdir(dataDir), []); assert.equal(safe.calls.encrypt, 0);
  const real = await openDeviceStore(dataDir, electronSecretStore(fakeSafeStorage({ backend: 'gnome_libsecret' }), 'linux'));
  assert.equal(real.ok, true);
});
test('a lost key blob with existing encrypted data fails closed: no new key replaces it and nothing is written', async (t) => {
  const { dataDir, secretStore, spy } = await seeded(t);
  await rm(join(dataDir, storeDirName, 'key.wrapped'));
  const before = await snapshotTree(dataDir);
  assert.deepEqual(await openDeviceStore(dataDir, secretStore), { ok: false, reason: 'key-blob-missing', recoverable: true });
  assert.deepEqual(await snapshotTree(dataDir), before);
  assert.equal(spy.wrapCalls, 1, 'only the original key was ever wrapped');
});
test('close() with writes still queued refuses them: nothing is sealed under the zeroed key and stored state survives', async (t) => {
  const { dataDir, secretStore } = await seeded(t);
  const opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true);
  const pending = [opened.store.put('profile', 'self', { displayName: 'late' }), opened.store.putAttachment('att-1', Buffer.from('late'))];
  opened.store.close();
  for (const write of pending) await assert.rejects(write, (error) => error.message === 'device store refused');
  const reopened = await openDeviceStore(dataDir, secretStore);
  assert.equal(reopened.ok, true, 'the store still opens: no record was written under an all-zero key');
  assert.deepEqual(reopened.store.get('profile', 'self'), fixture().profile[1]);
  assert.deepEqual(await reopened.store.getAttachment('att-1'), attachment);
});
test('a fresh install whose key blob write fails stays recoverable: the retry mints a key instead of reporting it lost', async (t) => {
  const dataDir = await scratch(t), { store, spy } = fakeSecretStore();
  let breakWrite = true;
  const flaky = { ...store, wrapKey: async (key) => { const wrapped = await store.wrapKey(key); return breakWrite ? 42 : wrapped; } };
  assert.deepEqual(await openDeviceStore(dataDir, flaky), { ok: false, reason: 'store-unreadable', recoverable: true });
  breakWrite = false;
  const retried = await openDeviceStore(dataDir, flaky);
  assert.equal(retried.ok, true, 'no encrypted data existed, so the failed first open left nothing that blocks the retry');
  assert.equal(spy.wrapCalls, 2);
});
test('opening, writing and failing log nothing', async (t) => {
  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, method, (...args) => logged.push(args));
  const { dataDir, secretStore, spy } = await seeded(t);
  spy.lockedUnwrap = true; await openDeviceStore(dataDir, secretStore);
  spy.lockedUnwrap = false; const reopened = await openDeviceStore(dataDir, secretStore);
  await assert.rejects(reopened.store.put('contacts', 'x', {}), (error) => error.message === 'device store refused');
  reopened.store.close();
  assert.throws(() => reopened.store.get('profile', 'self'), (error) => error.message === 'device store refused');
  assert.deepEqual(logged, []);
});
test('an unlinked installation persists no recovery key and the store code reaches no network', async () => {
  const sources = await Promise.all(['device-store.js', 'secret-store.js'].map((f) => readFile(new URL(`../dist/main/${f}`, import.meta.url), 'utf8')));
  const recovery = /recovery|backup[-_ ]?key|regist/i, network = /node:(https?|net|tls|dgram|http2)\b|from ['"]electron['"]|\bnet\.request\b|https?:\/\//;
  assert.match('const recoveryKey = 1', recovery, 'canary: the recovery scan flags a recovery-key surface');
  assert.match("import https from 'node:https'", network, 'canary: the network scan flags an https import');
  for (const source of sources) { assert.doesNotMatch(source, recovery); assert.doesNotMatch(source, network); }
});
