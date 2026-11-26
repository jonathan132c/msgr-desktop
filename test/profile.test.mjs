// MSGR-15.18-DESKTOP AC1 / AC2 (service level) / AC4 / AC5 through the production paths: a contact's profileKey arrives inside a
// real libsignal-encrypted text over the production receive path (messages.ts), the phone's own-device sentSync over the
// production account-sync path, GET /v1/profile/<aci> goes over the production device-auth client to a fake relay, the avatar over
// the production signed GET to a fake object store, the ciphertexts are opened by THE codec and the avatar decoded by the media
// worker's own code (fixtures/profile/harness.mjs). "Without a restart" is measured as STATE CHANGE in the same running services:
// chats.status and messages.open revisions move and the same instances answer the new name; nothing is relaunched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { createProfiles, maxCachedPictures, profileNamespace, profileRecordId, readProfile } from '../dist/main/profile.js';
import { profileBoundary } from '../dist/main/profile-boundary.js';
import { httpsProfiles } from '../dist/main/profile-ports.js';
import { linkedDeviceNamespace, linkedDeviceRecordId, readLinkedDevice } from '../dist/main/identity-adapter.js';
import { linkNative } from '../dist/main/link-native.js';
import { createMediaProtection } from '../dist/main/media-protection.js';
import { readApplied } from '../dist/main/sync.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { events } from './fixtures/account-sync/phone.mjs';
import { alice, bob } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { avatarJpeg, capturedBytes, profileFixture, publishedProfile } from './fixtures/profile/harness.mjs';
import { chunkSnapshot } from './fixtures/sync/phone.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const ALICE = 'Alice Liddell', MARA = 'Mara Lindqvist', ABOUT = 'Out walking 🙂';
const newKey = Buffer.alloc(32, 0x5a);
const revisionOf = async (f) => (await f.call('chats.status')).revision;
const openRevision = async (f, ref) => (await f.call('messages.open', { chatRef: ref, messageRef: '' })).revision;
const rowTitles = async (f) => { const s = await f.call('chats.status'), out = []; for (let index = 0; index < s.rows; index++) out.push((await f.call('chats.list', { index })).title); return out; };

/** Alice (paired) sends one text carrying `key` as its profileKey, over the production receive path. */
async function aliceSends(f, body, key) {
  const a1 = f.device(alice, 1);
  if (!a1.hasSession(f.me())) await f.pairWith(a1);
  await f.deliver([await f.frame(a1, textDoc(f.h.clock.now++, body, key ? { profileKey: key.toString('base64') } : {}))]);
}

test('MSGR-15.18 AC1 a contact\'s profileKey in an incoming text resolves GET /v1/profile/{aci}; the name shows in the chat list and header without a restart', async () => {
  const f = await profileFixture();
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, about: ABOUT, avatar: avatarJpeg() }));
    const ref = await f.ref(ALICE), before = await revisionOf(f), openBefore = await openRevision(f, ref);
    assert.deepEqual(f.profileGets(), [], 'nothing is fetched before a key arrives');
    const held = f.holdProfile(alice), received = aliceSends(f, 'hello with my profile', newKey);
    await within(held.entered, 'contact profile GET entered', 60000);
    await within(f.messages.settled(), 'the text applied before the profile reply', 60000);
    const afterText = await revisionOf(f), openAfterText = await openRevision(f, ref), syncBefore = (await f.call('sync.status')).revision;
    assert.ok((await rowTitles(f)).includes(ALICE), 'the received text alone did not rename the chat');
    held.release(); await received;
    assert.deepEqual(f.profileGets(), [{ method: 'GET', path: `/v1/profile/${alice}`, username: `${f.h.ctx.aci}.${f.h.ctx.deviceId}` }], 'exactly one GET with device auth');
    assert.notEqual(await revisionOf(f), before, 'chats.status revision moved: the polling list re-fetches');
    assert.notEqual(await openRevision(f, ref), openBefore, 'messages.open revision moved: the open chat re-renders');
    assert.notEqual(await revisionOf(f), afterText, 'the profile itself moved the list revision, after the text was recorded');
    assert.notEqual(await openRevision(f, ref), openAfterText, 'the profile itself moved the open revision, with no further message');
    assert.notEqual((await f.call('sync.status')).revision, syncBefore, 'the summary refreshes its resolved names too');
    assert.ok((await f.call('sync.conversations')).rows.some((r) => r.title === MARA));
    assert.ok((await rowTitles(f)).includes(MARA), 'the chat list row now reads the decrypted profile name');
    const view = await f.call('profiles.view', { ref, index: -1 });
    assert.equal(view.name, MARA, 'the header / details name'); assert.equal(view.about, ABOUT);
    assert.equal(view.state, 'ready'); assert.ok(view.width > 0 && view.height > 0); assert.equal(view.rgba.length > 0, true, 'the decoded picture');
    assert.equal(f.avatarCalls.length, 1); assert.equal(f.avatarCalls[0].method, 'GET');
    assert.equal(Object.keys(f.avatarCalls[0].headers).some((h) => /authorization|cookie/i.test(h)), false, 'the signed avatar GET carries no credential');
    // The same profile again (same updatedAt): no change, no second avatar download, the profile revision stays (the list's own
    // revision moves for the new message's time and unread count, not for the profile).
    const steady = f.profiles.revision();
    await aliceSends(f, 'same profile', newKey);
    assert.equal(f.profiles.revision(), steady, 'an unchanged profile does not move the profile revision');
    assert.equal(f.avatarCalls.length, 1, 'an unchanged profile keeps its picture (no re-download)');
    const stableList = await revisionOf(f), stableOpen = await openRevision(f, ref), stableDetails = await f.call('profiles.view', { ref, index: -1 });
    await f.profiles.learned(alice, newKey);
    assert.equal(await revisionOf(f), stableList, 'an unchanged resolve keeps the list revision');
    assert.equal(await openRevision(f, ref), stableOpen, 'an unchanged resolve keeps the transcript revision');
    assert.deepEqual(await f.call('profiles.view', { ref, index: -1 }), stableDetails, 'unchanged details are stable');
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC1 a malformed profileKey never costs the text and fetches nothing', async () => {
  const f = await profileFixture();
  try {
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now++, 'short key', { profileKey: 'EREREQ==' }))]);
    assert.ok((await f.transcript(ALICE)).some((r) => r.text === 'short key'), 'the text is kept');
    assert.deepEqual(f.profileGets(), []);
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC2 a wrong version byte, a truncated value and a flipped tag each fail as one error and leave the previous name in place', async () => {
  const f = await profileFixture();
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, updatedAt: 'v1' }));
    await aliceSends(f, 'first', newKey);
    const good = f.profiles.revision();
    assert.ok((await rowTitles(f)).includes(MARA));
    const tampered = [['version', (b) => { b[0] = 0x02; return b; }], ['truncated', (b) => b.subarray(0, b.length - 4)], ['tag', (b) => { b[b.length - 1] ^= 1; return b; }]];
    let n = 2;
    for (const [what, change] of tampered) {
      const next = publishedProfile(newKey, { name: 'Someone Else', updatedAt: `v${n++}` });
      next.nameCiphertext = change(Buffer.from(next.nameCiphertext, 'base64')).toString('base64');
      f.published.set(alice, next);
      const refusals = f.profiles.refusals().decrypt;
      await aliceSends(f, `after ${what}`, newKey);
      assert.equal(f.profiles.refusals().decrypt, refusals + 1, `${what}: one codec error`);
      assert.ok((await rowTitles(f)).includes(MARA), `${what}: the previous name stays`);
      assert.equal(f.profiles.revision(), good, `${what}: nothing shown changed`);
    }
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC4 own-profile content from the phone fetches GET /v1/profile/{own aci} with the account key; list, header and details refresh without a restart', async () => {
  const f = await profileFixture();
  try {
    const own = f.h.ctx.aci, key = f.h.ctx.profileKey();
    f.published.set(own, publishedProfile(key, { name: 'Rowan Hale', about: 'At the desk', updatedAt: 'own-1' }));
    const note = await f.ref('Note to Self'), before = await revisionOf(f), detailsBefore = await f.call('profiles.view', { ref: note, index: -1 });
    assert.equal(detailsBefore.name, 'phone.42', 'no own profile yet: the fallback is the synced username');
    // The phone sent a text elsewhere: its sentSync carries the account's profileKey (content changed on another device).
    const held = f.holdProfile(own), received = f.h.phoneSends([events.text(alice, f.h.clock.now++, 'sent on the phone', { profileKey: key.toString('base64') })]);
    await within(held.entered, 'own profile GET entered', 60000);
    await within(f.h.sync.settled(), 'the own-device document applied before the profile reply', 60000);
    await within(f.h.account.settled(), 'the sentSync applied before the profile reply', 60000);
    const openBefore = await openRevision(f, note), afterText = await revisionOf(f);
    held.release(); await received;
    await f.settled('own refresh');
    assert.deepEqual(f.profileGets().map((g) => g.path), [`/v1/profile/${own}`], 'GET /v1/profile/{own aci}');
    const after = await f.call('profiles.view', { ref: note, index: -1 });
    assert.equal(after.name, 'Rowan Hale'); assert.equal(after.about, 'At the desk');
    assert.notEqual(await revisionOf(f), before, 'the chat list / header revision moved');
    assert.notEqual(await revisionOf(f), afterText, 'the own profile moved the list revision after the sentSync applied');
    assert.notEqual(await openRevision(f, note), openBefore, 'the own profile moved the open revision without another message');
    assert.notEqual(after.revision, detailsBefore.revision, 'the own details revision moved');
    assert.equal(f.profiles.revision(), 1, 'the profile revision moved once, for the decrypted change');
    // A later change on the phone: the next own sentSync refreshes again, in the same running services.
    f.published.set(own, publishedProfile(key, { name: 'Rowan H.', about: 'Away', updatedAt: 'own-2' }));
    await f.h.phoneSends([events.text(alice, f.h.clock.now++, 'again', { profileKey: key.toString('base64') })]);
    await f.settled('own refresh 2');
    assert.equal((await f.call('profiles.view', { ref: note, index: -1 })).name, 'Rowan H.');
    // Under a wrong key the profile fails closed and the previous name stays.
    f.published.set(own, publishedProfile(Buffer.alloc(32, 9), { name: 'Not mine', updatedAt: 'own-3' }));
    await f.h.phoneSends([events.text(alice, f.h.clock.now++, 'third', { profileKey: key.toString('base64') })]);
    await f.settled('own refresh 3');
    assert.equal((await f.call('profiles.view', { ref: note, index: -1 })).name, 'Rowan H.');
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC5 the relay sees only GET /v1/profile/{aci}, no plaintext name/about/avatar/profileKey leaves, nothing plaintext at rest, nothing logged', async (t) => {
  const f = await profileFixture(), control = await mkdtemp(join(tmpdir(), 'msgr-profile-control-'));
  const logged = [], streams = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, method, (...args) => logged.push(args));
  for (const stream of [process.stdout, process.stderr]) t.mock.method(stream, 'write', (chunk, ...args) => {
    streams.push(Buffer.from(chunk)); const callback = args.find((arg) => typeof arg === 'function'); if (callback) queueMicrotask(callback); return true;
  });
  try {
    const jpeg = avatarJpeg();
    f.published.set(alice, publishedProfile(newKey, { name: MARA, about: ABOUT, avatar: jpeg }));
    await aliceSends(f, 'with key', newKey);
    f.published.set(f.h.ctx.aci, publishedProfile(f.h.ctx.profileKey(), { name: 'Rowan Hale', updatedAt: 'own' }));
    await f.profiles.refreshOwn(); await f.settled('own');
    const profileRoutes = f.h.requests.filter((r) => r.path.includes('/profile'));
    assert.ok(profileRoutes.length >= 2);
    assert.ok(profileRoutes.every((r) => r.method === 'GET' && /^\/v1\/profile\/[0-9a-f-]{36}$/.test(r.path) && r.body === null), 'only GET /v1/profile/{aci}, no body, never a PUT');
    assert.equal(f.h.requests.some((r) => /discovery|lookup|contacts|directory/.test(r.path)), false, 'no contact discovery request: matches are phone-synced only');
    assert.ok(f.h.requests.every((r) => r.method === 'GET' && /^\/v1\/(profile\/[0-9a-f-]{36}|keys\/[0-9a-f-]{36}\/\d+|devices)$/.test(r.path)
      || r.method === 'PUT' && /^\/v1\/messages\/[0-9a-f-]{36}$/.test(r.path)), 'all relay requests match the existing encrypted-delivery routes or the one new profile GET');
    const keys = [newKey, f.h.ctx.profileKey()], avatar = jpeg.subarray(0, 64);
    const needles = [MARA, ABOUT, 'Rowan Hale', ...keys.flatMap((key) => [key, key.toString('base64'), key.toString('hex')]), avatar, avatar.toString('base64'), avatar.toString('hex')];
    const requests = [...f.h.requests, ...f.profileRequests, ...f.avatarCalls], egress = capturedBytes(requests);
    const scan = (bytes) => needles.filter((n) => bytes.includes(Buffer.isBuffer(n) ? n : Buffer.from(n)));
    // Plant canaries in real request fields, including bytes that JSON.stringify would turn into a numeric array.
    const canary = capturedBytes([...requests, { method: 'GET', path: `/v1/profile/${alice}`, headers: { 'x-canary': MARA }, body: Uint8Array.from(newKey) }]);
    assert.ok(scan(canary).includes(MARA), 'canary: header plaintext is found');
    assert.ok(scan(canary).includes(newKey), 'canary: a raw binary request body is found');
    assert.ok(capturedBytes([{ headers: { 'x-canary': 'Name "with quotes" \\ escape' } }]).includes(Buffer.from('Name "with quotes" \\ escape')), 'escaped header text is scanned literally');
    assert.deepEqual(scan(egress), [], 'no plaintext name, about, avatar or profileKey in any request or object-store call');
    await writeFile(join(control, 'plain.bin'), Buffer.concat([Buffer.from(MARA), newKey]));
    assert.equal((await scanForSecrets(control, [MARA, newKey])).length, 2, 'canary: the at-rest scanner finds planted bytes');
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, needles), [], 'no profile plaintext or key at rest (the record is sealed)');
    assert.equal(readProfile(f.h.store(), alice).name, MARA, 'the record exists, only sealed');
    assert.deepEqual(logged, [], 'nothing logs a name, key or picture');
    assert.deepEqual(scan(Buffer.concat(streams)), [], 'stdout and stderr contain no profile secret');
  } finally { await f.cleanup(); await rm(control, { recursive: true, force: true }); }
});

test('MSGR-15.18 AC2 an off-schema stored profile fails closed and is never overwritten or fetched', async () => {
  const f = await profileFixture();
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, avatar: avatarJpeg() }));
    await aliceSends(f, 'valid profile first', newKey);
    const id = profileRecordId(alice), saved = structuredClone(f.h.store().get(profileNamespace, id));
    saved.avatar.rgba = 'not base64';
    await f.h.store().put(profileNamespace, id, saved);
    const requests = f.profileGets().length;
    assert.equal(f.profiles.name(alice), null, 'a malformed picture makes the entire record unreadable, even on a name-only read');
    await f.profiles.learned(alice, newKey);
    assert.equal(f.profileGets().length, requests, 'no fetch can blindly overwrite an unreadable record');
    assert.deepEqual(f.h.store().get(profileNamespace, id), saved, 'the off-schema record remains untouched');
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC2 an offline refresh keeps the previous name and picture and a later receive retries', async () => {
  const f = await profileFixture();
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, avatar: avatarJpeg(), updatedAt: 'first' }));
    await aliceSends(f, 'valid profile first', newKey);
    const before = readProfile(f.h.store(), alice), revision = f.profiles.revision();
    f.h.network.down = true;
    await f.profiles.learned(alice, newKey);
    assert.deepEqual(readProfile(f.h.store(), alice), before, 'the previous name and picture stay offline');
    assert.equal(f.profiles.revision(), revision);
    f.h.network.down = false;
    f.published.set(alice, publishedProfile(newKey, { name: 'Mara Updated', updatedAt: 'second' }));
    await aliceSends(f, 'online again', newKey);
    assert.equal(f.profiles.name(alice), 'Mara Updated');
    assert.equal(f.profiles.picture(alice), null, 'the new profile removed its picture');
  } finally { await f.cleanup(); }
});

for (const trigger of ['snapshot', 'reconnect']) test(`MSGR-15.18 AC1 a ${trigger} refreshes an already resolved synced contact without another peer text`, async () => {
  const f = await profileFixture();
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, updatedAt: 'before' }));
    await aliceSends(f, 'initial profile key', newKey);
    const ref = await f.ref(MARA), before = await revisionOf(f), openBefore = await openRevision(f, ref);
    const gets = () => f.profileGets().filter((r) => r.path === `/v1/profile/${alice}`).length, fetched = gets();
    f.published.set(alice, publishedProfile(newKey, { name: 'Mara Updated', about: 'Updated elsewhere', updatedAt: 'after' }));
    if (trigger === 'snapshot') {
      const previous = readApplied(f.h.store());
      const state = { v: 1, contacts: previous.contacts, groups: [], conversations: [], settings: previous.settings };
      await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state)), { timestamp: previous.applied.timestamp + 1 })));
    } else {
      f.h.disconnect(); await f.h.reconnect();
    }
    await f.settled(`${trigger} profile refresh completed`);
    assert.equal(gets(), fetched + 1, 'the already cached contact was fetched again');
    assert.equal(f.profiles.name(alice), 'Mara Updated', 'the stored message-learned key still opens it, ahead of the snapshot key');
    assert.ok((await rowTitles(f)).includes('Mara Updated'));
    assert.notEqual(await revisionOf(f), before, 'the same running list refreshes');
    assert.notEqual(await openRevision(f, ref), openBefore, 'the same open chat refreshes');
    assert.equal((await f.call('profiles.view', { ref, index: -1 })).about, 'Updated elsewhere');
  } finally { await f.cleanup(); }
});

for (const field of ['about', 'avatar', 'JPEG decode']) test(`MSGR-15.18 AC2 a failed ${field} keeps the complete previous profile and its revision`, async () => {
  const f = await profileFixture();
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, about: ABOUT, avatar: avatarJpeg(), updatedAt: 'usable' }));
    await aliceSends(f, 'before profile failure', newKey);
    const before = readProfile(f.h.store(), alice), revision = f.profiles.revision();
    const broken = publishedProfile(newKey, { name: 'Changed Name', about: 'Changed about', updatedAt: 'refused',
      avatar: field === 'JPEG decode' ? Buffer.from('ffd8ffe000104a464946', 'hex') : avatarJpeg() });
    if (field === 'about') {
      const bytes = Buffer.from(broken.aboutCiphertext, 'base64'); bytes[bytes.length - 1] ^= 1;
      broken.aboutCiphertext = bytes.toString('base64');
    } else if (field === 'avatar') broken.avatar[broken.avatar.length - 1] ^= 1;
    f.published.set(alice, broken);
    const refusal = field === 'JPEG decode' ? 'unavailable' : 'decrypt', refusedBefore = f.profiles.refusals()[refusal];
    await aliceSends(f, 'after profile failure', newKey);
    assert.deepEqual(readProfile(f.h.store(), alice), before, 'no partial name, about, picture or version is applied');
    assert.equal(f.profiles.revision(), revision);
    assert.equal(f.profiles.refusals()[refusal], refusedBefore + 1, 'one payload-free refusal');
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC1 coalesced profile work uses the newest received key and every caller waits for that resolve', async () => {
  const f = await profileFixture(), oldKey = Buffer.alloc(32, 0x33);
  let held;
  try {
    f.published.set(bob, publishedProfile(newKey, { name: 'Bob Profile' }));
    f.published.set(alice, publishedProfile(newKey, { name: MARA, about: ABOUT }));
    // Bob holds the profile queue, as a slow relay does. Two keys for Alice then arrive before her job starts.
    held = f.holdProfile(bob);
    const first = f.profiles.learned(bob, newKey);
    await within(held.entered, 'another profile holds the queue');
    const older = f.profiles.learned(alice, oldKey), newer = f.profiles.learned(alice, newKey);
    held.release();
    await within(newer, 'the latest coalesced key resolved');
    assert.equal(f.profiles.name(alice), MARA, 'the caller waits for the newest key to open the profile');
    await within(Promise.all([first, older, f.profiles.settled()]), 'all coalesced callers drained');
    assert.equal(f.profileGets().filter((r) => r.path === `/v1/profile/${alice}`).length, 1, 'pending triggers coalesce to one GET');
    assert.equal(f.profiles.refusals().decrypt, 0, 'the stale queued key was replaced');
    assert.deepEqual(readProfile(f.h.store(), alice).key, newKey, 'only the latest key was persisted');
    assert.ok(newKey.every((b) => b === 0x5a) && oldKey.every((b) => b === 0x33), 'the service owns its copies of both inputs');
  } finally { held?.release(); await f.cleanup(); }
});

test('MSGR-15.18 AC1 a received key runs ahead of a passive refreshKnown sweep still waiting on the queue', async () => {
  const f = await profileFixture(), carol = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
  let held;
  try {
    f.published.set(bob, publishedProfile(newKey, { name: 'Bob Profile' }));
    f.published.set(carol, publishedProfile(newKey, { name: 'Carol Profile' }));
    held = f.holdProfile(bob);
    const blocker = f.profiles.learned(bob, newKey);
    await within(held.entered, 'another profile holds the queue');
    // The sweep is queued FIRST (as a reconnect or snapshot does), then a new message brings Carol's key.
    const sweep = f.profiles.refreshKnown(), received = f.profiles.learned(carol, newKey);
    held.release();
    await within(Promise.all([blocker, sweep, received, f.profiles.settled()]), 'all profile work drained', 60000);
    const order = f.profileGets().map((g) => g.path);
    const passive = readApplied(f.h.store()).contacts.filter((c) => c.profileKey && c.aci !== bob).map((c) => `/v1/profile/${c.aci}`);
    assert.ok(passive.length > 0 && passive.every((p) => order.includes(p)), 'the sweep fetched the synced keyed contacts');
    assert.ok(order.indexOf(`/v1/profile/${carol}`) < Math.min(...passive.map((p) => order.indexOf(p))), 'the received key was fetched before the sweep');
    assert.equal(f.profiles.name(carol), 'Carol Profile');
  } finally { held?.release(); await f.cleanup(); }
});

test('MSGR-15.18 a picture pass over more than maxCachedPictures people keeps hitting the cached pictures on every lap', () => {
  const records = new Map(), people = 200, id = (i) => `${i.toString(16).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
  let reads = 0;
  for (let i = 0; i < people; i++) records.set(profileRecordId(id(i)), { format: 'msgr-profile/1', key: Buffer.alloc(32, 1).toString('base64'), updatedAt: 'v1',
    name: `Person ${i}`, about: null, avatar: { width: 1, height: 1, rgba: Buffer.from([i, 1, 2, 255]).toString('base64') } });
  const store = { get: (ns, recordId) => { if (ns !== profileNamespace) return undefined; reads++; return records.get(recordId); },
    put: async () => {}, ids: () => [...records.keys()], version: (ns) => (ns === profileNamespace ? 1 : 0) };
  const profiles = createProfiles({ store: () => store, context: () => ({ state: 'unlinked' }), client: () => null, transfer: () => null, decode: async () => null });
  try {
    const lap = () => { for (let i = 0; i < people; i++) assert.equal(profiles.picture(id(i)).rgba[0], i, 'each person answers their own pixels'); };
    lap();
    assert.equal(reads, people, 'the first lap validates every record once');
    reads = 0; lap();
    assert.equal(reads, people - maxCachedPictures, 'the second lap hits every cached picture; only the uncached remainder is read again');
    reads = 0; lap();
    assert.equal(reads, people - maxCachedPictures, 'and so does every later lap');
  } finally { profiles.stop(); }
});

for (const trigger of ['snapshot', 'reconnect']) test(`MSGR-15.18 AC1 a ${trigger} cannot replace a pending received profileKey with the older stored key`, async () => {
  const f = await profileFixture(), oldKey = Buffer.alloc(32, 0x33);
  let held;
  try {
    f.published.set(alice, publishedProfile(oldKey, { name: 'Previous profile', updatedAt: 'old' }));
    await aliceSends(f, 'old key', oldKey);
    f.published.set(alice, publishedProfile(newKey, { name: MARA, updatedAt: 'new' }));
    f.published.set(bob, publishedProfile(newKey, { name: 'Bob Profile' }));
    held = f.holdProfile(bob);
    const blocker = f.profiles.learned(bob, newKey);
    await within(held.entered, 'another contact holds the profile queue');
    let learned;
    const enqueued = new Promise((resolve) => { learned = resolve; });
    f.h.hooks.profiles = () => ({ ...f.profiles, learned: (aci, key) => {
      const result = f.profiles.learned(aci, key); learned(); return result;
    } });
    const received = aliceSends(f, 'new queued key', newKey);
    await within(enqueued, 'the production receive path queued the new key');
    assert.deepEqual(readProfile(f.h.store(), alice).key, oldKey, 'the new key has not reached the store yet');
    let refreshed;
    const scheduled = new Promise((resolve) => { refreshed = resolve; });
    f.h.hooks.profiles = () => ({ ...f.profiles, refreshKnown: () => {
      const result = f.profiles.refreshKnown(); refreshed(); return result;
    } });
    let refresh;
    if (trigger === 'snapshot') {
      const previous = readApplied(f.h.store());
      const state = { v: 1, contacts: previous.contacts, groups: [], conversations: [], settings: previous.settings };
      refresh = f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state)), { timestamp: previous.applied.timestamp + 1 })));
    } else { f.h.hooks.connected.push(refreshed); f.h.disconnect(); refresh = f.h.reconnect(); }
    // A snapshot must land encrypted writes before this signal; use the harness's 60 s store-work bound under gate load.
    await within(scheduled, 'the passive refresh was scheduled behind the new key', 60000);
    held.release();
    await within(Promise.all([blocker, received, refresh, f.profiles.settled()]), 'received key and passive refresh completed', 60000);
    assert.equal(f.profiles.name(alice), MARA, 'the latest received key opens the changed profile');
    assert.deepEqual(readProfile(f.h.store(), alice).key, newKey);
    assert.equal(f.profiles.refusals().decrypt, 0, 'no attempt with the superseded key');
    assert.equal(f.profileGets().filter((r) => r.path === `/v1/profile/${alice}`).length, 2, 'one initial GET and one coalesced refresh');
  } finally { held?.release(); await f.cleanup(); }
});

for (const change of ['delete', 'block']) test(`MSGR-15.18 AC5 a production ${change} withdraws profile access within the current cached pass`, async () => {
  const f = await profileFixture();
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, about: ABOUT, avatar: avatarJpeg() }));
    await aliceSends(f, 'before access is withdrawn', newKey);
    const member = f.h.chats.members().find((m) => m.aci === alice);
    const view = profileBoundary(() => f.profiles, () => f.h.chats, () => f.h.store(), () => f.protection, () => 0)['profiles.view'];
    assert.equal(view({ ref: member.row.ref, index: -1 }).state, 'ready');
    const revision = f.profiles.revision();
    if (change === 'delete') await f.h.chats.removeLocal(member.id);
    else {
      await f.h.phoneSends([events.blockSync(f.h.clock.now++, alice, true)]);
      assert.ok(f.h.chats.members().some((m) => m.row.ref === member.row.ref), 'the accepted chat stays listed for Unblock');
    }
    const removed = view({ ref: member.row.ref, index: -1 });
    assert.equal(removed.found, false, 'the old listing cannot authorize another picture read');
    assert.deepEqual([removed.name, removed.about, removed.rgba], ['', '', '']);
    assert.equal(f.profiles.revision(), revision, 'listing record versions invalidate access without a profile change or elapsed time');
    if (change === 'block') {
      const requests = f.profileGets().length, decrypts = f.decrypts.length;
      await aliceSends(f, 'blocked profile update', Buffer.alloc(32, 9));
      assert.equal(f.decrypts.length, decrypts, 'the blocked profileKey is refused before decrypt');
      assert.equal(f.profileGets().length, requests, 'a blocked sender cannot trigger a profile GET');
      await f.h.phoneSends([events.blockSync(f.h.clock.now++, alice, false)]);
      assert.equal(view({ ref: member.row.ref, index: -1 }).state, 'ready', 'Unblock restores access within the same fixed-clock pass');
      assert.equal(f.profiles.revision(), revision, 'Unblock changes authorization without changing the profile');
    }
  } finally { await f.cleanup(); }
});

test('MSGR-15.18 AC1 a passive refresh cannot restore an old key while the received-key job is still persisting its first write', async () => {
  const f = await profileFixture(), oldKey = Buffer.alloc(32, 0x33);
  let active, release;
  try {
    f.published.set(alice, publishedProfile(oldKey, { name: 'Previous profile', updatedAt: 'old' }));
    await aliceSends(f, 'old key', oldKey);
    const store = f.h.store(), id = profileRecordId(alice);
    let enter;
    const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
    // Hold the actual first profile put before it lands. The receive path is still the real encrypted messages path;
    // only persistence completion is controlled, and the passive refresh still sees the previous stored key.
    let held = false;
    const observed = { ...store, put: async (ns, recordId, value) => {
      if (!held && ns === profileNamespace && recordId === id && value.key === newKey.toString('base64')) {
        held = true; enter(); await released;
      }
      await store.put(ns, recordId, value);
    } };
    active = createProfiles({ store: () => observed, context: () => f.h.context(),
      client: () => httpsProfiles(f.h.http, () => f.h.context().deviceAuth()), transfer: () => null, decode: async () => null });
    f.h.hooks.profiles = () => active;
    f.h.hooks.settled.push(() => active.settled());
    f.published.set(alice, publishedProfile(newKey, { name: MARA, updatedAt: 'new' }));
    const received = aliceSends(f, 'new key being persisted', newKey);
    await within(entered, 'received profile key first put entered');
    assert.deepEqual(readProfile(store, alice).key, oldKey, 'the received key has not landed yet');
    const passive = active.refreshKnown();
    release();
    await within(Promise.all([received, passive, active.settled()]), 'received key and passive refresh drained', 60000);
    assert.equal(active.name(alice), MARA, 'the current key opens the changed profile');
    assert.deepEqual(readProfile(store, alice).key, newKey, 'the passive refresh cannot persist its superseded key');
    assert.equal(active.refusals().decrypt, 0, 'no queued refresh tried the old key');
    assert.equal(active.revision(), 1, 'the follow-up refresh is unchanged');
  } finally { release?.(); active?.stop(); await active?.settled(); await f.cleanup(); }
});

test('MSGR-15.18 picture passes cache the natively validated account identity; linked-record writes, store changes and stop invalidate it', async () => {
  const f = await profileFixture();
  let cached;
  const store = f.h.store(), saved = store.get(linkedDeviceNamespace, linkedDeviceRecordId);
  try {
    let validations = 0, linkedReads = 0;
    const observed = { ...store, get: (ns, id) => {
      if (ns === linkedDeviceNamespace && id === linkedDeviceRecordId) linkedReads++;
      return store.get(ns, id);
    } };
    let active = observed;
    const native = { identity: (pair) => { validations++; return linkNative.identity(pair); } };
    cached = createProfiles({ store: () => active, context: () => readLinkedDevice(active, native),
      client: () => null, transfer: () => null, decode: async () => null });
    // As in main.ts, BOTH the guard and the profile boundary use the real profile service's own() accessor.
    const protection = createMediaProtection({ linked: () => active !== null && cached.own() !== null }, { hidden: false });
    const group = f.h.chats.members().find((m) => m.groupId), roster = readApplied(store).groups.find((g) => g.groupId === group.groupId)
      .members.filter((m) => m.role !== 'pending' && m.aci !== f.h.ctx.aci);
    assert.ok(roster.length > 0, 'the fixture has active members besides this account');
    const rows = Array.from({ length: 500 }, (_, i) => ({ ...group, aci: alice, groupId: null,
      row: { ...group.row, ref: i.toString(16).padStart(32, '0'), kind: 'direct' } }));
    const chats = { members: () => [...rows, group], pending: () => [] };
    const view = profileBoundary(() => cached, () => chats, () => active, () => protection, () => 0)['profiles.view'];
    for (const row of rows) assert.equal(view({ ref: row.row.ref, index: -1 }).found, true);
    for (let i = 0; i < 1000; i++) assert.equal(view({ ref: group.row.ref, index: i % roster.length }).found, true);
    assert.deepEqual([linkedReads, validations], [1, 1], '500 row reads and 1000 member reads validate the native identity only once');
    await store.put('inbox', 'unrelated-record', {});
    assert.equal(cached.own(), f.h.ctx.aci);
    assert.deepEqual([linkedReads, validations], [1, 1], 'unrelated record writes keep the identity cache');
    const pair = Buffer.from(saved.identityKeyPair, 'base64'); pair[10] ^= 1;
    await store.put(linkedDeviceNamespace, linkedDeviceRecordId, { ...saved, identityKeyPair: pair.toString('base64') });
    assert.equal(view({ ref: rows[0].row.ref, index: -1 }).state, 'protected', 'a landed corrupt identity withdraws pixels immediately');
    assert.equal(cached.own(), null);
    assert.deepEqual([linkedReads, validations], [2, 2], 'the changed identity is re-read and refused by real libsignal validation');
    await store.put(linkedDeviceNamespace, linkedDeviceRecordId, saved);
    assert.equal(cached.own(), f.h.ctx.aci);
    assert.deepEqual([linkedReads, validations], [3, 3], 'restoring the record revalidates');
    active = { ...observed };
    assert.equal(cached.own(), f.h.ctx.aci);
    assert.deepEqual([linkedReads, validations], [4, 4], 'a new store instance cannot inherit a cached identity at the same version');
    active = null;
    assert.equal(protection.revealAllowed(), false); assert.equal(cached.own(), null);
    active = observed;
    assert.equal(cached.own(), f.h.ctx.aci);
    assert.deepEqual([linkedReads, validations], [5, 5], 'store loss clears the cached identity before restoration');
    cached.stop();
    assert.equal(cached.own(), null); assert.equal(protection.revealAllowed(), false);
    assert.deepEqual([linkedReads, validations], [5, 5], 'stop withdraws identity without another native read');
  } finally { cached?.stop(); await store.put(linkedDeviceNamespace, linkedDeviceRecordId, saved); await f.cleanup(); }
});

test('MSGR-15.18 account identity reads stay live without record versions and fail closed on store loss', () => {
  let linked = true, reads = 0, active = { get: () => undefined, put: async () => {}, ids: () => [] };
  const cached = createProfiles({ store: () => active, context: () => { reads++; return linked ? { state: 'ready-for-initial-sync', aci: alice } : { state: 'unlinked' }; },
    client: () => null, transfer: () => null, decode: async () => null });
  try {
    assert.equal(cached.own(), alice);
    linked = false;
    assert.equal(cached.own(), null); assert.equal(reads, 2, 'an unversioned store never caches readiness');
    active = null;
    assert.equal(cached.own(), null); assert.equal(reads, 2, 'no identity read against a missing store');
  } finally { cached.stop(); }
});

test('MSGR-15.18 name and picker polls reuse validated profile metadata; landed writes, store loss and stop invalidate it', async () => {
  const f = await profileFixture();
  let cached;
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, about: ABOUT, avatar: avatarJpeg() }));
    await aliceSends(f, 'profile before polling', newKey);
    const store = f.h.store(), id = profileRecordId(alice), reads = new Map();
    const observed = { ...store, get: (ns, recordId) => {
      if (ns === profileNamespace && recordId.startsWith('profile/')) reads.set(recordId, (reads.get(recordId) ?? 0) + 1);
      return store.get(ns, recordId);
    } };
    let active = observed;
    cached = createProfiles({ store: () => active, context: () => f.h.context(), client: () => null, transfer: () => null, decode: async () => null });
    f.h.hooks.profiles = () => cached;
    const poll = () => { assert.ok(f.h.chats.overview().rows.some((r) => r.title === MARA)); f.h.chats.contacts(); assert.equal(cached.about(alice), ABOUT); };
    poll();
    const warmed = new Map(reads);
    for (let i = 0; i < 20; i++) poll();
    assert.deepEqual(reads, warmed, 'unchanged production list/picker reads make no additional profile clone or avatar decode');
    assert.equal(reads.get(id), 1, 'the whole record was validated once');
    const expectedPicture = cached.picture(alice), pictureReads = new Map(reads);
    assert.ok(expectedPicture?.rgba.some((b) => b !== 0));
    const isolated = cached.picture(alice); isolated.rgba.fill(0);
    assert.deepEqual(cached.picture(alice), expectedPicture, 'callers cannot mutate cached pixels');
    assert.deepEqual(reads, pictureReads, 'unchanged picture requests reuse the validated decode');
    await store.put('inbox', 'unrelated-record', {});
    poll(); assert.deepEqual(reads, pictureReads, 'another record does not invalidate the profile');
    const saved = store.get(profileNamespace, id);
    await store.put(profileNamespace, id, { ...saved, name: 'Mara Updated' });
    assert.equal(cached.name(alice), 'Mara Updated', 'a landed record change revalidates before answering');
    const corrupt = { ...saved, avatar: { ...saved.avatar, rgba: 'not base64' } };
    await store.put(profileNamespace, id, corrupt);
    assert.equal(cached.name(alice), null, 'a changed malformed avatar refuses even the name-only read');
    assert.equal(cached.about(alice), null); assert.equal(cached.picture(alice), null, 'old cached pixels cannot mask corruption');
    await store.put(profileNamespace, id, saved);
    assert.equal(cached.name(alice), MARA);
    active = null; assert.equal(cached.name(alice), null); assert.equal(cached.picture(alice), null);
    active = observed; assert.equal(cached.name(alice), MARA, 'store restoration revalidates');
    cached.stop(); assert.equal(cached.name(alice), null); assert.equal(cached.picture(alice), null, 'stop withdraws cached profiles');
  } finally { cached?.stop(); await f.cleanup(); }
});

for (const streaming of [false, true]) test(`MSGR-15.18 stop aborts a ${streaming ? 'trickling' : 'stalled'} avatar GET and drains before unlink without waiting on the transfer timeout`, async () => {
  let enter, req, response;
  const entered = new Promise((resolve) => { enter = resolve; });
  const requester = (_url, options, callback) => {
    assert.equal(options.method, 'GET');
    req = new EventEmitter(); req.destroyed = false;
    req.destroy = (error) => { if (!req.destroyed) { req.destroyed = true; queueMicrotask(() => req.emit('error', error)); } };
    req.end = () => queueMicrotask(() => {
      if (streaming) {
        response = new EventEmitter(); response.statusCode = 200; response.complete = false;
        callback(response); response.emit('data', Buffer.of(1));
      }
      enter(); // Headers withheld, or an incomplete body: neither has an end/timeout signal.
    });
    return req;
  };
  const f = await profileFixture(undefined, { avatarRequester: requester });
  try {
    f.published.set(alice, publishedProfile(newKey, { name: MARA, updatedAt: 'before' }));
    await aliceSends(f, 'previous profile', newKey);
    const before = readProfile(f.h.store(), alice), revision = f.profiles.revision();
    f.published.set(alice, publishedProfile(newKey, { name: 'After download', avatar: avatarJpeg(), updatedAt: 'after' }));
    const running = f.profiles.learned(alice, newKey);
    await within(entered, 'avatar GET entered');
    if (streaming) response.emit('data', Buffer.of(2));
    const queued = f.profiles.learned(bob, newKey), requests = f.profileGets().length;
    f.profiles.stop();
    assert.equal(req.destroyed, true, 'stop synchronously destroys the production signedTransfer request');
    await within(Promise.all([running, queued, f.profiles.settled()]), 'stopped profiles drained for unlink');
    assert.equal(f.profileGets().length, requests, 'queued profiles cannot start after stop');
    assert.deepEqual(readProfile(f.h.store(), alice), before, 'no partial profile is applied');
    assert.equal(f.profiles.revision(), revision);
    assert.equal(f.h.store().get(profileNamespace, profileRecordId(bob)), undefined, 'the queued key was never persisted');
  } finally { req?.destroy(new Error('test cleanup')); await f.cleanup(); }
});
