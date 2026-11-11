// MSGR-12.7-DESKTOP AC1/AC2: the initial linked-device sync through the PRODUCTION path (fixtures/sync/harness.mjs): the
// real encrypted store linked by the production link flow, the delivery session's inbox/outbox, the own-device Signal
// sessions (real libsignal on BOTH ends; the phone is fixtures/sync/phone.mjs) and the coordinator. The phone's payload is
// the RETAINED MSGR-7.4-IOS producer vector (fixtures/sync/ios-vector.json). Fakes exist only at the network, clock and
// timer edges. Every wait is on a production settled() signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PreKeyRecord, PreKeySignalMessage } from '@signalapp/libsignal-client';
import { storeDirName } from '../dist/main/device-store.js';
import { readLinkedDevice } from '../dist/main/identity-adapter.js';
import { linkNative, ownSessionNamespace, ownSessionRecordId, signalSessionsRecordId, usedPrekeysRecordId } from '../dist/main/link-native.js';
import { prekeyStateId, rotationIntervalMs } from '../dist/main/prekeys.js';
import { decodeKeyBundle } from '../dist/main/sync-codec.js';
import { syncSessions } from '../dist/main/sync-ports.js';
import { createInitialSync, linkedStateRecordId, maxRerequestMs, maxUnansweredRequests, processedSegmentId, progressNamespace, progressRecordId, readApplied,
  rememberedEnvelopes, rerequestAfterMs, syncNamespace } from '../dist/main/sync.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { otherAci } from './fixtures/provisioning/phone.mjs';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { chunkSnapshot, pad160, plaintextMarkers, signalDevice, syncFrame, vector } from './fixtures/sync/phone.mjs';
import { privateNeedles } from './fixtures/fake-prekey-deps.mjs';
import { freshStore } from './fixtures/provisioning/flow.mjs';

const expected = JSON.parse(vector.snapshot);
const appliedRows = (h) => { const a = readApplied(h.store()); return a && { contacts: a.contacts, groups: a.groups, conversations: a.conversations, settings: a.settings }; };
const vectorRows = { contacts: expected.contacts, groups: expected.groups, conversations: expected.conversations, settings: expected.settings };
/** MSGR-11.125-DESKTOP: the sync's own state puts: the profile namespace (the applied snapshot) AND the inbox progress records. */
const isProcessed = (p) => p.ns === progressNamespace && p.id.startsWith(processedSegmentId(0).slice(0, -8));
const syncPuts = (h, from = 0) => h.puts.slice(from).filter((p) => p.ns === syncNamespace || (p.ns === progressNamespace && p.id === progressRecordId) || isProcessed(p));
const progressOf = (h) => h.store().get(progressNamespace, progressRecordId);
const profileBytes = (h) => readFile(join(h.linked.s.dir, storeDirName, 'profile.rec'));
/** Synthetic later snapshot: replace each kind of keyed row, add a contact/chat, omit rows that must be retained. */
function laterSnapshot() {
  const aci = '55555555-5555-4555-8555-555555555555';
  return { v: 1, contacts: [{ ...expected.contacts[0], username: 'alice.08' }, { aci, numberHashes: [], username: 'new.01' }],
    groups: [{ ...expected.groups[0], name: 'Revised book club', revision: 4 }],
    conversations: [{ ...expected.conversations[0], title: 'Alice updated' },
      { ...expected.conversations[0], id: 'conv-new', recipientAci: aci, title: 'New contact', pinned: false }],
    settings: { ...expected.settings, readReceipts: true, typingIndicators: false, username: 'phone.43' } };
}
function assertLaterSnapshot(h, next, key) {
  const a = readApplied(h.store());
  assert.deepEqual(a.applied, key); assert.deepEqual(a.settings, next.settings);
  assert.deepEqual([a.contacts.length, a.groups.length, a.conversations.length], [4, 1, 5]);
  for (const [rows, updates, retained, field] of [[a.contacts, next.contacts, expected.contacts.slice(1), 'aci'],
    [a.groups, next.groups, [], 'groupId'], [a.conversations, next.conversations, expected.conversations.slice(1), 'id']]) {
    assert.equal(new Set(rows.map((r) => r[field])).size, rows.length, `unique ${field} merge keys`);
    for (const row of [...updates, ...retained]) assert.deepEqual(rows.find((r) => r[field] === row[field]), row, `merged ${field}`);
  }
}
/** Start, let the request go out, and have the phone read it: the session both ends now share. */
async function requested(options) {
  const h = await syncHarness(options);
  await h.sync.start(); await h.settled('request queued and flushed');
  const docs = await h.phoneReads();
  return { h, docs };
}

const consumedEcAbsent = (store, id) => {
  const state = store.get('protocol', prekeyStateId);
  assert.equal(state.oneTime.some((k) => k.id === id), false, 'private EC record absent from the stored snapshot');
  assert.equal(state.unpublished.oneTime.includes(id), false, 'consumed EC id absent from pending publication');
  assert.equal(store.get('protocol', usedPrekeysRecordId).oneTime.includes(id), true, 'durable reuse protection retained');
};
const unchanged = (actual, expected, name) => assert.equal(JSON.stringify(actual) === JSON.stringify(expected), true, name);

test('MSGR-11.122 own consumption deletes persisted EC record', async (t) => {
  let h = await syncHarness({ others: 1 });
  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, method, (...args) => logged.push(args));
  try {
    const upload = await h.publishPrekeys(), id = upload.oneTimePreKeys[0].keyId;
    // Retain both generations of signed/last-resort records, plus unrelated EC and one-time Kyber records.
    assert.equal((await h.maintainPrekeys({ now: h.clock.now + rotationIntervalMs,
      publisher: { counts: async () => ({ oneTime: 100, pqOneTime: 100 }), publish: async () => ({ ok: true }) } })).ok, true);
    const unrelated = h.live[1];
    await h.sync.exclusive(async () => {
      const sessions = syncSessions({ ctx: h.context(), store: h.store() });
      const bundle = decodeKeyBundle(Buffer.from(JSON.stringify(unrelated.bundleBody())), unrelated.deviceId);
      assert.equal(await sessions.install(bundle), 'installed');
      const sealed = await sessions.seal(unrelated.deviceId, pad160(Buffer.from('unaffected own session')));
      assert.equal(await unrelated.open(h.ctx.deviceId, sealed.content), 'unaffected own session');
    });
    const before = h.store().get('protocol', prekeyStateId);
    const unrelatedSession = h.store().get(ownSessionNamespace, ownSessionRecordId(unrelated.deviceId));
    assert.equal(typeof unrelatedSession?.value, 'string', 'the unrelated own session is stored (MSGR-11.123: its own record)');
    const half = Buffer.from(PreKeyRecord.deserialize(new Uint8Array(Buffer.from(before.oneTime.find((k) => k.id === id).record, 'base64'))).privateKey().serialize());
    await h.phone.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
    const frames = await h.frames(vector.chunks);
    assert.equal(PreKeySignalMessage.deserialize(new Uint8Array(Buffer.from(JSON.parse(frames[0]).content, 'base64'))).preKeyId(), id,
      'incoming-first native handshake names the EC key under test');
    await h.deliver(frames);
    assert.deepEqual(appliedRows(h), vectorRows, 'successful decrypt reaches the production snapshot writer');
    consumedEcAbsent(h.store(), id);

    await t.test('MSGR-11.122 consumed EC record stays absent after reload (own)', async () => {
      h = await h.restart();
      consumedEcAbsent(h.store(), id);
      const after = h.store().get('protocol', prekeyStateId);
      unchanged(after.oneTime, before.oneTime.filter((k) => k.id !== id), 'unrelated EC records preserved');
      for (const field of ['signed', 'lastResort', 'pq', 'nextId']) unchanged(after[field], before[field], `${field} preserved`);
      unchanged(h.store().get(ownSessionNamespace, ownSessionRecordId(unrelated.deviceId)), unrelatedSession, 'unrelated session preserved');
      assert.deepEqual(await scanForSecrets(h.linked.s.dir, privateNeedles([half])), [], 'consumed private material never appears on disk in the clear');
    });
    await t.test('MSGR-11.122 fresh session cannot reuse consumed EC prekey (own)', async () => {
      // A new sender address and libsignal base key, under the valid OWN identity; this is not a replay.
      const fresh = h.ownDevice(7);
      await fresh.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
      const content = await fresh.seal(h.ctx.deviceId, vector.chunks[0]);
      const result = await h.sync.exclusive(() => syncSessions({ ctx: h.context(), store: h.store() }).open(fresh.deviceId, content));
      assert.deepEqual(result, { ok: false, reason: 'decrypt' }, 'valid identity reaches missing-prekey refusal');
      consumedEcAbsent(h.store(), id);
    });
    await t.test('MSGR-11.122 consumption preserves unrelated keys and sessions (own)', async () => {
      // The legitimate incoming session still works after reopening.
      await h.deliver(await h.frames(chunkSnapshot(undefined, { timestamp: vector.timestamp + 1 })));
      assert.equal(readApplied(h.store()).applied.timestamp, vector.timestamp + 1);
      const content = await unrelated.seal(h.ctx.deviceId, 'unaffected own session after reload');
      const opened = await h.sync.exclusive(() => syncSessions({ ctx: h.context(), store: h.store() }).open(unrelated.deviceId, content));
      assert.equal(opened.ok, true);
      assert.equal(opened.plaintext.equals(pad160(Buffer.from('unaffected own session after reload'))), true);
      // The SAME last-resort Kyber key can start another legitimate handshake using a fresh EC key.
      const fresh = h.ownDevice(8), next = { ...upload, oneTimePreKeys: upload.oneTimePreKeys.slice(1, 2) };
      await fresh.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, next, h.ctx.registrationId);
      const second = await fresh.seal(h.ctx.deviceId, 'last resort reused');
      assert.equal((await h.sync.exclusive(() => syncSessions({ ctx: h.context(), store: h.store() }).open(fresh.deviceId, second))).ok, true);
      unchanged(h.store().get('protocol', prekeyStateId).lastResort, before.lastResort, 'reusable last-resort records retained');
    });
    assert.deepEqual(logged, [], 'successful consumption and refusal log nothing');
  } finally { await h.cleanup(); }
});

for (const failingId of [usedPrekeysRecordId, prekeyStateId]) {
  test(`MSGR-11.122 consumption persistence failures fail closed (own ${failingId})`, async (t) => {
    let h = await syncHarness();
    const logged = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, method, (...args) => logged.push(args));
    try {
      const upload = await h.publishPrekeys(), id = upload.oneTimePreKeys[0].keyId;
      const before = h.store().get('protocol', prekeyStateId);
      const half = Buffer.from(PreKeyRecord.deserialize(new Uint8Array(Buffer.from(before.oneTime.find((k) => k.id === id).record, 'base64'))).privateKey().serialize());
      await h.phone.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
      h.faults.put = (ns, key) => ns === 'protocol' && key === failingId;
      await h.deliver(await h.frames(vector.chunks));
      assert.equal(h.sync.refusals().decrypt, 1);
      assert.equal(readApplied(h.store()), null, 'no plaintext is applied after a consumption write fails');
      assert.equal(h.store().get('protocol', prekeyStateId).oneTime.some((k) => k.id === id), true, 'failed deletion retains the private record');
      h = await h.restart();
      const used = h.store().get('protocol', usedPrekeysRecordId);
      assert.equal(used?.oneTime.includes(id) ?? false, failingId === prekeyStateId, 'marker survives only when its write landed');
      if (failingId === prekeyStateId) {
        const fresh = h.ownDevice(7);
        await fresh.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
        const content = await fresh.seal(h.ctx.deviceId, vector.chunks[0]);
        assert.deepEqual(await h.sync.exclusive(() => syncSessions({ ctx: h.context(), store: h.store() }).open(7, content)), { ok: false, reason: 'decrypt' });
        const repaired = await h.maintainPrekeys({ publisher: {
          counts: async () => { consumedEcAbsent(h.store(), id); return { oneTime: 100, pqOneTime: 100 }; },
          publish: async () => { assert.fail('nothing pending after repair'); },
        } });
        assert.equal(repaired.ok, true);
        h = await h.restart(); consumedEcAbsent(h.store(), id);
      }
      const after = h.store().get('protocol', prekeyStateId);
      for (const field of ['signed', 'lastResort', 'pq']) unchanged(after[field], before[field], `${field} survives failure`);
      unchanged(after.oneTime.filter((k) => k.id !== id), before.oneTime.filter((k) => k.id !== id), 'unrelated EC keys survive failure');
      assert.deepEqual(await scanForSecrets(h.linked.s.dir, privateNeedles([half])), [], 'controlled failures expose no private material on disk');
      assert.deepEqual(logged, []);
    } finally { await h.cleanup(); }
  });
}

test('MSGR-11.122 tampered incoming handshake leaves the available EC key untouched', async () => {
  const h = await syncHarness();
  try {
    const upload = await h.publishPrekeys(), id = upload.oneTimePreKeys[0].keyId;
    const before = h.store().get('protocol', prekeyStateId);
    await h.phone.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
    const frames = await h.frames(vector.chunks), frame = JSON.parse(frames[0]), raw = Buffer.from(frame.content, 'base64');
    raw[raw.length - 1] ^= 1;
    await h.deliver([JSON.stringify({ ...frame, content: raw.toString('base64') })]);
    assert.deepEqual([h.sync.refusals().decrypt, h.sync.refusals().identity], [1, 0]);
    assert.equal(readApplied(h.store()), null);
    unchanged(h.store().get('protocol', prekeyStateId), before, 'failed authentication consumes no EC record');
    assert.equal(h.store().get('protocol', usedPrekeysRecordId)?.oneTime.includes(id) ?? false, false);
    // Native failure has not made the genuine handshake unusable.
    await h.deliver([syncFrame({ sourceAci: h.ctx.aci, content: frame.content })]);
    assert.deepEqual(appliedRows(h), vectorRows); consumedEcAbsent(h.store(), id);
  } finally { await h.cleanup(); }
});

test('AC1: once linked, exactly one canonical snapshotRequest is Signal-encrypted to the phone and queued as own-aci sync ciphertext', async () => {
  const { h, docs } = await requested();
  try {
    assert.deepEqual(h.requests.map((r) => `${r.method} ${r.path}`), [`GET /v1/keys/${h.ctx.aci}/1`, `PUT /v1/messages/${h.ctx.aci}`]);
    const [body] = h.sends();
    assert.equal(body.timestamp, vector.timestamp);
    assert.equal(body.messages.length, 1);
    const [m] = body.messages;
    assert.deepEqual([m.destinationDeviceId, m.destinationRegistrationId, m.type], [1, h.phone.registrationId, 'sync']);
    assert.deepEqual(docs, [vector.request], 'the phone reads byte-for-byte the producer vector\'s request document');
    assert.equal(h.armed().length, 1, 're-request timer armed'); assert.equal(h.armed()[0].ms, rerequestAfterMs);
    assert.equal(h.sync.status().state, 'requesting');
  } finally { await h.cleanup(); }
});

test('AC1 failure boundary: an unlinked computer requests nothing and fetches no bundle', async () => {
  const s = await freshStore();
  const requests = [];
  try {
    const sync = createInitialSync({ context: () => readLinkedDevice(s.store, linkNative), store: () => s.store, sessions: () => { throw new Error('no sessions when unlinked'); },
      fetchBundle: async () => { requests.push('GET'); return null; }, enqueue: async () => { requests.push('PUT'); }, received: () => [], now: () => 1, timer: () => () => {} });
    await sync.start(); await sync.settled();
    assert.deepEqual(requests, []); assert.equal(sync.status().state, 'unlinked');
  } finally { await s.cleanup(); }
});

test('AC1: the phone\'s retained producer chunk applies contacts, groups, conversation list and settings exactly as the vector states', async () => {
  const { h } = await requested();
  try {
    assert.equal(readApplied(h.store()), null, 'nothing applied before the chunk');
    const frames = await h.frames(vector.chunks);
    await h.deliver(frames);
    assert.deepEqual(appliedRows(h), vectorRows);
    assert.deepEqual(readApplied(h.store()).applied, { timestamp: vector.timestamp, snapshotId: vector.snapshotId });
    const { revision, ...status } = h.sync.status();
    assert.deepEqual(status, { state: 'applied', contacts: 3, groups: 1, conversations: 3, requests: 1,
      readReceipts: false, typingIndicators: true, linkPreviews: false });
    assert.equal(typeof revision, 'number', 'MSGR-11.69: the listed rows\' revision');
    assert.deepEqual(h.sync.conversations(), [{ title: 'Alice Liddell', kind: 'direct', pinned: true }, { title: 'Note to Self', kind: 'noteToSelf', pinned: true },
      { title: 'Book club', kind: 'group', pinned: false }], 'pinned first, then by id; the pending request is counted, not listed');
    assert.equal(h.acks.length, 1, 'the envelope was acknowledged after it was persisted');
    assert.equal(h.armed().length, 0, 'no re-request once applied');
  } finally { await h.cleanup(); }
});

// MSGR-11.124-DESKTOP: these write assertions cover ciphertext socket frame -> persisted inbox/ack -> real own-device
// open -> coordinator -> encrypted store. Fresh encryption and guids keep mailbox deduplication from hiding progress puts.
test('MSGR-11.124: completed snapshot repeat avoids profile writes', async () => {
  const { h } = await requested();
  try {
    const original = await h.frames(vector.chunks);
    await h.deliver(original);
    const before = h.puts.length, opened = h.opens.length, acks = h.acks.length;
    const applied = readApplied(h.store()), progress = progressOf(h), sealed = await profileBytes(h);
    const repeats = [...await h.frames(vector.chunks), ...await h.frames(vector.chunks)];
    assert.equal(new Set([...original, ...repeats].map((f) => JSON.parse(f).guid)).size, original.length + repeats.length);
    await h.deliver(repeats);
    assert.equal(h.opens.length - opened, repeats.length, 'each fresh ciphertext reached native open');
    assert.equal(h.sync.refusals().decrypt, 0, 'fresh repeats successfully decrypt');
    assert.equal(h.acks.length - acks, repeats.length, 'each envelope persisted and acknowledged');
    assert.equal(h.mailbox.history().received.length, original.length + repeats.length, 'distinct inbox envelopes');
    assert.equal(syncPuts(h, before).length, 0, 'neither progress nor the profile snapshot is rewritten');
    // MSGR-11.125: strengthened from profile-only to every namespace: the per-record progress cannot silently absorb the write.
    assert.deepEqual(h.puts.slice(before).filter((p) => !(p.ns === ownSessionNamespace && p.id === ownSessionRecordId(1))), [],
      'nothing but the native ratchet is persisted, in any namespace');
    assert.ok(h.puts.slice(before).some((p) => p.ns === ownSessionNamespace && p.id === ownSessionRecordId(1)), 'native ratchet still persists');
    assert.equal(h.puts.slice(before).filter((p) => p.ns === 'protocol').length, 0, 'MSGR-11.123: no protocol record re-sealed');
    assert.deepEqual(progressOf(h), progress);
    assert.deepEqual(readApplied(h.store()), applied);
    assert.deepEqual(await profileBytes(h), sealed, 'the entire encrypted profile file is unchanged');
  } finally { await h.cleanup(); }
});

test('MSGR-11.124: own-device no-op avoids profile writes', async () => {
  const { h } = await requested({ account: true });
  try {
    await h.deliver(await h.frames(vector.chunks));
    const applied = readApplied(h.store()), sealed = await profileBytes(h);
    for (const doc of [vector.filler, vector.request]) {
      const before = h.puts.length, opened = h.opens.length;
      await h.deliver(await h.frames([doc]));
      assert.equal(h.opens.length - opened, 1, 'authorized document decrypted');
      assert.equal(syncPuts(h, before).length, 0, 'filler/request changed no sync state (profile or inbox progress)');
      assert.ok(h.puts.slice(before).some((p) => p.ns === ownSessionNamespace && p.id === ownSessionRecordId(1)), 'session persistence is still required');
      assert.equal(h.puts.slice(before).filter((p) => p.ns === 'protocol').length, 0, 'MSGR-11.123: no protocol record re-sealed');
    }
    const before = h.puts.length, opened = h.opens.length, refused = h.sync.refusals()['foreign-sender'];
    await h.deliver(await h.frames([vector.filler], { sourceDeviceId: h.ctx.deviceId }));
    assert.equal(h.opens.length, opened, 'this desktop is refused before open');
    assert.equal(h.sync.refusals()['foreign-sender'], refused + 1);
    assert.equal(h.puts.length, before, 'self-device refusal changes neither session nor profile');
    assert.deepEqual(readApplied(h.store()), applied);
    assert.deepEqual(await profileBytes(h), sealed);
  } finally { await h.cleanup(); }
});

test('MSGR-11.124: newer snapshot validates and merges after completion', async () => {
  const { h } = await requested();
  try {
    await h.deliver(await h.frames(vector.chunks));
    const previous = readApplied(h.store()), next = laterSnapshot();
    const key = { timestamp: vector.timestamp + 1, snapshotId: '6a6a6a6a-0000-4000-8000-000000000001' };
    const chunks = chunkSnapshot(Buffer.from(JSON.stringify(next)), { ...key, size: 600 });
    assert.ok(chunks.length > 1, 'newer response needs reassembly');
    const frames = await h.frames(chunks), before = h.puts.length;
    await h.deliver(frames.slice(0, -1));
    assert.deepEqual(readApplied(h.store()), previous, 'a newer partial response cannot apply');
    assert.equal(syncPuts(h, before).filter((p) => p.id === linkedStateRecordId).length, 0);
    const partial = progressOf(h), ignored = h.puts.length;
    const mismatched = JSON.parse(chunks[0]); mismatched.total++;
    await h.deliver(await h.frames([chunks[0], JSON.stringify(mismatched), vector.chunks[0]]));
    assert.equal(syncPuts(h, ignored).length, 0, 'repeated/mismatched chunks and the completed older snapshot change nothing');
    assert.deepEqual(progressOf(h), partial, 'pending assembly is intact');
    await h.deliver([frames.at(-1)]);
    assert.equal(syncPuts(h, before).filter((p) => p.id === linkedStateRecordId).length, 1, 'exactly one merged apply');
    assertLaterSnapshot(h, next, key);
  } finally { await h.cleanup(); }
});

test('MSGR-11.124: invalid newer snapshot preserves applied state', async () => {
  const { h } = await requested();
  try {
    await h.deliver(await h.frames(vector.chunks));
    const previous = readApplied(h.store()), invalid = laterSnapshot(), before = h.puts.length;
    invalid.settings.unpublished = true;
    const refusals = h.sync.refusals()['invalid-snapshot'];
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(invalid)), { timestamp: vector.timestamp + 1, size: 600 })));
    assert.equal(h.sync.refusals()['invalid-snapshot'], refusals + 1, 'closed schema checked inside valid ciphertext');
    assert.deepEqual(readApplied(h.store()), previous, 'the invalid snapshot changes no applied row');
    assert.equal(syncPuts(h, before).filter((p) => p.id === linkedStateRecordId).length, 0);
    assert.equal(progressOf(h).pending, null, 'invalid response finished and discarded');
    const next = laterSnapshot(), key = { timestamp: vector.timestamp + 2, snapshotId: '6a6a6a6a-0000-4000-8000-000000000002' };
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(next)), key)));
    assertLaterSnapshot(h, next, key);
  } finally { await h.cleanup(); }
});

test('MSGR-11.124: snapshot ordering remains intact', async () => {
  const { h } = await requested();
  try {
    await h.deliver(await h.frames(vector.chunks));
    const previous = readApplied(h.store()), next = laterSnapshot(), bytes = Buffer.from(JSON.stringify(next));
    const lower = '11111111-0000-4000-8000-000000000001', higher = 'ffffffff-0000-4000-8000-000000000001';
    const before = h.puts.length, sealed = await profileBytes(h);
    for (const key of [{ timestamp: vector.timestamp - 1, snapshotId: higher }, { timestamp: vector.timestamp, snapshotId: lower }]) {
      await h.deliver(await h.frames(chunkSnapshot(bytes, key)));
      assert.deepEqual(readApplied(h.store()), previous, 'older key cannot replace the applied snapshot');
    }
    assert.equal(syncPuts(h, before).length, 0, 'older responses require no profile write');
    assert.deepEqual(await profileBytes(h), sealed);
    const tied = { timestamp: vector.timestamp, snapshotId: higher };
    await h.deliver(await h.frames(chunkSnapshot(bytes, tied)));
    assertLaterSnapshot(h, next, tied);
    const after = h.puts.length;
    await h.deliver(await h.frames(vector.chunks));
    assert.equal(syncPuts(h, after).length, 0);
    assertLaterSnapshot(h, next, tied);
    next.settings.linkPreviews = true;
    const newer = { timestamp: vector.timestamp + 1, snapshotId: lower };
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(next)), newer)));
    assertLaterSnapshot(h, next, newer);
  } finally { await h.cleanup(); }
});

test('MSGR-11.124: restart preserves completion and newer snapshot recovery', async () => {
  const { h } = await requested();
  let current = h;
  const restart = async (name) => { current = await current.restart(); await current.sync.start(); await current.settled(name); };
  try {
    await current.deliver(await current.frames(vector.chunks));
    await restart('completed snapshot: replay settled');
    assert.equal(syncPuts(current).length, 0, 'completion checkpoint needs no startup write');
    assert.equal(current.opens.length, 0, 'completed envelope not reopened');
    const previous = readApplied(current.store());
    const self = await current.frames([vector.filler], { sourceDeviceId: current.ctx.deviceId });
    await current.deliver(self);
    assert.equal(syncPuts(current).length, 0, 'uncheckpointed refusal tail costs no per-envelope put');
    await restart('self-device no-op tail: cursor checkpoint settled');
    assert.deepEqual(syncPuts(current).map((p) => p.id), [progressRecordId], 'one existing startup cursor checkpoint, no apply');
    assert.equal(progressOf(current).cursor, JSON.parse(self[0]).guid);
    assert.equal(current.opens.length, 0, 'self-device replay still refused before open');
    assert.deepEqual(readApplied(current.store()), previous);
    const before = current.puts.length;
    await current.deliver(await current.frames([vector.filler]));
    assert.equal(syncPuts(current, before).length, 0, 'authorized no-op tail also skips the profile put');
    await restart('authorized no-op tail: replay refusal settled');
    // The ratchet already persisted: replay cannot open that ciphertext twice. Preserve the existing decrypt-refusal
    // progress write; it is startup replay work, separate from the zero writes asserted for live no-op delivery.
    assert.equal(current.opens.length, 1);
    assert.equal(current.sync.refusals().decrypt, 1);
    // MSGR-11.125: that write is its guid in the current processed segment + the scalar record, never a profile put.
    assert.deepEqual(syncPuts(current).map((p) => p.id), [processedSegmentId(0), progressRecordId]);
    assert.deepEqual(readApplied(current.store()), previous);
    const next = laterSnapshot(), key = { timestamp: vector.timestamp + 1, snapshotId: '6a6a6a6a-0000-4000-8000-000000000003' };
    const frames = await current.frames(chunkSnapshot(Buffer.from(JSON.stringify(next)), { ...key, size: 600 }));
    assert.ok(frames.length > 1);
    await current.deliver([frames[0]]);
    const pending = progressOf(current).pending;
    assert.deepEqual(readApplied(current.store()), previous);
    await restart('newer partial snapshot: persisted chunks recovered');
    assert.equal(syncPuts(current).length, 0, 'partial checkpoint needs no startup write');
    assert.equal(current.opens.length, 0, 'accepted partial chunk not decrypted again');
    assert.deepEqual(progressOf(current).pending, pending);
    await current.deliver(frames.slice(1));
    assert.equal(syncPuts(current).filter((p) => p.id === linkedStateRecordId).length, 1);
    assertLaterSnapshot(current, next, key);
    next.settings.defaultTimerSeconds = 3600;
    const newest = { timestamp: vector.timestamp + 2, snapshotId: '6a6a6a6a-0000-4000-8000-000000000004' };
    await current.deliver(await current.frames(chunkSnapshot(Buffer.from(JSON.stringify(next)), newest)));
    assertLaterSnapshot(current, next, newest);
  } finally { await current.cleanup(); }
});

test('AC1 authorization: an envelope from a foreign aci is refused BEFORE any decryption and changes no session', async () => {
  const { h } = await requested();
  try {
    const sessionState = () => JSON.stringify([h.store().get(ownSessionNamespace, ownSessionRecordId(1)), h.store().get('protocol', signalSessionsRecordId)]);
    const before = sessionState();
    assert.equal(typeof h.store().get(ownSessionNamespace, ownSessionRecordId(1))?.value, 'string', 'the phone session exists');
    const frames = await h.frames(vector.chunks, { sourceAci: otherAci });
    await h.deliver(frames);
    assert.deepEqual(h.opens, [], 'decryption was never attempted');
    assert.equal(h.sync.refusals()['foreign-sender'], 1);
    assert.equal(sessionState(), before, 'the session record is untouched');
    assert.equal(readApplied(h.store()), null);
  } finally { await h.cleanup(); }
});

test('AC1 authorization: a ghost under the own aci with a foreign identity key is refused by the trust check (identity, not decrypt)', async () => {
  const { h } = await requested();
  try {
    const upload = await h.publishPrekeys();
    const ghost = signalDevice({ aci: h.ctx.aci, deviceId: 1, trustAll: true });
    await ghost.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
    await h.deliver(await h.frames(vector.chunks, { sender: ghost }));
    assert.equal(h.opens.length, 1); assert.equal(h.sync.refusals().identity, 1); assert.equal(h.sync.refusals().decrypt, 0);
    assert.equal(readApplied(h.store()), null, 'nothing from the ghost applies');
    // The genuine phone's session is untouched: its answer still applies.
    await h.deliver(await h.frames(vector.chunks));
    assert.deepEqual(appliedRows(h), vectorRows);
  } finally { await h.cleanup(); }
});

test('AC1 failure class: tampered ciphertext fails decryption (decrypt, not identity) and applies nothing; the next genuine chunk still applies', async () => {
  const { h } = await requested();
  try {
    const [frame] = await h.frames(vector.chunks);
    const f = JSON.parse(frame), raw = Buffer.from(f.content, 'base64');
    raw[raw.length - 40] ^= 0x01;
    await h.deliver([JSON.stringify({ ...f, content: raw.toString('base64') })]);
    assert.deepEqual([h.sync.refusals().decrypt, h.sync.refusals().identity], [1, 0]);
    assert.equal(readApplied(h.store()), null);
    await h.deliver(await h.frames(vector.chunks));
    assert.deepEqual(appliedRows(h), vectorRows);
  } finally { await h.cleanup(); }
});

test('AC1 failure class: a chunk that never arrives leaves the response incomplete (receiving, nothing applied, re-request armed)', async () => {
  const { h } = await requested();
  try {
    const chunks = chunkSnapshot(undefined, { size: 700 });
    assert.equal(chunks.length, 3);
    const frames = await h.frames(chunks);
    await h.deliver([frames[0], frames[2]]);
    assert.equal(h.sync.status().state, 'receiving');
    assert.equal(h.store().get(syncNamespace, linkedStateRecordId), undefined, 'no partial state was written');
    assert.deepEqual(Object.values(h.sync.refusals()).reduce((a, b) => a + b, 0), 0, 'a missing chunk is not a refusal');
    assert.equal(h.armed().length, 1);
  } finally { await h.cleanup(); }
});

test('AC1: no plaintext reaches the relay, and none is on disk in the clear', async () => {
  const { h } = await requested();
  try {
    await h.deliver(await h.frames(vector.chunks));
    assert.deepEqual(appliedRows(h), vectorRows);
    const relayBound = JSON.stringify({ requests: h.requests, acks: h.acks });
    const ciphertexts = h.sends().flatMap((b) => b.messages.map((m) => Buffer.from(m.content, 'base64')));
    for (const marker of [...plaintextMarkers, vector.snapshot, vector.request]) {
      assert.ok(!relayBound.includes(marker), `relay-bound JSON carries no ${marker}`);
      for (const c of ciphertexts) assert.ok(!c.includes(Buffer.from(marker)), `ciphertext carries no ${marker}`);
    }
    assert.deepEqual(await scanForSecrets(h.linked.s.dir, plaintextMarkers), [], 'the store holds only ciphertext');
  } finally { await h.cleanup(); }
});

test('AC2 out of order: chunks 2, 0, 1 apply once, only when all are present, exactly as in order', async () => {
  const { h } = await requested();
  try {
    const frames = await h.frames(chunkSnapshot(undefined, { size: 600 }));
    assert.equal(frames.length, 3);
    await h.deliver([frames[2]]); await h.deliver([frames[0]]);
    assert.equal(readApplied(h.store()), null, 'incomplete: nothing applied');
    await h.deliver([frames[1]]);
    assert.deepEqual(appliedRows(h), vectorRows);
  } finally { await h.cleanup(); }
});

test('AC2 interrupted: a partial response survives a restart without applying; the re-request\'s fresh response applies and supersedes it', async () => {
  const { h } = await requested();
  let h2 = null;
  try {
    const firstId = '7a7a7a7a-0000-4000-8000-000000000001';
    const first = await h.frames(chunkSnapshot(undefined, { size: 600, snapshotId: firstId }));
    await h.deliver([first[0]]);
    assert.equal(h.store().get(syncNamespace, linkedStateRecordId), undefined);
    h.clock.now += 5000;
    h2 = await h.restart();
    await h2.sync.start(); await h2.settled('restart: inbox replayed and re-request flushed');
    assert.equal(h2.sync.status().state, 'receiving', 'the partial response is still pending after the restart');
    assert.deepEqual(await h2.phoneReads(), [vector.request.replace(String(vector.timestamp), String(vector.timestamp + 5000))],
      'a second request went out over the persisted session');
    await h2.deliver(await h2.frames(chunkSnapshot(undefined, { size: 600, timestamp: vector.timestamp + 5000 })));
    assert.deepEqual(appliedRows(h2), vectorRows);
    // A late chunk of the superseded first response changes nothing.
    const appliedKey = readApplied(h2.store()).applied;
    assert.notEqual(appliedKey.snapshotId, firstId);
    await h2.deliver(await h2.frames([chunkSnapshot(undefined, { size: 600, snapshotId: firstId })[1]]));
    assert.deepEqual(readApplied(h2.store()).applied, appliedKey);
    assert.deepEqual(appliedRows(h2), vectorRows);
    assert.equal(h2.sync.status().state, 'applied');
  } finally { if (h2) await h2.cleanup(); else await h.cleanup(); }
});

test('AC2 replay: a redelivered envelope guid is stored and applied once', async () => {
  const { h } = await requested();
  try {
    const [frame] = await h.frames(vector.chunks);
    await h.deliver([frame, frame]);
    assert.equal(h.mailbox.history().received.filter((e) => e.type === 'sync').length, 1, 'one inbox record');
    assert.equal(h.acks.length, 2, 'acknowledged again, as the server expects');
    assert.equal(h.opens.length, 1, 'decrypted once');
    assert.deepEqual(appliedRows(h), vectorRows);
  } finally { await h.cleanup(); }
});

test('AC2 repeat: a second full response (new snapshotId, same content) merges by key with no duplicate contact, group or conversation', async () => {
  const { h } = await requested();
  try {
    await h.deliver(await h.frames(vector.chunks));
    await h.deliver(await h.frames(chunkSnapshot(undefined, { timestamp: vector.timestamp + 1 })));
    const a = readApplied(h.store());
    assert.deepEqual([a.contacts.length, a.groups.length, a.conversations.length], [3, 1, 4]);
    assert.deepEqual(appliedRows(h), vectorRows);
    assert.deepEqual(h.sync.status().contacts, 3);
  } finally { await h.cleanup(); }
});

test('AC2 ordering: an OLDER response replayed after a newer one never overwrites it', async () => {
  const { h } = await requested();
  try {
    const newer = JSON.parse(vector.snapshot);
    newer.conversations[0].title = 'Alice L.';
    const newerBytes = Buffer.from(JSON.stringify(newer), 'utf8');
    await h.deliver(await h.frames(chunkSnapshot(newerBytes, { timestamp: vector.timestamp + 60000 })));
    assert.equal(readApplied(h.store()).conversations[0].title, 'Alice L.');
    await h.deliver(await h.frames(vector.chunks));
    assert.equal(readApplied(h.store()).conversations[0].title, 'Alice L.', 'the older vector response was ignored');
    assert.equal(readApplied(h.store()).applied.timestamp, vector.timestamp + 60000);
  } finally { await h.cleanup(); }
});

test('AC2 retry: the re-request timer firing sends exactly one new request; after stop() an expired timer sends nothing', async () => {
  const { h } = await requested();
  try {
    assert.equal(h.sends().length, 1);
    const [timer] = h.armed();
    h.clock.now += rerequestAfterMs;
    timer.fn(); await h.settled('timer re-request flushed');
    assert.equal(h.sends().length, 2, 'the expired timer re-requested');
    assert.deepEqual(await h.phoneReads(), [vector.request.replace(String(vector.timestamp), String(vector.timestamp + rerequestAfterMs))]);
    const [again] = h.armed();
    h.sync.stop();
    assert.equal(again.cancelled, true, 'stop() cancels the armed timer');
    again.fn(); await h.settled('expired after stop');
    assert.equal(h.sends().length, 2, 'an expiry racing stop() sends nothing');
  } finally { await h.cleanup(); }
});

test('AC2 discovery stays on the phone: only the own bundle and own-aci sends reach the network; matching reads phone-synced hashes', async () => {
  const { h } = await requested();
  try {
    await h.deliver(await h.frames(vector.chunks));
    const before = h.requests.length;
    assert.equal(h.sync.matchContact('aGFzaC1ib2I='), '22222222-2222-4222-8222-222222222222');
    assert.equal(h.sync.matchContact('aGFzaC1hbGljZS0y'), '11111111-1111-4111-8111-111111111111');
    assert.equal(h.sync.matchContact('bm90LXN5bmNlZA=='), null, 'a hash the phone did not sync matches nothing');
    assert.equal(h.requests.length, before, 'matching sends nothing');
    const allowed = new Set([`GET /v1/keys/${h.ctx.aci}/1`, `PUT /v1/messages/${h.ctx.aci}`]);
    for (const r of h.requests) assert.ok(allowed.has(`${r.method} ${r.path}`), `${r.method} ${r.path}`);
    assert.ok(!h.requests.some((r) => r.path.includes('discovery') || r.path.includes('contacts')), 'no address-book or discovery upload');
  } finally { await h.cleanup(); }
});

// Another own device (e.g. a second linked computer): msgr-server takes an own-aci batch only when it addresses EVERY other
// own device (storeBatch 409 missing/extra, 410 stale), so a request to the phone alone would be parked on every attempt.
const paths = (h) => h.requests.map((r) => `${r.method} ${r.path}`);
const addressed = (body) => body.messages.map((m) => [m.destinationDeviceId, m.destinationRegistrationId, m.type]);

test('AC1 another own device: the 409 corrects the batch to every other own device; the phone gets the request, the other device the filler, and the snapshot applies', async () => {
  const { h, docs } = await requested({ others: 1 });
  try {
    const [, other] = h.live;
    assert.deepEqual(h.answers, [409, 200], 'the phone-only batch was refused once, the corrected batch stored');
    assert.deepEqual(paths(h), [`GET /v1/keys/${h.ctx.aci}/1`, `PUT /v1/messages/${h.ctx.aci}`, `GET /v1/keys/${h.ctx.aci}/${other.deviceId}`,
      `PUT /v1/messages/${h.ctx.aci}`], 'the missing device\'s bundle was fetched once, before the corrected send');
    assert.deepEqual(addressed(h.sends()[1]), [[1, h.phone.registrationId, 'sync'], [other.deviceId, other.registrationId, 'sync']]);
    assert.deepEqual(docs, [vector.request], 'the phone reads the producer vector\'s request document');
    assert.deepEqual(await h.reads(other), ['{"v":1}'], 'the other own device reads only the filler');
    assert.deepEqual(h.mailbox.counts(), { pending: 0, parked: 1 }, 'only the first, uncorrected request is parked');
    await h.deliver(await h.frames(vector.chunks));
    assert.deepEqual(appliedRows(h), vectorRows);
    assert.equal(h.sync.status().state, 'applied');
    assert.equal(h.armed().length, 0, 'no re-request once applied');
  } finally { await h.cleanup(); }
});

test('AC2 another own device: the corrected set is persisted, so timer re-requests and a restart are stored at once and park nothing more', async () => {
  const { h } = await requested({ others: 1 });
  let h2 = null;
  try {
    const [timer] = h.armed();
    h.clock.now += rerequestAfterMs;
    timer.fn(); await h.settled('timer re-request flushed');
    assert.deepEqual(h.answers, [409, 200, 200], 'the timer re-request addressed both devices first time');
    assert.deepEqual(await h.phoneReads(), [vector.request.replace(String(vector.timestamp), String(vector.timestamp + rerequestAfterMs))]);
    h2 = await h.restart();
    await h2.sync.start(); await h2.settled('restart: re-request flushed');
    assert.deepEqual(h2.answers, [200], 'after a restart the persisted set is addressed directly');
    assert.equal(h2.requests.filter((r) => r.method === 'GET').length, 0, 'the persisted sessions are reused, no bundle fetched');
    assert.deepEqual(h2.mailbox.counts(), { pending: 0, parked: 1 }, 'still only the one first request parked');
    await h2.deliver(await h2.frames(chunkSnapshot(undefined, { timestamp: vector.timestamp + 1 })));
    assert.deepEqual(appliedRows(h2), vectorRows);
  } finally { if (h2) await h2.cleanup(); else await h.cleanup(); }
});

test('AC2 own-device changes: a relinked device (410 stale) gets a fresh session, an unlinked one (409 extra) is dropped; each converges in one corrected send', async () => {
  const { h } = await requested({ others: 1 });
  try {
    const id = h.live[1].deviceId;
    h.live[1] = h.ownDevice(id, 9001);
    h.clock.now += rerequestAfterMs;
    h.armed()[0].fn(); await h.settled('stale re-request');
    assert.deepEqual(h.answers.slice(2), [410, 200]);
    assert.deepEqual(paths(h).slice(4), [`PUT /v1/messages/${h.ctx.aci}`, `GET /v1/keys/${h.ctx.aci}/${id}`, `PUT /v1/messages/${h.ctx.aci}`]);
    assert.deepEqual(addressed(h.sends().at(-1))[1], [id, 9001, 'sync'], 'the relinked device\'s new session is addressed');
    assert.deepEqual(await h.reads(h.live[1]), ['{"v":1}']);
    h.live.splice(1, 1);
    h.clock.now += rerequestAfterMs;
    h.armed()[0].fn(); await h.settled('extra re-request');
    assert.deepEqual(h.answers.slice(4), [409, 200]);
    assert.deepEqual(addressed(h.sends().at(-1)), [[1, h.phone.registrationId, 'sync']], 'the unlinked device is no longer addressed');
    assert.deepEqual(h.mailbox.counts(), { pending: 0, parked: 3 }, 'one parked entry per real change, none per timer tick');
    assert.equal(h.armed().length, 1);
  } finally { await h.cleanup(); }
});

test('AC2 bounded: a missing own device whose bundle is not under the account identity sends nothing more; only the timer retries', async () => {
  const { h } = await requested();
  try {
    h.live.push(signalDevice({ aci: h.ctx.aci, deviceId: h.ctx.deviceId + 1 }));
    h.clock.now += rerequestAfterMs;
    h.armed()[0].fn(); await h.settled('re-request to a ghost-extended set');
    assert.deepEqual(h.answers, [200, 409], 'the corrected batch is never sent: no session to the ghost');
    assert.equal(h.sync.refusals()['foreign-identity'], 1);
    assert.equal(h.armed().length, 1, 'the timer, not a hot loop, retries');
    h.clock.now += rerequestAfterMs;
    h.armed()[0].fn(); await h.settled('timer retry');
    assert.deepEqual(h.answers, [200, 409], 'still nothing sent and nothing more parked');
    assert.equal(h.sync.refusals()['foreign-identity'], 2);
  } finally { await h.cleanup(); }
});

test('AC2 bounded I/O: each chunk persists only itself plus a small progress record, never the chunks received so far', async () => {
  const { h } = await requested();
  try {
    const chunks = chunkSnapshot(undefined, { size: 64 });
    assert.ok(chunks.length >= 20, `a many-chunk response (${chunks.length})`);
    const payloads = chunks.map((c) => JSON.parse(c).data);
    const frames = await h.frames(chunks);
    const sizes = [];
    // MSGR-11.123: the ratchet's own record (inbox/own-session/1) is the session's size, independent of the chunks received.
    const session = (p) => p.ns === 'protocol' || (p.ns === ownSessionNamespace && p.id === ownSessionRecordId(1));
    let sessionSize = null;
    for (const f of frames.slice(0, -1)) {
      const from = h.puts.length;
      await h.deliver([f]);
      const progress = h.puts.slice(from).filter((p) => p.ns === progressNamespace && p.id === progressRecordId);
      assert.equal(progress.length, 1, 'one progress put per chunk');
      for (const data of payloads) assert.ok(!progress[0].json.includes(data), 'the progress record carries no chunk payload');
      for (const p of h.puts.slice(from).filter((x) => !session(x))) assert.ok(p.size <= 1024 + 64 * sizes.length, `put ${p.ns}/${p.id} stays small (${p.size} bytes)`);
      for (const p of h.puts.slice(from).filter((x) => x.ns === ownSessionNamespace && session(x))) {
        sessionSize ??= p.size;
        assert.ok(p.size <= sessionSize + 256, `the session record does not grow with the chunks (${p.size} bytes)`);
      }
      sizes.push(progress[0].size);
    }
    // One processed guid (and one received bit) per chunk: the progress record grows by far less than a chunk's payload.
    assert.ok((sizes.at(-1) - sizes[0]) / (sizes.length - 1) <= 64, `progress growth per chunk ${sizes.at(-1) - sizes[0]} over ${sizes.length - 1}`);
    assert.equal(readApplied(h.store()), null, 'incomplete: nothing applied');
    await h.deliver([frames.at(-1)]);
    assert.deepEqual(appliedRows(h), vectorRows, 'the per-record chunks reassemble into the vector');
  } finally { await h.cleanup(); }
});

test('AC2 bounded retry: unanswered re-requests back off exponentially to a cap, stop after maxUnansweredRequests, and resume on a chunk', async () => {
  const { h } = await requested();
  try {
    for (let i = 0; i < maxUnansweredRequests; i++) {
      const armed = h.armed();
      assert.equal(armed.length, 1, `re-request ${i + 1} armed`);
      assert.equal(armed[0].ms, Math.min(rerequestAfterMs * 2 ** i, maxRerequestMs), `re-request ${i + 1} waits longer than the last`);
      h.clock.now += armed[0].ms;
      armed[0].fn(); await h.settled(`unanswered re-request ${i + 1}`);
    }
    assert.equal(h.sends().length, 1 + maxUnansweredRequests, 'one outbox entry per timer expiry, no more');
    assert.deepEqual(h.armed(), [], 'past the cap nothing more is armed');
    assert.ok(maxRerequestMs <= 3_600_000 && maxUnansweredRequests <= 16, 'a bounded number of unanswered requests');
    // A chunk of a response proves the phone answers: the backoff resets and the timer resumes at the base delay.
    const frames = await h.frames(chunkSnapshot(undefined, { size: 600 }));
    await h.deliver([frames[0]]);
    assert.equal(h.armed().length, 1); assert.equal(h.armed()[0].ms, rerequestAfterMs);
    assert.equal(h.sends().length, 1 + maxUnansweredRequests, 'a chunk sends nothing');
  } finally { await h.cleanup(); }
});

test('AC2 bounded startup: past rememberedEnvelopes inbox sync envelopes, a relaunch replays from the cursor and re-processes none', async () => {
  const { h } = await requested();
  const restarted = [];
  try {
    // More foreign-aci `sync` envelopes than the guid window holds (the relay can push them), then the phone's snapshot.
    const [proto] = await h.frames([vector.chunks[0]], { sourceAci: otherAci });
    const content = JSON.parse(proto).content;
    const fillers = Array.from({ length: rememberedEnvelopes + 80 }, () => syncFrame({ sourceAci: otherAci, content }));
    const before = h.puts.length, opened = h.opens.length;
    for (let i = 0; i < fillers.length; i += 25) await h.deliver(fillers.slice(i, i + 25));
    // A refusal before decryption changed nothing: the burst rewrites no profile record (the cursor lands with the next write).
    assert.equal(syncPuts(h, before).length, 0, 'a foreign-aci burst costs no profile or progress rewrite');
    assert.equal(h.sync.refusals()['foreign-sender'], fillers.length, 'each foreign-aci envelope refused once');
    assert.equal(h.opens.length, opened, 'none was decrypted');
    await h.deliver(await h.frames(vector.chunks));
    assert.deepEqual(appliedRows(h), vectorRows);
    assert.ok(h.mailbox.history().received.filter((e) => e.type === 'sync').length > rememberedEnvelopes, 'the inbox outgrew the guid window');
    let current = h;
    for (const launch of [1, 2]) {
      current = await current.restart(); restarted.push(current);
      await current.sync.start(); await current.settled(`relaunch ${launch}: inbox replayed`);
      assert.equal(syncPuts(current).length, 0, `relaunch ${launch}: nothing re-processed, no profile or progress rewrite`);
      assert.deepEqual(Object.values(current.sync.refusals()).reduce((a, b) => a + b, 0), 0, `relaunch ${launch}: no refusal counted again`);
      assert.equal(current.opens.length, 0, `relaunch ${launch}: no decryption attempted`);
      assert.deepEqual(appliedRows(current), vectorRows);
    }
  } finally { if (restarted.length) await restarted.at(-1).cleanup(); else await h.cleanup(); }
});
