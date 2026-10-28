// MSGR-12.10-DESKTOP AC1/AC2: the 45-day idle clock. The warning starts at exactly day 38, expiry at exactly day 45, and
// neither a wall-clock change nor a reconnect attempt can renew it: only authenticated contact (renewingPorts) does.
// Driven through the production dist/main/idle-expiry.js with injected wall and monotonic clocks (never Date.now), over
// an in-memory record port and, where the store's own guarantees matter, the real encrypted device store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { storeDirName } from '../dist/main/device-store.js';
import { checkIntervalMs, createIdleExpiry, dayMs, expireAfterDays, idleUseFields, idleUseFormat, idleUseNamespace, idleUseRecordId,
  idlePhase, renewingPorts, validIdleRecord, warnAfterDays } from '../dist/main/idle-expiry.js';
import { freshStore } from './fixtures/provisioning/flow.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const T0 = Date.UTC(2026, 9, 1);
const minute = 60 * 1000;
/** Controlled ports over one in-memory record; `clock` is mutated by the test. */
function fakeIdle({ record = { format: idleUseFormat, lastUseAt: T0, highWater: T0 }, missing = false, linked = true, hold = false } = {}) {
  const clock = { wall: T0, mono: 0 }, writes = [], expiries = [];
  let stored = missing ? undefined : structuredClone(record), release = null, expired;
  // The expiry's own signal: resolves when the shared wipe is first entered.
  const entered = within(new Promise((r) => { expired = r; }), 'idle expiry entered');
  entered.catch(() => undefined);
  const ports = { linked: () => linked, read: () => structuredClone(stored), write: async (r) => { writes.push(structuredClone(r)); stored = structuredClone(r); },
    now: () => clock.wall, monotonic: () => clock.mono,
    // The shared wipe: when it completes this computer is no longer linked. `hold`: it stays in flight until release().
    expire: () => {
      expiries.push(clock.wall); expired();
      const done = () => { linked = false; };
      return hold ? new Promise((r) => { release = () => { done(); r(); }; }) : Promise.resolve().then(done);
    } };
  return { clock, writes, expiries, entered, ports, stored: () => stored, release: () => release?.(), idle: createIdleExpiry(ports),
    restart: () => createIdleExpiry(ports), setLinked: (v) => { linked = v; } };
}
const at = (f, days, delta = 0) => { f.clock.wall = T0 + days * dayMs + delta; };

test('the policy constants: warn from day 38, expire at day 45, checked hourly', () => {
  assert.deepEqual([warnAfterDays, expireAfterDays, dayMs, checkIntervalMs], [38, 45, 86400000, 3600000]);
  assert.deepEqual([idleUseNamespace, idleUseRecordId, idleUseFormat], ['session', 'idle-use', 'msgr-idle-use/1']);
  assert.deepEqual([...idleUseFields], ['format', 'lastUseAt', 'highWater']);
});
test('AC1: no early warning before day 38; the warning holds from exactly day 38 until expiry', () => {
  const f = fakeIdle();
  at(f, 0); assert.deepEqual(f.idle.status(), { state: 'ok', daysLeft: 45 });
  at(f, 38, -minute); assert.deepEqual(f.idle.status(), { state: 'ok', daysLeft: 8 }, 'day 37.999: still the normal footer');
  at(f, 38); assert.deepEqual(f.idle.status(), { state: 'warning', daysLeft: 7 }, 'exactly 38 days: the warning');
  at(f, 44, 12 * 60 * minute); assert.deepEqual(f.idle.status(), { state: 'warning', daysLeft: 1 });
  at(f, 45, -minute); assert.deepEqual(f.idle.status(), { state: 'warning', daysLeft: 1 }, 'one minute before expiry');
  at(f, 45); assert.deepEqual(f.idle.status(), { state: 'expired', daysLeft: 0 });
  assert.equal(f.writes.length, 0, 'status() is read-only: it writes nothing and renews nothing');
});
test('AC2: at exactly day 45 the check enters the expiry exactly once, even with checks in flight together', async () => {
  const f = fakeIdle({ hold: true });
  at(f, 45, -minute);
  assert.equal(await f.idle.check(), 'warning'); assert.deepEqual(f.expiries, []);
  at(f, 45);
  const first = f.idle.check(), second = f.idle.check();
  await f.entered;
  assert.equal(f.expiries.length, 1, 'one expiry for two concurrent checks');
  f.release();
  const [a, b] = await Promise.all([first, second]);
  // The second check either joined the expiry in flight ('expired') or, its serialized decision landing after the
  // wipe finished, found this computer no longer linked ('unlinked'); either way it never starts a second expiry.
  assert.equal(a, 'expired'); assert.ok(b === 'expired' || b === 'unlinked', b);
  assert.equal(f.expiries.length, 1, 'one expiry for two concurrent checks');
  assert.equal(await f.idle.check(), 'unlinked', 'after the wipe: not linked, no second expiry');
  assert.equal(f.expiries.length, 1);
  assert.equal(f.stored().lastUseAt, T0, 'expiry never renews the record');
});
test('AC2: a wall clock moved BACK while running cannot shorten the idle time or stop it growing', async () => {
  const f = fakeIdle();
  at(f, 44); f.clock.mono = 1000;
  assert.equal(await f.idle.check(), 'warning');
  assert.deepEqual(f.stored(), { format: idleUseFormat, lastUseAt: T0, highWater: T0 + 44 * dayMs }, 'the high-water is persisted, lastUseAt untouched');
  // The user sets the clock 30 days back; one real day passes (the monotonic clock is not affected).
  at(f, 14); f.clock.mono += dayMs;
  assert.equal(await f.idle.check(), 'expired', 'day 45 by the monotonic anchor, though the wall clock reads day 15');
  assert.equal(f.expiries.length, 1);
});
test('AC2: a wall clock moved BACK across a restart does not renew: the encrypted high-water holds the elapsed time', async () => {
  const f = fakeIdle();
  at(f, 44); await f.idle.check();
  const restarted = f.restart();
  at(f, 14); f.clock.mono = 0;
  assert.deepEqual(restarted.status(), { state: 'warning', daysLeft: 1 }, 'still day 44: no fabricated renewal');
  assert.equal(await restarted.check(), 'warning');
  assert.equal(f.stored().lastUseAt, T0);
});
test('AC2: a wall clock moved FORWARD renews nothing; it only brings expiry sooner', async () => {
  const f = fakeIdle();
  at(f, 30); assert.equal(await f.idle.check(), 'ok');
  at(f, 50); assert.equal(await f.idle.check(), 'expired');
  assert.equal(f.stored().lastUseAt, T0, 'lastUseAt is written only by recordUse()');
});
test('recordUse() is the only renewal and stamps the EFFECTIVE time (never a rolled-back wall clock)', async () => {
  const f = fakeIdle();
  at(f, 40); await f.idle.check();
  at(f, 10); f.clock.mono = 0;
  await f.restart().recordUse();
  assert.deepEqual(f.stored(), { format: idleUseFormat, lastUseAt: T0 + 40 * dayMs, highWater: T0 + 40 * dayMs });
  assert.deepEqual(f.restart().status(), { state: 'ok', daysLeft: 45 });
});
test('a missing record on a linked store (linked before 12.10) is initialized once at the launch check', async () => {
  const f = fakeIdle({ missing: true });
  at(f, 3);
  assert.deepEqual(f.idle.status(), { state: 'ok', daysLeft: 45 });
  assert.equal(f.writes.length, 0);
  assert.equal(await f.idle.check(), 'ok');
  assert.deepEqual(f.writes, [{ format: idleUseFormat, lastUseAt: T0 + 3 * dayMs, highWater: T0 + 3 * dayMs }]);
});
test('an off-schema record fails closed: it reads as expired, a renewal never overwrites it, and the check expires', async () => {
  for (const record of [{ format: 'tampered' }, { format: idleUseFormat, lastUseAt: T0, highWater: T0, extra: 1 },
    { format: idleUseFormat, lastUseAt: T0 + 1, highWater: T0 }, { format: idleUseFormat, lastUseAt: '1', highWater: T0 },
    { highWater: T0, lastUseAt: T0, format: idleUseFormat }, null, [], 7]) {
    const f = fakeIdle({ record });
    assert.equal(validIdleRecord(record), false, JSON.stringify(record));
    assert.deepEqual(f.idle.status(), { state: 'expired', daysLeft: 0 });
    await f.idle.recordUse();
    assert.equal(f.writes.length, 0, 'no renewal over an unreadable record');
    assert.equal(await f.idle.check(), 'expired'); await f.entered;
    assert.equal(f.expiries.length, 1);
  }
});
test('unlinked: inert (no status, no write, no expiry)', async () => {
  const f = fakeIdle({ missing: true, linked: false });
  at(f, 99);
  assert.deepEqual(f.idle.status(), { state: 'unlinked', daysLeft: 0 });
  assert.equal(await f.idle.check(), 'unlinked'); await f.idle.recordUse();
  assert.deepEqual([f.writes.length, f.expiries.length], [0, 0]);
});
test('the pure phase uses the high-water as a floor', () => {
  const record = { format: idleUseFormat, lastUseAt: T0, highWater: T0 + 40 * dayMs };
  assert.deepEqual(idlePhase(record, T0), { phase: 'warning', daysLeft: 5 });
  assert.deepEqual(idlePhase(record, T0 + 45 * dayMs), { phase: 'expired', daysLeft: 0 });
});
test('an open authenticated socket is use: the periodic check records it', async () => {
  const f = fakeIdle();
  const idle = createIdleExpiry({ ...f.ports, inUse: () => true });
  at(f, 40);
  assert.equal(await idle.check(), 'ok');
  assert.equal(f.stored().lastUseAt, T0 + 40 * dayMs);
});

// Renewal evidence: only authenticated contact.
function fakeBase(probeAnswer) {
  const sockets = [];
  const base = { context: () => ({ state: 'unlinked' }), probe: async () => probeAnswer, markUnlink: async () => {}, deleteDevice: async () => 204,
    wipe: async () => {}, delay: async () => {},
    watch: () => { let finish, open; const s = { ended: new Promise((r) => { finish = r; }), opened: new Promise((r) => { open = r; }), close: () => {} };
      sockets.push({ socket: s, finish, open }); return s; } };
  return { base, sockets };
}
// The wrapper records use synchronously inside the very reactions it adds to the socket's own promises, so awaiting
// those promises (ended, opened, the probe answer) is the signal: their earlier-registered reactions have run.
test('AC2: reconnect attempts that never authenticated renew nothing; an opened socket and a linked probe do', async () => {
  for (const answer of ['network', 'revoked']) {
    const { base, sockets } = fakeBase(answer), uses = [];
    const r = renewingPorts(base, async () => { uses.push('use'); });
    for (let i = 0; i < 3; i++) {
      const wrapped = r.ports.watch({ username: 'u', password: 'p' });
      sockets[i].finish({ kind: 'network', code: 1006, opened: false, openMs: 0 });
      await wrapped.ended; assert.equal(await r.ports.probe({ username: 'u', password: 'p' }), answer);
    }
    assert.deepEqual(uses, [], `refused upgrades + probe ${answer}: no renewal`);
    assert.equal(r.inUse(), false);
  }
  const { base, sockets } = fakeBase('linked'), uses = [];
  const r = renewingPorts(base, async () => { uses.push('use'); });
  const wrapped = r.ports.watch({ username: 'u', password: 'p' });
  sockets[0].open(); await sockets[0].socket.opened;
  assert.deepEqual(uses, ['use'], 'the authenticated upgrade renews'); assert.equal(r.inUse(), true);
  sockets[0].finish({ kind: 'network', code: 1006, opened: true, openMs: 5 }); await wrapped.ended;
  assert.deepEqual(uses, ['use', 'use'], 'its end renews again'); assert.equal(r.inUse(), false);
  await r.ports.probe({ username: 'u', password: 'p' });
  assert.equal(uses.length, 3, 'a probe the server answered as linked renews');
  const revoked = r.ports.watch({ username: 'u', password: 'p' });
  sockets[1].finish({ kind: 'revoked', code: 4403, opened: true, openMs: 5 }); await revoked.ended;
  assert.equal(uses.length, 3, 'a revocation close renews nothing');
});

// The real encrypted store: the record is AES-GCM sealed and bound to its namespace.
test('the record lives only as ciphertext in the store; a flipped ciphertext byte makes the store unopenable (no renewal path)', async () => {
  const s = await freshStore();
  try {
    const record = { format: idleUseFormat, lastUseAt: T0, highWater: T0 + 3 * dayMs };
    await s.store.put(idleUseNamespace, idleUseRecordId, record);
    const file = join(s.dir, storeDirName, `${idleUseNamespace}.rec`);
    const bytes = await readFile(file);
    assert.ok(!bytes.includes(Buffer.from(idleUseFormat)) && !bytes.includes(Buffer.from(String(T0))), 'no plaintext on disk');
    const reopened = await s.reopen(); assert.equal(reopened.ok, true);
    assert.deepEqual(reopened.store.get(idleUseNamespace, idleUseRecordId), record); reopened.store.close();
    bytes[bytes.length - 1] ^= 1; await writeFile(file, bytes);
    const tampered = await s.reopen();
    assert.deepEqual([tampered.ok, tampered.reason], [false, 'store-unreadable']);
  } finally { await s.cleanup(); }
});
