// MSGR-11.123-DESKTOP: an own-device Signal session save writes ONE sealed per-record inbox/own-session/<deviceId> record
// and never re-serializes or re-seals the `protocol` namespace (linked identity, ~100 EC + ~100 Kyber prekey records,
// reuse protection). Through the PRODUCTION path (fixtures/sync/harness.mjs: the real encrypted store linked by the
// production link flow, the delivery session, the coordinator, link-native.ts ownDeviceSessions over real libsignal on
// both ends); writes observed at the store's put (h.puts, or a recording wrapper over the same real store) and as the
// sealed protocol.rec file on disk. The earlier protocol/signal-sessions map stays READABLE (a missing record falls back
// to it); a device's entry is removed from it ONCE, by the save that moves that device's session per record (the map
// dropped as a null tombstone once empty), so no stale SessionRecord stays at rest and no later save rewrites protocol.
// Pre-fix red run: fixtures/sync/prefix-red.mjs -> fixtures/sync/retained/.
// Every wait is on a production settled() signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PreKeySignalMessage } from '@signalapp/libsignal-client';
import { storeDirName } from '../dist/main/device-store.js';
import * as native from '../dist/main/link-native.js';
import { prekeyStateId } from '../dist/main/prekeys.js';
import { decodeKeyBundle } from '../dist/main/sync-codec.js';
import { messagePeers, syncSessions } from '../dist/main/sync-ports.js';
import { readApplied } from '../dist/main/sync.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { privateNeedles } from './fixtures/fake-prekey-deps.mjs';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { pad160, vector } from './fixtures/sync/phone.mjs';

const { signalSessionsRecordId, signalSessionsFormat, usedPrekeysRecordId } = native;
/** The wire id is spelled out here (not imported), so the pre-fix build reaches the write assertions instead of failing to link. */
const ownSessionId = (deviceId) => `own-session/${deviceId}`;
const protocolBytes = (h) => readFile(join(h.linked.s.dir, storeDirName, 'protocol.rec'));
const isPreKey = (content) => { try { PreKeySignalMessage.deserialize(new Uint8Array(Buffer.from(content, 'base64'))); return true; } catch { return false; } };
/** The production own-device session layer over the harness's real store; `log` (when given) records every put it makes. */
const sessionsOf = (h, log = null) => {
  const s = h.store();
  return syncSessions({ ctx: h.context(), store: log ? { get: (ns, id) => s.get(ns, id), put: (ns, id, v) => { log.push({ ns, id }); return s.put(ns, id, v); } } : s });
};
const phoneBundle = (h) => decodeKeyBundle(Buffer.from(JSON.stringify(h.phone.bundleBody())), 1);
/**
 * A store as an earlier build left it: the phone session ONLY in protocol/signal-sessions (msgr-signal-sessions/1). The
 * session is made by the production layer over a scratch backing, then written in that map's exact shape.
 */
async function legacyOnly(h, extra = []) {
  const scratch = new Map();
  const mem = { get: (ns, id) => structuredClone(scratch.get(`${ns}/${id}`)), put: async (ns, id, v) => { scratch.set(`${ns}/${id}`, structuredClone(v)); } };
  const made = syncSessions({ ctx: h.context(), store: mem });
  assert.equal(await made.install(phoneBundle(h)), 'installed');
  const first = await made.seal(1, pad160(Buffer.from('first under the earlier layout')));
  const raw = scratch.get(`inbox/${ownSessionId(1)}`)?.value ?? scratch.get(`protocol/${signalSessionsRecordId}`)?.sessions?.['1'];
  assert.equal(typeof raw, 'string', 'the scratch session exists');
  const legacy = { format: signalSessionsFormat, sessions: Object.fromEntries([[1, raw], ...extra.map((d) => [d, raw])]) };
  await h.store().put('protocol', signalSessionsRecordId, legacy);
  return { first, legacy, raw };
}

test('MSGR-11.123 the own-session record id and format', () => {
  assert.equal(native.ownSessionRecordId?.(2), ownSessionId(2));
  assert.equal(native.ownSessionFormat, 'msgr-own-session/1');
  assert.equal(native.ownSessionNamespace, 'inbox', 'the per-record namespace: one sealed file per record');
});

test('MSGR-11.123 a session-only own-device decrypt and seal serialize and seal no protocol record', async () => {
  const h = await syncHarness();
  try {
    await h.publishPrekeys();
    await h.sync.start(); await h.settled('request queued and flushed');
    await h.phoneReads();
    await h.deliver(await h.frames(vector.chunks));
    assert.ok(readApplied(h.store()), 'the snapshot applied over the session');
    const sealed = await protocolBytes(h), prekeys = h.store().get('protocol', prekeyStateId);
    assert.ok(prekeys.pq.length >= 100 && prekeys.oneTime.length >= 100, 'the protocol namespace holds the full prekey pools');
    const before = h.puts.length;
    const frames = await h.frames([vector.filler]);
    assert.equal(isPreKey(JSON.parse(frames[0]).content), false, 'a SignalMessage: a session-only update, no prekey consumed');
    await h.deliver(frames);
    assert.equal(h.sync.refusals().decrypt, 0, 'decrypted');
    const opened = h.puts.slice(before);
    assert.deepEqual(opened.filter((p) => p.ns === 'protocol').map((p) => p.id), [], 'decrypt: no protocol record serialized or sealed');
    assert.equal(opened.filter((p) => p.ns === 'inbox' && p.id === ownSessionId(1)).length, 1, 'decrypt: exactly one own-session record written');
    const log = [];
    const out = await h.sync.exclusive(() => sessionsOf(h, log).seal(1, pad160(Buffer.from('session-only seal'))));
    assert.equal(isPreKey(out.content), false, 'a SignalMessage');
    assert.equal(await h.phone.open(h.ctx.deviceId, out.content), 'session-only seal', 'the phone decrypts it');
    assert.deepEqual(log, [{ ns: 'inbox', id: ownSessionId(1) }], 'seal: the one own-session record is the only write');
    assert.deepEqual(await protocolBytes(h), sealed, 'the sealed protocol namespace file is byte-identical across both');
    assert.deepEqual(h.store().get('protocol', prekeyStateId), prekeys, 'prekey records untouched');
    assert.equal(h.store().get('protocol', signalSessionsRecordId), undefined, 'the earlier map is never written');
  } finally { await h.cleanup(); }
});

test('MSGR-11.123 positive control: a PreKeySignalMessage decrypt still consumes its key in protocol; its session goes per record', async () => {
  const h = await syncHarness();
  try {
    const upload = await h.publishPrekeys(), id = upload.oneTimePreKeys[0].keyId;
    await h.phone.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
    const frames = await h.frames(vector.chunks);
    assert.equal(PreKeySignalMessage.deserialize(new Uint8Array(Buffer.from(JSON.parse(frames[0]).content, 'base64'))).preKeyId(), id, 'consumes the EC key');
    const before = h.puts.length;
    await h.deliver(frames);
    assert.ok(readApplied(h.store()), 'decrypted and applied');
    const written = h.puts.slice(before);
    // MSGR-11.144-DESKTOP (deliberate pin update): both records now land in ONE putMany, which the harness records as one
    // entry naming both ids; the session-only half above still pins NO protocol write at all.
    assert.deepEqual(written.filter((p) => p.ns === 'protocol').map((p) => p.id), [`${usedPrekeysRecordId},${prekeyStateId}`],
      'key consumption (MSGR-11.122: reuse protection + the private record removed) is the only protocol write');
    assert.ok(written.some((p) => p.ns === 'inbox' && p.id === ownSessionId(1)), 'the new session is its own record');
    assert.equal(h.store().get('protocol', signalSessionsRecordId), undefined, 'the earlier map is never written');
  } finally { await h.cleanup(); }
});

test('MSGR-11.144 N3: a one-time EC consumption re-seals the protocol namespace ONCE, marker and pruned record together', async () => {
  let h = await syncHarness();
  try {
    const upload = await h.publishPrekeys(), id = upload.oneTimePreKeys[0].keyId;
    await h.phone.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
    const frames = await h.frames(vector.chunks), before = h.puts.length;
    await h.deliver(frames);
    assert.ok(readApplied(h.store()), 'decrypted and applied');
    const protocol = h.puts.slice(before).filter((p) => p.ns === 'protocol');
    assert.equal(protocol.length, 1, 'one sealed protocol write per consumption (two before: the marker, then the deletion)');
    assert.deepEqual(protocol[0].id.split(',').sort(), [prekeyStateId, usedPrekeysRecordId].sort(), 'it carries the reuse marker and the pruned record');
    h = await h.restart();
    assert.equal(h.store().get('protocol', usedPrekeysRecordId).oneTime.includes(id), true, 'reuse protection durable');
    assert.equal(h.store().get('protocol', prekeyStateId).oneTime.some((k) => k.id === id), false, 'the consumed private record is gone at rest');
  } finally { await h.cleanup(); }
});

test('MSGR-11.123 migration: a session held only in the earlier map stays readable, and its save removes it from that map once', async () => {
  let h = await syncHarness();
  try {
    const { first } = await legacyOnly(h);
    assert.equal(await sessionsOf(h).hasSession(1), true, 'readable through the fallback');
    assert.equal(await messagePeers({ ctx: h.context(), store: h.store() }).registration(h.ctx.aci, 1), h.phone.registrationId, 'registration() reads it too');
    assert.equal(await h.phone.open(h.ctx.deviceId, first.content), 'first under the earlier layout');
    const log = [];
    const second = await sessionsOf(h, log).seal(1, pad160(Buffer.from('second, saved per record')));
    assert.deepEqual(log, [{ ns: 'inbox', id: ownSessionId(1) }, { ns: 'protocol', id: signalSessionsRecordId }],
      'the save lands per record, then ONE protocol write drops the migrated entry');
    assert.equal(h.store().get('protocol', signalSessionsRecordId), null, 'the emptied earlier map is dropped: no stale SessionRecord at rest');
    const migrated = await protocolBytes(h);
    // The per-record value wins over the stale earlier copy: read from it, this seal would repeat `second`'s counter.
    const later = [];
    const third = await sessionsOf(h, later).seal(1, pad160(Buffer.from('third, from the per-record session')));
    assert.deepEqual(later, [{ ns: 'inbox', id: ownSessionId(1) }], 'a later save writes per record only: the migration ran once');
    assert.deepEqual(await protocolBytes(h), migrated, 'the sealed protocol file is byte-identical after the migration');
    assert.equal(await h.phone.open(h.ctx.deviceId, second.content), 'second, saved per record');
    assert.equal(await h.phone.open(h.ctx.deviceId, third.content), 'third, from the per-record session');
    const stored = h.store().get(native.ownSessionNamespace ?? 'inbox', ownSessionId(1));
    assert.deepEqual(Object.keys(stored), ['format', 'value']);
    assert.equal(stored.format, 'msgr-own-session/1');
    assert.deepEqual(await scanForSecrets(h.linked.s.dir, privateNeedles([Buffer.from(stored.value, 'base64')])), [], 'the record is sealed at rest');
    h = await h.restart();
    assert.equal(await sessionsOf(h).hasSession(1), true, 'readable after a relaunch');
    const relaunched = [];
    const fourth = await sessionsOf(h, relaunched).seal(1, pad160(Buffer.from('fourth, after a relaunch')));
    assert.equal(await h.phone.open(h.ctx.deviceId, fourth.content), 'fourth, after a relaunch');
    assert.deepEqual(relaunched, [{ ns: 'inbox', id: ownSessionId(1) }], 'per record only after a relaunch too');
    assert.equal(h.store().get('protocol', signalSessionsRecordId), null, 'still dropped after a relaunch');
  } finally { await h.cleanup(); }
});

test('MSGR-11.123 migration: only the saved device leaves the earlier map; a leftover entry beside a per-record one goes on the next save', async () => {
  const h = await syncHarness();
  try {
    const { legacy, raw } = await legacyOnly(h, [3]);
    const log = [];
    await sessionsOf(h, log).seal(1, pad160(Buffer.from('device 1 migrates')));
    assert.deepEqual(log, [{ ns: 'inbox', id: ownSessionId(1) }, { ns: 'protocol', id: signalSessionsRecordId }]);
    assert.deepEqual(h.store().get('protocol', signalSessionsRecordId), { format: signalSessionsFormat, sessions: { 3: raw } }, 'device 3 stays in the map');
    assert.equal(await sessionsOf(h).hasSession(3), true, 'device 3 still reads through the fallback');
    // An interrupted migration (the per-record write landed, the map write did not): the stale entry goes on the next save.
    await h.store().put('protocol', signalSessionsRecordId, legacy);
    const again = [];
    await sessionsOf(h, again).seal(1, pad160(Buffer.from('the per-record session wins')));
    assert.deepEqual(again, [{ ns: 'inbox', id: ownSessionId(1) }, { ns: 'protocol', id: signalSessionsRecordId }]);
    assert.deepEqual(h.store().get('protocol', signalSessionsRecordId), { format: signalSessionsFormat, sessions: { 3: raw } }, 'the leftover entry is gone');
  } finally { await h.cleanup(); }
});

test('MSGR-11.123 an off-schema own-session record fails closed and is never overwritten; a null one never falls back', async () => {
  const h = await syncHarness();
  try {
    const { raw } = await legacyOnly(h);
    const off = { format: 'msgr-own-session/0', value: raw };
    await h.store().put('inbox', ownSessionId(1), off);
    const log = [];
    assert.equal(await sessionsOf(h).hasSession(1), false, 'unreadable: no session');
    assert.equal(await sessionsOf(h, log).seal(1, pad160(Buffer.from('never sealed'))), null, 'nothing sealed');
    assert.deepEqual(log, [], 'nothing written');
    assert.deepEqual(h.store().get('inbox', ownSessionId(1)), off, 'never overwritten');
    assert.equal(await messagePeers({ ctx: h.context(), store: h.store() }).registration(h.ctx.aci, 1), null);
    await h.store().put('inbox', ownSessionId(1), null);
    assert.equal(await sessionsOf(h).hasSession(1), false, 'a null record is absent and never falls back to the earlier map');
  } finally { await h.cleanup(); }
});
