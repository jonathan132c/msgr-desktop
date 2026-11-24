// MSGR-11.122: own-device one-time EC prekey consumption through the PRODUCTION initial-sync path (fixtures/sync/harness.mjs),
// split out of test/sync.test.mjs unchanged for the size gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PreKeyRecord, PreKeySignalMessage } from '@signalapp/libsignal-client';
import { ownSessionNamespace, ownSessionRecordId, usedPrekeysRecordId } from '../dist/main/link-native.js';
import { prekeyStateId, rotationIntervalMs } from '../dist/main/prekeys.js';
import { decodeKeyBundle } from '../dist/main/sync-codec.js';
import { syncSessions } from '../dist/main/sync-ports.js';
import { readApplied } from '../dist/main/sync.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { chunkSnapshot, pad160, syncFrame, vector } from './fixtures/sync/phone.mjs';
import { privateNeedles } from './fixtures/fake-prekey-deps.mjs';

const expected = JSON.parse(vector.snapshot);
const appliedRows = (h) => { const a = readApplied(h.store()); return a && { contacts: a.contacts, groups: a.groups, conversations: a.conversations, settings: a.settings }; };
const vectorRows = { contacts: expected.contacts, groups: expected.groups, conversations: expected.conversations, settings: expected.settings };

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

