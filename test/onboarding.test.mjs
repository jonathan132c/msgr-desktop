// MSGR-12.13-DESKTOP (main process): the onboarding service over a REAL encrypted device store (openDeviceStore with the
// controlled OS-secret-store fake), its applied initial state written by the production merge (sync.ts mergeSnapshot over
// the retained MSGR-7.4-IOS vector, decoded by the production codec), and the production username client (onboarding-ports.ts)
// over a fake https sender that answers as msgr-server's MSGR-2.1 username routes do. A relaunch is a store close + reopen and
// a fresh service. Asserted: every route cell, availability both ways, the claim / completion record and its fail-closed
// reading, nothing sent except through the injected client, no profile or address-book path, and nothing in the clear at rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDeviceStore } from '../dist/main/device-store.js';
import { createOnboarding, nicknamePattern, onboardingFormat, onboardingNamespace, onboardingRecordId, onboardingRoute } from '../dist/main/onboarding.js';
import { confirmPath, httpsUsernames, reservePath } from '../dist/main/onboarding-ports.js';
import { decodeLinkedState } from '../dist/main/sync-codec.js';
import { linkedStateRecordId, mergeSnapshot, syncNamespace } from '../dist/main/sync.js';
import { fakeSecretStore, scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { vector } from './fixtures/sync/phone.mjs';
import { usernameStub } from './fixtures/onboarding/onboarding-ui.mjs';

const T = 1800000900000;
const scratch = async (t) => { const dir = await mkdtemp(join(tmpdir(), 'msgr-onboarding-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
/** The retained producer snapshot, as the phone sent it (settings.username 'phone.42') or with its optional username omitted. */
const snapshotBytes =({ username = true } = {}) => {
  const doc = JSON.parse(vector.snapshot);
  if (!username) delete doc.settings.username;
  return Buffer.from(JSON.stringify(doc), 'utf8');
};
const apply = async (store, opts) => {
  const state = decodeLinkedState(snapshotBytes(opts));
  assert.ok(state, 'the production codec accepts the snapshot');
  await store.put(syncNamespace, linkedStateRecordId, mergeSnapshot(null, state, { timestamp: vector.timestamp, snapshotId: '0f0e0d0c-0b0a-4908-8706-050403020100' }));
};
async function launch(dataDir, secretStore, { client = usernameStub(), linked = true, now = T } = {}) {
  const opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true, 'the store opens');
  const link = { linked };
  const service = createOnboarding({ store: () => opened.store, linked: () => link.linked, usernames: () => client, now: () => now });
  return { store: opened.store, service, client, link, close: async () => { await service.settled(); opened.store.close(); } };
}

test('route: undecided before the initial state applied (and unlinked), onboarding without a synced username, done with one', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const a = await launch(dataDir, secretStore);
  try {
    assert.deepEqual(a.service.status(), { state: 'undecided', step: '' }, 'no applied state yet: "no username" is not known');
    await apply(a.store, { username: false });
    assert.deepEqual(a.service.status(), { state: 'onboarding', step: 'username' });
    a.link.linked = false;
    assert.deepEqual(a.service.status(), { state: 'undecided', step: '' }, 'unlinked: nothing to route');
    a.link.linked = true;
    await apply(a.store, { username: true });
    assert.deepEqual(a.service.status(), { state: 'done', step: '' }, 'the phone-synced settings.username (phone.42) skips onboarding');
    assert.deepEqual(onboardingRoute(null), { state: 'undecided', step: '' });
    assert.deepEqual(a.client.calls, [], 'routing sends nothing');
  } finally { await a.close(); }
});

test('availability is checked only through the injected client, both ways; the server\'s nickname rule is checked first', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const a = await launch(dataDir, secretStore, { client: usernameStub({ taken: ['rowan'] }) });
  try {
    await apply(a.store, { username: false });
    assert.deepEqual(await a.service.check('rowan'), { state: 'unavailable', username: '' });
    assert.deepEqual(await a.service.check('Mara'), { state: 'available', username: 'mara.42' }, 'lowercased as the server does');
    for (const bad of ['', 'ab', '1abc', 'a'.repeat(33), 'with space', 'émile', 'x'.repeat(200)]) {
      assert.deepEqual(await a.service.check(bad), { state: 'invalid', username: '' }, bad);
    }
    assert.deepEqual(a.client.calls, [{ op: 'reserve', nickname: 'rowan' }, { op: 'reserve', nickname: 'mara' }], 'an invalid nickname is never sent');
    assert.ok(nicknamePattern.test('_ok') && !nicknamePattern.test('9ok'));
  } finally { await a.close(); }
});

test('an unconfigured build or an unreachable server is offline; a reply off the server\'s shape is never trusted', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const opened = await openDeviceStore(dataDir, secretStore);
  t.after(() => opened.store.close());
  await apply(opened.store, { username: false });
  const none = createOnboarding({ store: () => opened.store, linked: () => true, usernames: () => null, now: () => T });
  assert.deepEqual(await none.check('mara'), { state: 'offline', username: '' });
  const broken = createOnboarding({ store: () => opened.store, linked: () => true, now: () => T,
    usernames: () => ({ reserve: async () => { throw new Error('network'); }, confirm: async () => 'confirmed' }) });
  assert.deepEqual(await broken.check('mara'), { state: 'offline', username: '' });
  for (const answer of [{ kind: 'reserved', username: 'other.42', token: 't' }, { kind: 'reserved', username: 'mara', token: 't' },
    { kind: 'reserved', username: 'mara.42', token: 'bad token' }]) {
    const lying = createOnboarding({ store: () => opened.store, linked: () => true, now: () => T, usernames: () => ({ reserve: async () => answer, confirm: async () => 'confirmed' }) });
    assert.deepEqual(await lying.check('mara'), { state: 'offline', username: '' }, JSON.stringify(answer));
    await assert.rejects(lying.claim('mara.42'), /onboarding refused/, 'nothing was reserved, so nothing can be claimed');
  }
});

test('claim confirms exactly the newest reservation; anything else is refused whole and sends nothing', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const a = await launch(dataDir, secretStore);
  try {
    await apply(a.store, { username: false });
    await assert.rejects(a.service.claim('mara.42'), /onboarding refused/, 'no check yet');
    // An older check that answers AFTER a newer one never replaces the newer reservation.
    a.client.hold = true;
    const older = a.service.check('mara'), newer = a.service.check('marabel');
    a.client.parked[1].release(); assert.deepEqual(await newer, { state: 'available', username: 'marabel.42' });
    a.client.parked[0].release(); assert.deepEqual(await older, { state: 'available', username: 'mara.42' });
    a.client.hold = false;
    await assert.rejects(a.service.claim('mara.42'), /onboarding refused/, 'the stale reservation is not the one to claim');
    await assert.rejects(a.service.claim('marabel.43'), /onboarding refused/, 'a forged discriminator');
    assert.equal(a.client.calls.filter((c) => c.op === 'confirm').length, 0);
    assert.equal(await a.service.claim('marabel.42'), 'claimed');
    assert.deepEqual(a.client.calls.at(-1), { op: 'confirm', token: 'token-2' });
    assert.deepEqual(a.store.get(onboardingNamespace, onboardingRecordId), { format: onboardingFormat, username: 'marabel.42', claimedAt: T, completedAt: null });
    assert.deepEqual(a.service.status(), { state: 'onboarding', step: 'profile' }, 'claimed: onboarding resumes at profile setup');
    await assert.rejects(a.service.check('other'), /onboarding refused/, 'no further reservations once a username is claimed');
    await assert.rejects(a.service.claim('marabel.42'), /onboarding refused/, 'claimed once');
  } finally { await a.close(); }
});

test('an expired or unreachable confirm writes nothing; expired drops the reservation', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const a = await launch(dataDir, secretStore);
  try {
    await apply(a.store, { username: false });
    await a.service.check('mara');
    a.client.confirmAnswer = 'offline';
    assert.equal(await a.service.claim('mara.42'), 'offline');
    a.client.confirmAnswer = 'expired';
    assert.equal(await a.service.claim('mara.42'), 'expired');
    await assert.rejects(a.service.claim('mara.42'), /onboarding refused/, 'an expired reservation is gone');
    assert.equal(a.store.get(onboardingNamespace, onboardingRecordId), undefined);
    assert.deepEqual(a.service.status(), { state: 'onboarding', step: 'username' });
  } finally { await a.close(); }
});

test('complete needs a claimed username; skipping both steps finishes with ONLY the username, and a relaunch goes straight to done', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const a = await launch(dataDir, secretStore);
  try {
    await apply(a.store, { username: false });
    assert.equal(await a.service.complete(), false, 'never finished without a username');
    assert.equal(a.store.get(onboardingNamespace, onboardingRecordId), undefined);
    await a.service.check('rowan'); assert.equal(await a.service.claim('rowan.42'), 'claimed');
    assert.equal(await a.service.complete(), true);
    assert.deepEqual(a.store.get(onboardingNamespace, onboardingRecordId), { format: onboardingFormat, username: 'rowan.42', claimedAt: T, completedAt: T },
      'the record holds the username and two stamps, nothing else (no profile field, no contact)');
    assert.equal(await a.service.complete(), true, 'idempotent');
    assert.deepEqual(a.client.calls.map((c) => c.op), ['reserve', 'confirm'], 'one reservation and one confirm left this computer, nothing else');
  } finally { await a.close(); }
  // Relaunch: a fresh service over the reopened store. The record alone decides: the synced settings still carry no username.
  const b = await launch(dataDir, secretStore);
  try {
    assert.deepEqual(b.service.status(), { state: 'done', step: '' });
  } finally { await b.close(); }
  // Even before this launch's initial state applied (a store with only the record), the main screen comes first.
  const fresh = await scratch(t);
  const c = await launch(fresh, fakeSecretStore().store);
  try {
    await c.store.put(onboardingNamespace, onboardingRecordId, { format: onboardingFormat, username: 'rowan.42', claimedAt: T, completedAt: T });
    assert.deepEqual(c.service.status(), { state: 'done', step: '' });
  } finally { await c.close(); }
  assert.deepEqual(await scanForSecrets(dataDir, ['rowan.42', onboardingFormat]), [], 'the record is ciphertext at rest');
});

test('an off-schema record fails closed: onboarding at the username step, never overwritten', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const a = await launch(dataDir, secretStore);
  try {
    await apply(a.store, { username: false });
    for (const bad of [{ format: onboardingFormat, username: 'rowan.42', claimedAt: T }, { format: 'msgr-onboarding/2', username: 'rowan.42', claimedAt: T, completedAt: T },
      { format: onboardingFormat, username: 'rowan', claimedAt: T, completedAt: T }, { format: onboardingFormat, username: 'rowan.42', claimedAt: T, completedAt: T - 1 },
      { format: onboardingFormat, username: 'rowan.42', claimedAt: T, completedAt: T, extra: 1 }, 'done']) {
      await a.store.put(onboardingNamespace, onboardingRecordId, bad);
      assert.deepEqual(a.service.status(), { state: 'onboarding', step: 'username' }, JSON.stringify(bad));
      assert.equal(await a.service.complete(), false);
      await a.service.check('rowan');
      await assert.rejects(a.service.claim('rowan.42'), /onboarding refused/);
      assert.deepEqual(a.store.get(onboardingNamespace, onboardingRecordId), bad, 'never overwritten');
    }
    assert.equal(a.client.calls.filter((c) => c.op === 'confirm').length, 0, 'nothing confirmed over an unreadable record');
  } finally { await a.close(); }
});

test('a reservation never outlives its store: a relinked store cannot claim the old account\'s reservation', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const a = await launch(dataDir, secretStore);
  const other = await scratch(t), { store: otherSecret } = fakeSecretStore();
  const reopened = await openDeviceStore(other, otherSecret);
  try {
    await apply(a.store, { username: false }); await apply(reopened.store, { username: false });
    let current = a.store;
    const service = createOnboarding({ store: () => current, linked: () => true, usernames: () => a.client, now: () => T });
    await service.check('mara');
    current = reopened.store;
    await assert.rejects(service.claim('mara.42'), /onboarding refused/);
  } finally { await a.close(); reopened.store.close(); }
});

test('ports: the production client speaks msgr-server\'s reserve/confirm routes with device auth and maps every answer', async () => {
  const sent = [], answers = [];
  const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });
  const send = async (method, path, auth, body) => { sent.push({ method, path, user: auth.username, body }); const a = answers.shift(); if (a instanceof Error) throw a; return a; };
  const auth = { username: 'aci.2', password: 'pw' };
  const client = httpsUsernames(send, () => auth);
  answers.push(json(200, { username: 'rowan.42', reservationToken: 'tok_-1' }));
  assert.deepEqual(await client.reserve('rowan'), { kind: 'reserved', username: 'rowan.42', token: 'tok_-1' });
  assert.deepEqual(sent[0], { method: 'PUT', path: reservePath, user: 'aci.2', body: '{"nickname":"rowan"}' });
  const cases = [[json(409, { error: { code: 'DISCRIMINATORS_EXHAUSTED' } }), 'unavailable'], [json(422, { error: { code: 'NICKNAME_RESERVED' } }), 'unavailable'],
    [json(422, { error: { code: 'INVALID_NICKNAME' } }), 'invalid'], [json(422, { error: { code: 'OTHER' } }), 'offline'], [json(500, {}), 'offline'],
    [json(200, { username: 'rowan.42' }), 'offline'], [json(200, { username: 'rowan.42', reservationToken: 't', extra: 1 }), 'offline'],
    [{ status: 200, body: new Uint8Array(Buffer.from('not json')) }, 'offline'], [new Error('network'), 'offline']];
  for (const [answer, kind] of cases) { answers.push(answer); assert.equal((await client.reserve('rowan')).kind, kind, JSON.stringify(kind)); }
  for (const [answer, result] of [[{ status: 204, body: new Uint8Array() }, 'confirmed'], [json(410, {}), 'expired'], [json(401, {}), 'offline'], [new Error('x'), 'offline']]) {
    answers.push(answer); assert.equal(await client.confirm('tok'), result);
  }
  assert.deepEqual(sent.at(-1), { method: 'PUT', path: confirmPath, user: 'aci.2', body: '{"reservationToken":"tok"}' });
  const unlinked = httpsUsernames(async () => { throw new Error('must not send'); }, () => null);
  assert.deepEqual(await unlinked.reserve('rowan'), { kind: 'offline' }); assert.equal(await unlinked.confirm('t'), 'offline');
});
