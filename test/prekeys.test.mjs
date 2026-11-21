// MSGR-12.5-DESKTOP AC1/AC2: linked-device prekey rotation and refill through the production maintenance path
// (maintainPrekeys in dist/main/prekeys.js) against the REAL encrypted device store, with the REAL native libsignal
// generator (link-native.js prekeyNative) signing with a real identity key pair, controlled time (the `now` argument)
// and a controlled msgr-server (fixtures/fake-prekey-deps.mjs) that parses every body with the server's PUT /v1/keys
// rules and reports the one-time pool counts from its own state. No hash-based or length-only key is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KyberPreKeyRecord, PreKeyRecord, PublicKey, SignedPreKeyRecord } from '@signalapp/libsignal-client';
import * as prekeysModule from '../dist/main/prekeys.js';
import { openDeviceStore, storeDirName } from '../dist/main/device-store.js';
import { fakeSecretStore, filesUnder, scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';
import { controlledServer, privateHalves, privateNeedles, sizes, spiedNativeGenerator } from './fixtures/fake-prekey-deps.mjs';
import { ownDeviceSessions, usedPrekeysFormat, usedPrekeysRecordId } from '../dist/main/link-native.js';
import { signalDevice } from './fixtures/sync/phone.mjs';

const { maintainPrekeys, prekeyStateId, refillCount, refillThreshold, poolTarget, rotationIntervalMs, shouldRotateSignedPrekey } = prekeysModule;
const HOUR = 3_600_000, T0 = Date.UTC(2026, 9, 26, 12), DUE = T0 + 48 * HOUR;
const scratch = async (t) => { const dir = await mkdtemp(join(tmpdir(), 'msgr-prekeys-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const sessionFixture = ['peer-7.1', { record: 'CANARY-session-ratchet-prekeys-44e1', counter: 3 }];
const empty = { signed: false, lastResort: false, oneTime: [], pq: [] };
const ok = (rotated, oneTime, pq, published, rotationDueAt) => ({ ok: true, rotated, refilled: { oneTime, pq }, published, rotationDueAt });

/** A real encrypted store holding a valid session, the real native generator and the controlled server. */
async function device(t, serverOptions = {}) {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true);
  t.after(() => opened.store.close());
  await opened.store.put('session', ...sessionFixture);
  const gen = spiedNativeGenerator();
  // The ordering witness: at publish time, re-open the store FROM DISK and record which key ids it already holds.
  const observe = async () => {
    const reopened = await openDeviceStore(dataDir, secretStore);
    if (!reopened.ok) return { ok: false };
    const state = reopened.store.get('protocol', prekeyStateId); reopened.store.close();
    return { ok: true, signed: state?.signed.current.id, lastResort: state?.lastResort.current.id, oneTime: state?.oneTime.map((k) => k.id),
      pq: state?.pq.map((k) => k.id), records: Boolean(state?.signed.current.record) };
  };
  const server = controlledServer({ observe, ...serverOptions });
  // The real store behind a controlled persistence fault: `fault.put(n)` decides whether the n-th maintenance write fails.
  const fault = { put: null, writes: 0 };
  const store = { get: (ns, id) => opened.store.get(ns, id),
    put: async (ns, id, value) => { fault.writes++; if (fault.put?.(fault.writes)) throw new Error('disk full'); return opened.store.put(ns, id, value); } };
  const run = (now, overrides = {}) => maintainPrekeys({ store, generator: gen.generator, publisher: server.publisher, now, ...overrides });
  return { dataDir, secretStore, store: opened.store, fault, gen, server, run, state: () => opened.store.get('protocol', prekeyStateId) };
}
const storeFile = (dataDir, ns) => readFile(join(dataDir, storeDirName, `${ns}.rec`));
const calls = (gen) => ({ signed: gen.spy.signed, oneTime: gen.spy.oneTime, pq: gen.spy.pq });
const leaks = (text, halves) => privateNeedles(halves).filter((n) => text.includes(Buffer.isBuffer(n) ? n.toString('latin1') : n));

test('MSGR-11.122 pending retry excludes consumed EC key', async (t) => {
  const d = await device(t);
  // The server accepts this upload, but its local confirmation cannot land.
  d.fault.put = (n) => n === 2;
  assert.deepEqual(await d.run(T0), { ok: false, reason: 'persist-failed', recoverable: true });
  d.fault.put = null;
  const upload = d.server.spy.uploads[0], id = upload.oneTimePreKeys[0].keyId, before = d.state();
  assert.equal(d.server.pools.oneTime.has(id), true, 'server accepted the key before local confirmation failed');
  const aci = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const phone = signalDevice({ aci, deviceId: 1, identity: d.gen.identity });
  await phone.installFromUpload({ aci, deviceId: 2 }, upload, 4244);
  d.server.consume('oneTime', 1);
  const sessions = ownDeviceSessions({ aci, deviceId: 2, registrationId: 4244, identityKeyPair: d.gen.identity, store: d.store });
  assert.equal((await sessions.open(1, await phone.seal(2, 'pending consumption'))).ok, true, 'real incoming-first native consumption');
  assert.equal(d.state().oneTime.some((k) => k.id === id), false);
  assert.equal(d.state().unpublished.oneTime.includes(id), false);
  const c = calls(d.gen), counts = d.server.spy.countCalls;
  assert.equal((await d.run(T0 + 1)).ok, true);
  const retry = d.server.spy.uploads[1];
  assert.equal(retry.oneTimePreKeys.some((k) => k.keyId === id), false, 'consumed public key never republished');
  assert.equal(JSON.stringify(retry.oneTimePreKeys) === JSON.stringify(upload.oneTimePreKeys.slice(1)), true, 'other pending keys unchanged');
  assert.equal(JSON.stringify(retry.pqOneTimePreKeys) === JSON.stringify(upload.pqOneTimePreKeys), true);
  assert.deepEqual(calls(d.gen), c); assert.equal(d.server.spy.countCalls, counts, 'pending retry generates and counts nothing');
  assert.equal(JSON.stringify(d.state().oneTime) === JSON.stringify(before.oneTime.filter((k) => k.id !== id)), true);
  assert.deepEqual(leaks(JSON.stringify(retry), privateHalves(d.gen.spy.keys)), []);
  assert.deepEqual(await scanForSecrets(d.dataDir, privateNeedles(privateHalves(d.gen.spy.keys))), []);
  d.store.close();
  const reopened = await openDeviceStore(d.dataDir, d.secretStore);
  assert.equal(reopened.ok, true);
  try {
    assert.equal(reopened.store.get('protocol', prekeyStateId).oneTime.some((k) => k.id === id), false);
    assert.equal(reopened.store.get('protocol', prekeyStateId).unpublished.oneTime.includes(id), false);
    assert.equal(reopened.store.get('protocol', usedPrekeysRecordId).oneTime.includes(id), true);
  } finally { reopened.store.close(); }
});

test('MSGR-11.122 allocation skips consumed IDs across wrap', async (t) => {
  const d = await device(t);
  await d.run(T0);
  const before = d.state(), max = prekeysModule.prekeyWire.maxKeyId;
  // These remain reserved even after their EC records have disappeared.
  const used = new Set([max, 1, 2, before.oneTime[0].id]);
  await d.store.put('protocol', usedPrekeysRecordId, { format: usedPrekeysFormat, oneTime: [...used], pq: [] });
  await d.store.put('protocol', prekeyStateId, { ...before, nextId: { ...before.nextId, oneTime: max } });
  d.server.consume('oneTime', 91);
  assert.equal((await d.run(T0 + 1)).ok, true);
  const fresh = d.server.spy.uploads[1].oneTimePreKeys;
  assert.equal(fresh.length, 91);
  assert.equal(fresh.some((k) => used.has(k.keyId)), false, 'used EC IDs cannot be allocated again');
  assert.equal(fresh.every((k) => k.keyId > 2 && k.keyId < max), true, 'allocation wraps past max and skips protected IDs');
  const keptIds = new Set(before.oneTime.map((k) => k.id));
  assert.equal(fresh.some((k) => keptIds.has(k.keyId)), false, 'unconsumed local IDs stay reserved too');
  assert.equal(d.state().oneTime.some((k) => k.id === before.oneTime[0].id), false, 'maintenance repairs a protected record before refill');
  for (const field of ['signed', 'lastResort', 'pq']) assert.equal(JSON.stringify(d.state()[field]) === JSON.stringify(before[field]), true, `${field} unchanged`);
});

test('MSGR-11.122 interrupted EC deletion is repaired before pending publication; failed repair publishes nothing', async (t) => {
  const d = await device(t);
  d.fault.put = (n) => n === 2;
  await d.run(T0); d.fault.put = null;
  const before = d.state(), id = before.oneTime[0].id;
  await d.store.put('protocol', usedPrekeysRecordId, { format: usedPrekeysFormat, oneTime: [id], pq: [] });
  d.fault.put = () => true;
  const c = calls(d.gen), count = d.server.spy.countCalls;
  assert.deepEqual(await d.run(T0 + 1), { ok: false, reason: 'persist-failed', recoverable: true });
  assert.equal(d.server.spy.uploads.length, 1, 'failed repair cannot publish');
  assert.equal(d.state().oneTime.some((k) => k.id === id), true, 'failed write is not disguised by a filtered getter');
  d.fault.put = null;
  assert.equal((await d.run(T0 + 2)).ok, true);
  assert.equal(d.server.spy.uploads[1].oneTimePreKeys.some((k) => k.keyId === id), false);
  assert.equal(d.state().oneTime.some((k) => k.id === id), false);
  assert.deepEqual(calls(d.gen), c); assert.equal(d.server.spy.countCalls, count);
  assert.equal(JSON.stringify(d.state().oneTime) === JSON.stringify(before.oneTime.filter((k) => k.id !== id)), true);
});

test('MSGR-11.144 N3 a backing without putMany keeps the marker-first order; maintenance repairs the interrupted deletion', async (t) => {
  const d = await device(t);
  assert.equal((await d.run(T0)).ok, true);
  const upload = d.server.spy.uploads[0], id = upload.oneTimePreKeys[0].keyId;
  const aci = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const phone = signalDevice({ aci, deviceId: 1, identity: d.gen.identity });
  await phone.installFromUpload({ aci, deviceId: 2 }, upload, 4244);
  const protocolWrites = [];
  const structural = { get: (ns, key) => d.store.get(ns, key), put: async (ns, key, value) => {
    if (ns === 'protocol') protocolWrites.push(key);
    if (key === prekeyStateId) throw new Error('disk full');
    return d.store.put(ns, key, value);
  } };
  const sessions = ownDeviceSessions({ aci, deviceId: 2, registrationId: 4244, identityKeyPair: d.gen.identity, store: structural });
  assert.equal((await sessions.open(1, await phone.seal(2, 'interrupted deletion'))).ok, false, 'a failed deletion fails the decrypt');
  assert.deepEqual(protocolWrites, [usedPrekeysRecordId, prekeyStateId], 'reuse protection first, then the deletion');
  assert.equal(d.store.get('protocol', usedPrekeysRecordId).oneTime.includes(id), true, 'the marker landed');
  assert.equal(d.state().oneTime.some((k) => k.id === id), true, 'the private record stays until maintenance');
  // A second sender (a fresh base key) sealing to the same one-time prekey: the marker alone must refuse the reuse.
  const second = signalDevice({ aci, deviceId: 7, identity: d.gen.identity });
  await second.installFromUpload({ aci, deviceId: 2 }, upload, 4244);
  const content = await second.seal(2, 'second sender, same one-time prekey');
  const reuse = ownDeviceSessions({ aci, deviceId: 2, registrationId: 4244, identityKeyPair: d.gen.identity, store: d.store });
  assert.deepEqual(await reuse.open(7, content), { ok: false, reason: 'decrypt' }, 'the marker blocks a second decrypt while the record is still stored');
  assert.equal(d.state().oneTime.some((k) => k.id === id), true, 'the refused decrypt left the record for maintenance');
  assert.equal(d.store.get('protocol', usedPrekeysRecordId).oneTime.includes(id), true);
  assert.equal((await d.run(T0 + 1)).ok, true);
  assert.equal(d.state().oneTime.some((k) => k.id === id), false, 'maintenance repaired the deletion from the marker');
});

test('MSGR-11.122 unreadable used-key protection refuses maintenance without overwriting private state', async (t) => {
  const d = await device(t);
  await d.run(T0);
  const before = await snapshotTree(d.dataDir), uploads = d.server.spy.uploads.length;
  // An invalid durable marker must never be treated as an empty used set during EC allocation or cleanup.
  await d.store.put('protocol', usedPrekeysRecordId, { format: usedPrekeysFormat, oneTime: ['bad'], pq: [] });
  const protectedTree = await snapshotTree(d.dataDir);
  assert.deepEqual(await d.run(DUE), { ok: false, reason: 'state-unreadable', recoverable: false });
  assert.deepEqual(await snapshotTree(d.dataDir), protectedTree);
  assert.equal(d.server.spy.uploads.length, uploads);
  assert.notDeepEqual(protectedTree, before, 'the malformed-marker canary reached real storage');
});

/** n bundle fetches per one-time pool, each key then consumed here: the ids join protocol/prekeys-used as link-native.ts markUsed writes them. */
async function consumeAndMark(d, n) {
  const ids = { oneTime: [...d.server.pools.oneTime.keys()].slice(0, n), pq: [...d.server.pools.pqOneTime.keys()].slice(0, n) };
  d.server.consume('oneTime', n); d.server.consume('pqOneTime', n);
  const prior = d.store.get('protocol', usedPrekeysRecordId) ?? { oneTime: [], pq: [] };
  await d.store.put('protocol', usedPrekeysRecordId, { format: usedPrekeysFormat, oneTime: [...prior.oneTime, ...ids.oneTime], pq: [...prior.pq, ...ids.pq] });
  return ids;
}
test('MSGR-11.63 repeated refill keeps local EC and PQ pools bounded', async (t) => {
  const d = await device(t);
  assert.equal((await d.run(T0)).ok, true);
  const used = { oneTime: new Set(), pq: new Set() }, sealed = [(await storeFile(d.dataDir, 'protocol')).length];
  for (let cycle = 1; cycle <= 4; cycle++) {
    const before = d.state(), ids = await consumeAndMark(d, 95);
    for (const pool of ['oneTime', 'pq']) for (const id of ids[pool]) used[pool].add(id);
    // Each refill appends poolTarget - serverCount = 95 fresh keys per pool (refillCount); consumed ones must leave.
    assert.deepEqual(await d.run(T0 + cycle * HOUR), ok(false, 95, 95, true, DUE));
    const s = d.state();
    for (const pool of ['oneTime', 'pq']) {
      assert.ok(s[pool].length <= poolTarget, `cycle ${cycle}: persisted ${pool} pool holds ${s[pool].length} > ${poolTarget} records`);
      assert.equal(s[pool].some((k) => used[pool].has(k.id)), false, `cycle ${cycle}: no consumed ${pool} record kept`);
      const kept = before[pool].filter((k) => !used[pool].has(k.id));
      assert.equal(JSON.stringify(s[pool].slice(0, kept.length)) === JSON.stringify(kept), true, `cycle ${cycle}: unconsumed ${pool} records byte-identical`);
    }
    assert.deepEqual(s.unpublished, empty);
    for (const field of ['signed', 'lastResort']) assert.equal(JSON.stringify(s[field]) === JSON.stringify(before[field]), true, `${field} unchanged`);
    sealed.push((await storeFile(d.dataDir, 'protocol')).length);
  }
  // Only the used-id marker grows (a few bytes per consumed id); one kept Kyber record alone is several KiB.
  assert.ok(sealed.at(-1) - sealed[0] < 32 * 1024, `the sealed protocol record grew ${sealed.join(' -> ')} bytes`);
});
test('MSGR-11.63 pending retry excludes consumed PQ key', async (t) => {
  const d = await device(t);
  d.fault.put = (n) => n === 2; // the server accepts the upload; its local confirmation cannot land
  assert.deepEqual(await d.run(T0), { ok: false, reason: 'persist-failed', recoverable: true });
  d.fault.put = null;
  const upload = d.server.spy.uploads[0], id = upload.pqOneTimePreKeys[0].keyId, before = d.state();
  const aci = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const phone = signalDevice({ aci, deviceId: 1, identity: d.gen.identity });
  await phone.installFromUpload({ aci, deviceId: 2 }, upload, 4244, { oneTimePq: true });
  d.server.consume('oneTime', 1); d.server.consume('pqOneTime', 1);
  const sessions = ownDeviceSessions({ aci, deviceId: 2, registrationId: 4244, identityKeyPair: d.gen.identity, store: d.store });
  assert.equal((await sessions.open(1, await phone.seal(2, 'pq consumption'))).ok, true, 'real incoming-first native consumption of a one-time Kyber key');
  assert.equal(d.store.get('protocol', usedPrekeysRecordId).pq.includes(id), true, 'markKyberPreKeyUsed recorded the one-time Kyber id');
  const c = calls(d.gen), counts = d.server.spy.countCalls;
  assert.equal((await d.run(T0 + 1)).ok, true);
  const retry = d.server.spy.uploads[1];
  assert.equal(retry.pqOneTimePreKeys.some((k) => k.keyId === id), false, 'consumed Kyber public key never republished');
  assert.equal(JSON.stringify(retry.pqOneTimePreKeys) === JSON.stringify(upload.pqOneTimePreKeys.slice(1)), true, 'other pending Kyber keys unchanged');
  assert.deepEqual(calls(d.gen), c); assert.equal(d.server.spy.countCalls, counts, 'pending retry generates and counts nothing');
  assert.equal(JSON.stringify(d.state().pq) === JSON.stringify(before.pq.filter((k) => k.id !== id)), true, 'only the consumed Kyber record left');
  assert.equal(d.state().unpublished.pq.includes(id), false);
  // The established session still decrypts with the record gone (libsignal never reloads a consumed one-time key).
  assert.equal((await sessions.open(1, await phone.seal(2, 'after pruning'))).ok, true, 'retained-session decryption unchanged');
});
for (const [label, at, rotated] of [['by the one-time refill', T0 + 1, false], ['by a rotation or the refill', DUE, true]]) {
  test(`MSGR-11.63 a consumed pq id is never reallocated ${label}`, async (t) => {
    const d = await device(t);
    await d.run(T0);
    const before = d.state(), id = before.pq[0].id;
    await d.store.put('protocol', usedPrekeysRecordId, { format: usedPrekeysFormat, oneTime: [], pq: [id] });
    // Point the next Kyber allocation (the rotated last-resort key, else the one-time refill) straight at the consumed id.
    await d.store.put('protocol', prekeyStateId, { ...before, nextId: { ...before.nextId, pq: id } });
    d.server.consume('pqOneTime', 91);
    const result = await d.run(at);
    assert.equal(result.ok && result.rotated === rotated && result.refilled.pq === 91, true);
    const s = d.state();
    assert.equal(s.pq.some((k) => k.id === id), false, 'the consumed record is pruned and never minted again');
    assert.notEqual(s.lastResort.current.id, id, 'a consumed id never becomes a last-resort id');
    assert.equal(d.server.spy.uploads[1].pqOneTimePreKeys.some((k) => k.keyId === id), false, 'a consumed id is never published again');
  });
}

test('MSGR-11.118: already-aborted maintenance leaves a pending upload untouched without reading, generating or publishing', async (t) => {
  const { dataDir, run, gen, server, state } = await device(t, { mode: 'fail-always' });
  assert.equal((await run(T0)).reason, 'publish-failed');
  const pending = state(), before = await snapshotTree(dataDir), generated = calls(gen);
  const countCalls = server.spy.countCalls, uploads = server.spy.uploads.length;
  const controller = new AbortController(); controller.abort();
  let reads = 0, writes = 0;
  assert.deepEqual(await run(T0 + 1, { signal: controller.signal, store: {
    get: () => { reads++; throw new Error('unexpected read'); }, put: async () => { writes++; },
  } }), { ok: false, reason: 'stopped', recoverable: false });
  assert.equal(reads, 0); assert.equal(writes, 0);
  assert.deepEqual(calls(gen), generated); assert.equal(server.spy.countCalls, countCalls); assert.equal(server.spy.uploads.length, uploads);
  assert.deepEqual(state(), pending); assert.deepEqual(await snapshotTree(dataDir), before);
});
test('MSGR-11.118: cancellation after counts is payload-free and stops before any native generation or persistence', async (t) => {
  const { run, gen, state } = await device(t);
  const controller = new AbortController(); let published = false;
  const result = await run(T0, { signal: controller.signal, publisher: {
    counts: async () => { controller.abort(); return { oneTime: 0, pqOneTime: 0 }; },
    publish: async () => { published = true; return { ok: true }; },
  } });
  assert.deepEqual(result, { ok: false, reason: 'stopped', recoverable: false });
  assert.deepEqual(calls(gen), { signed: 0, oneTime: 0, pq: 0 }); assert.equal(state(), undefined); assert.equal(published, false);
});

test('canary: the byte and upload scanners find a planted REAL private key (the absence checks are not vacuous)', async (t) => {
  const dir = await scratch(t), gen = spiedNativeGenerator();
  await gen.generator.generateOneTimePrekeys([1]);
  const [half] = privateHalves(gen.spy.keys);
  await writeFile(join(dir, 'planted.bin'), Buffer.concat([Buffer.from('x'), half]));
  await writeFile(join(dir, 'planted.json'), JSON.stringify({ k: half.toString('base64') }));
  assert.equal((await scanForSecrets(dir, privateNeedles([half]))).length, 2, 'raw bytes and base64 are each seen');
  assert.ok(leaks(JSON.stringify({ k: half.toString('hex') }), [half]).length > 0);
});
test('rotation and refill decisions: 48 hours by elapsed time; refill only when the server count is below 10', () => {
  assert.equal(rotationIntervalMs, 48 * HOUR); assert.equal(refillThreshold, 10); assert.equal(poolTarget, 100, 'the server pool cap');
  assert.equal(shouldRotateSignedPrekey(T0, DUE - 1), false); assert.equal(shouldRotateSignedPrekey(T0, DUE), true);
  assert.equal(shouldRotateSignedPrekey(T0, T0 - HOUR), false, 'a backward clock never rotates');
  assert.equal(refillCount(10), 0); assert.equal(refillCount(11), 0); assert.equal(refillCount(9), 91); assert.equal(refillCount(0), 100);
});
test('first maintenance generates natively verified keys and publishes a server-accepted body with no private material', async (t) => {
  const { run, gen, server, state } = await device(t);
  assert.deepEqual(await run(T0), ok(true, 100, 100, true, DUE));
  assert.deepEqual(server.spy.verdicts, [204], 'the counterpart server parser accepted the body');
  const [body] = server.spy.uploads;
  assert.deepEqual(Object.keys(body), ['identityKey', 'signedPreKey', 'pqLastResortPreKey', 'oneTimePreKeys', 'pqOneTimePreKeys']);
  assert.ok(Buffer.from(body.identityKey, 'base64').equals(gen.identityKey));
  const identity = PublicKey.deserialize(new Uint8Array(gen.identityKey));
  const spk = Buffer.from(body.signedPreKey.publicKey, 'base64');
  assert.equal(spk.length, sizes.ecPublic);
  assert.ok(identity.verify(new Uint8Array(spk), new Uint8Array(Buffer.from(body.signedPreKey.signature, 'base64'))), 'XEdDSA over the serialized key');
  for (const k of [body.pqLastResortPreKey, ...body.pqOneTimePreKeys]) {
    const raw = Buffer.from(k.publicKey, 'base64');
    assert.equal(raw.length, sizes.kemWire, 'Kyber travels raw, without the 0x08 type byte');
    assert.ok(identity.verify(new Uint8Array(Buffer.concat([Buffer.of(0x08), raw])), new Uint8Array(Buffer.from(k.signature, 'base64'))));
  }
  assert.equal(body.oneTimePreKeys.length, 100); assert.equal(body.pqOneTimePreKeys.length, 100);
  // The stored records are real libsignal records whose public halves are exactly what was published.
  const s = state();
  assert.equal(SignedPreKeyRecord.deserialize(new Uint8Array(Buffer.from(s.signed.current.record, 'base64'))).id(), body.signedPreKey.keyId);
  assert.ok(Buffer.from(KyberPreKeyRecord.deserialize(new Uint8Array(Buffer.from(s.lastResort.current.record, 'base64'))).publicKey().serialize())
    .subarray(1).equals(Buffer.from(body.pqLastResortPreKey.publicKey, 'base64')));
  assert.ok(Buffer.from(PreKeyRecord.deserialize(new Uint8Array(Buffer.from(s.oneTime[0].record, 'base64'))).publicKey().serialize())
    .equals(Buffer.from(body.oneTimePreKeys[0].publicKey, 'base64')));
  const text = JSON.stringify(body), halves = privateHalves(gen.spy.keys);
  assert.equal(halves.length, 202);
  assert.deepEqual(leaks(text, halves), [], 'no private byte, hex or base64 in the upload');
  assert.doesNotMatch(text, /record|private|secret/i);
});
test('controlled time at 47h59m59.999s does not rotate, reads the counts only, changes no byte and publishes nothing', async (t) => {
  const { dataDir, run, gen, server, store, secretStore } = await device(t);
  await run(T0);
  const before = await snapshotTree(dataDir), c = calls(gen);
  assert.deepEqual(await run(DUE - 1), ok(false, 0, 0, false, DUE));
  assert.deepEqual(calls(gen), c); assert.equal(server.spy.uploads.length, 1);
  assert.deepEqual(await snapshotTree(dataDir), before, 'no byte changed');
  store.close();
  const reopened = await openDeviceStore(dataDir, secretStore);
  assert.equal(reopened.store.get('protocol', prekeyStateId).signed.current.createdAt, T0, 'state survives a restart');
  reopened.store.close();
});
test('crossing 48 hours rotates the signed EC and last-resort PQ prekeys natively and publishes them; sessions untouched', async (t) => {
  const { dataDir, run, gen, server, state } = await device(t);
  await run(T0);
  const first = state(), sessionBytes = await storeFile(dataDir, 'session');
  assert.deepEqual(await run(DUE), ok(true, 0, 0, true, DUE + 48 * HOUR));
  const next = state(), body = server.spy.uploads[1];
  assert.notEqual(next.signed.current.id, first.signed.current.id);
  assert.deepEqual(next.signed.previous, first.signed.current, 'the previous signed prekey is retained for in-flight sessions');
  assert.deepEqual(next.lastResort.previous, first.lastResort.current);
  assert.equal(gen.spy.signed, 2); assert.equal(gen.spy.oneTime, 1, 'rotation does not regenerate the one-time pool');
  assert.deepEqual([body.signedPreKey.keyId, body.pqLastResortPreKey.keyId], [next.signed.current.id, next.lastResort.current.id]);
  assert.deepEqual(body.oneTimePreKeys, []); assert.deepEqual(body.pqOneTimePreKeys, []);
  assert.equal(SignedPreKeyRecord.deserialize(new Uint8Array(Buffer.from(next.signed.current.record, 'base64'))).timestamp(), DUE);
  assert.equal(server.spy.current.signedPreKey.keyId, next.signed.current.id, 'the server now holds the rotated key');
  assert.deepEqual(next.unpublished, empty);
  assert.deepEqual(await storeFile(dataDir, 'session'), sessionBytes, 'the session namespace is byte-identical');
});
test('an interrupted rotation publish retries the SAME durably recorded key pairs after a restart, without regenerating', async (t) => {
  const { dataDir, run, gen, server, state, secretStore } = await device(t);
  await run(T0);
  const first = state(), sessionBytes = await storeFile(dataDir, 'session');
  server.spy.mode = 'fail-once';
  assert.deepEqual(await run(DUE), { ok: false, reason: 'publish-failed', recoverable: true });
  const afterFail = state();
  assert.deepEqual(afterFail.signed.previous, first.signed.current, 'the server-confirmed signed prekey is still held');
  assert.equal(afterFail.unpublished.signed, true); assert.equal(afterFail.unpublished.lastResort, true);
  const restarted = await openDeviceStore(dataDir, secretStore);
  assert.deepEqual(restarted.store.get('protocol', prekeyStateId), afterFail, 'the pending publication and new records survive a restart');
  assert.deepEqual(restarted.store.get('session', sessionFixture[0]), sessionFixture[1]);
  restarted.store.close();
  const c = calls(gen), countCalls = server.spy.countCalls;
  assert.deepEqual(await run(DUE + HOUR), ok(false, 0, 0, true, DUE + 48 * HOUR));
  assert.deepEqual(calls(gen), c, 'the retry regenerates nothing');
  assert.equal(server.spy.countCalls, countCalls, 'a pending retry reads no counts');
  assert.deepEqual(server.spy.uploads[2], server.spy.uploads[1], 'the retry republishes the identical body');
  assert.deepEqual(state().unpublished, empty);
  assert.deepEqual(await storeFile(dataDir, 'session'), sessionBytes);
  assert.equal((await run(DUE + 2 * HOUR)).published, false, 'nothing is republished once confirmed');
});
test('a rejected (400) or thrown publication stays unconfirmed and keeps every key', async (t) => {
  const { run, server, gen, state } = await device(t, { mode: 'throw-once' });
  assert.deepEqual(await run(T0), { ok: false, reason: 'publish-failed', recoverable: true });
  assert.equal(state().unpublished.oneTime.length, 100);
  assert.equal((await run(T0 + 1)).published, true); assert.equal(gen.spy.oneTime, 1);
  assert.deepEqual(server.spy.uploads[1], server.spy.uploads[0]);
  server.spy.mode = 'reject-400';
  assert.deepEqual((await run(DUE)).reason, 'publish-failed');
  assert.equal(state().unpublished.signed, true, 'a rejected upload is never marked confirmed');
});
test('publication failing past the next 48 hours never rotates away the key the server last confirmed', async (t) => {
  const { run, server, gen, state } = await device(t);
  await run(T0);
  const confirmed = state().signed.current;
  server.spy.mode = 'fail-always';
  await run(DUE); await run(T0 + 96 * HOUR); await run(T0 + 150 * HOUR);
  assert.equal(gen.spy.signed, 2, 'no second rotation while the first is unconfirmed');
  assert.deepEqual(state().signed.previous, confirmed);
  server.spy.mode = 'ok';
  assert.equal((await run(T0 + 151 * HOUR)).rotated, false);
  assert.equal((await run(T0 + 152 * HOUR)).rotated, true, 'the overdue rotation happens once the previous one is confirmed');
});
test('server count 10: no one-time or PQ key is generated, nothing is published and no byte changes', async (t) => {
  const { dataDir, run, gen, server } = await device(t);
  await run(T0);
  server.consume('oneTime', 90); server.consume('pqOneTime', 90);
  const before = await snapshotTree(dataDir), c = calls(gen);
  assert.deepEqual(await run(T0 + HOUR), ok(false, 0, 0, false, DUE));
  assert.deepEqual(calls(gen), c); assert.equal(server.spy.uploads.length, 1);
  assert.deepEqual(await snapshotTree(dataDir), before);
});
test('server count 9: both pools are topped up to 100 with fresh native keys and only the new public keys are published', async (t) => {
  const { run, gen, server, state } = await device(t);
  await run(T0);
  const kept = state();
  server.consume('oneTime', 91); server.consume('pqOneTime', 91);
  assert.deepEqual(await run(T0 + HOUR), ok(false, 91, 91, true, DUE));
  const s = state(), body = server.spy.uploads[1];
  assert.deepEqual(s.oneTime.slice(0, 100), kept.oneTime, 'locally held records are kept (a peer may still use them)');
  for (const pool of [s.oneTime, s.pq]) assert.equal(new Set(pool.map((k) => k.id)).size, pool.length, 'ids never collide');
  assert.deepEqual(body.oneTimePreKeys.map((k) => k.keyId), s.oneTime.slice(100).map((k) => k.id));
  assert.deepEqual(body.pqOneTimePreKeys.map((k) => k.keyId), s.pq.slice(100).map((k) => k.id));
  assert.deepEqual(server.spy.verdicts, [204, 204]);
  assert.deepEqual([server.pools.oneTime.size, server.pools.pqOneTime.size], [100, 100], 'the server cap is never exceeded');
  assert.equal(gen.spy.oneTime, 2); assert.equal(gen.spy.pq, 3, 'first run: last-resort + one-time PQ; refill: one-time PQ');
});
test('pools refill independently: one-time 9 with PQ 10 refills only the one-time pool', async (t) => {
  const { run, server } = await device(t);
  await run(T0);
  server.consume('oneTime', 91); server.consume('pqOneTime', 90);
  assert.deepEqual(await run(T0 + HOUR), ok(false, 91, 0, true, DUE));
  assert.deepEqual(server.spy.uploads[1].pqOneTimePreKeys, []);
});
test('the matching private records are persisted encrypted BEFORE publication is attempted', async (t) => {
  const { dataDir, run, gen, server, state } = await device(t);
  await run(T0);
  server.consume('oneTime', 91); server.consume('pqOneTime', 91);
  server.spy.mode = 'fail-always';
  await run(DUE);
  const s = state(), seen = server.spy.observations.at(-1);
  assert.equal(seen.ok, true, 'the publisher re-opened the store from disk at call time');
  assert.deepEqual([seen.signed, seen.lastResort], [s.signed.current.id, s.lastResort.current.id]);
  assert.deepEqual(seen.oneTime, s.oneTime.map((k) => k.id)); assert.deepEqual(seen.pq, s.pq.map((k) => k.id));
  assert.equal(seen.records, true);
  const files = await filesUnder(dataDir);
  assert.deepEqual(await scanForSecrets(dataDir, privateNeedles(privateHalves(gen.spy.keys))), [], 'no private byte, hex or base64 on disk');
  assert.deepEqual(files.filter((f) => f.path.endsWith('.tmp')), []);
});
test('a controlled persistence failure publishes nothing; after the store recovers the keys are generated and published once', async (t) => {
  const { run, server, fault, gen } = await device(t);
  fault.put = () => true;
  assert.deepEqual(await run(T0), { ok: false, reason: 'persist-failed', recoverable: true });
  assert.equal(server.spy.uploads.length, 0, 'no public key exists without its private half');
  fault.put = null;
  assert.equal((await run(T0 + 1)).published, true);
  assert.equal(server.spy.uploads.length, 1); assert.equal(gen.spy.signed, 2, 'the unpersisted keys were discarded, never published');
});
test('a failure after persisting but before confirmation keeps the keys pending across a restart and recovers', async (t) => {
  const { run, server, fault, state } = await device(t);
  await run(T0);
  server.consume('oneTime', 95);
  const base = fault.writes;
  fault.put = (n) => n === base + 2; // the persist lands, the post-confirmation write fails
  assert.deepEqual(await run(T0 + HOUR), { ok: false, reason: 'persist-failed', recoverable: true });
  fault.put = null;
  const pending = state().unpublished.oneTime;
  assert.equal(pending.length, 95, 'the confirm never landed, so the refill is still pending');
  assert.equal((await run(T0 + 2 * HOUR)).published, true);
  assert.deepEqual(server.spy.uploads[2], server.spy.uploads[1], 'the same keys are resent; the server replaces them by keyId');
  assert.equal(server.pools.oneTime.size, 100);
});
for (const [label, corrupt] of [
  ['a truncated public key', (kind, k) => (kind === 'oneTime' ? { ...k, publicKey: k.publicKey.subarray(0, 31) } : k)],
  ['a well-formed public key that is not the record\'s', (kind, k) => (kind === 'oneTime' ? { ...k, publicKey: Uint8Array.from([5, ...k.publicKey.subarray(1).reverse()]) } : k)],
  ['a 64-byte signature that does not verify', (kind, k) => (kind === 'signed' ? { ...k, signature: new Uint8Array(64).fill(7) } : k)],
  ['a Kyber key with a flipped byte', (kind, k) => (kind === 'pq' ? { ...k, publicKey: Uint8Array.from(k.publicKey, (b, i) => (i === 500 ? b ^ 1 : b)) } : k)],
  ['a record that is not a libsignal record', (kind, k) => (kind === 'signed' ? { ...k, record: new Uint8Array(40).fill(1) } : k)],
  ['an id other than the one requested', (kind, k) => (kind === 'pq' ? { ...k, id: k.id + 1000 } : k)],
]) {
  test(`generator output with ${label} is refused by native verification before anything is persisted or published`, async (t) => {
    const { dataDir, run, gen, server, state } = await device(t);
    gen.spy.corrupt = corrupt;
    const before = await snapshotTree(dataDir);
    assert.deepEqual(await run(T0), { ok: false, reason: 'invalid-key-material', recoverable: false });
    assert.deepEqual(await snapshotTree(dataDir), before); assert.equal(state(), undefined); assert.equal(server.spy.uploads.length, 0);
  });
}
test('a native generator failure or unreadable/missing counts fail closed and recoverably, writing nothing', async (t) => {
  for (const [setup, reason] of [[(c) => { c.gen.spy.fail = 'pq'; }, 'generator-failed'], [(c) => { c.server.spy.countsMode = 'throw'; }, 'counts-failed'],
    [(c) => { c.server.spy.countsMode = 'malformed'; }, 'counts-failed']]) {
    const c = await device(t);
    setup(c);
    assert.deepEqual(await c.run(T0), { ok: false, reason, recoverable: true });
    assert.equal(c.state(), undefined); assert.equal(c.server.spy.uploads.length, 0);
  }
});
test('an unreadable prekey state is refused and never overwritten (no key replaced over existing state)', async (t) => {
  const { dataDir, run, gen, server, store } = await device(t);
  await store.put('protocol', prekeyStateId, { version: 1 });
  const before = await snapshotTree(dataDir);
  assert.deepEqual(await run(T0), { ok: false, reason: 'state-unreadable', recoverable: false });
  assert.deepEqual(await snapshotTree(dataDir), before); assert.equal(gen.spy.signed, 0); assert.equal(server.spy.uploads.length, 0);
});
test('maintenance, failures and refusals log nothing', async (t) => {
  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, method, (...args) => logged.push(args));
  const { run, gen } = await device(t, { mode: 'throw-once' });
  await run(T0); await run(T0 + 1);
  gen.spy.corrupt = (kind, k) => ({ ...k, publicKey: new Uint8Array(1) });
  assert.equal((await run(DUE)).reason, 'invalid-key-material');
  assert.deepEqual(logged, []);
});
test('the prekey module reaches no network, renderer or account-creation surface on its own', async () => {
  const source = await readFile(new URL('../dist/main/prekeys.js', import.meta.url), 'utf8');
  const network = /node:(https?|net|tls|dgram|http2)\b|from ['"]electron['"]|\bnet\.request\b|https?:\/\/|\bfetch\(/;
  assert.match("await fetch('x')", network, 'canary: the network scan flags a fetch');
  assert.doesNotMatch(source, network); assert.doesNotMatch(source, /recovery|backup[-_ ]?key|regist|console\.|libsignal-client/i);
});
