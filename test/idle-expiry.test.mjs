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
import { createMailbox, maxSentHistory, outboxFormat, prepareMailboxStore } from '../dist/main/outbox.js';
import { batch, recipient } from './fixtures/delivery/harness.mjs';
import { snapshotTree } from './fixtures/fake-secret-store.mjs';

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
// MSGR-11.116-DESKTOP: the relay may accept the upgrade and then close it 4403/4401, so opening alone renews nothing;
// a socket renews only at an end that is not a revocation (and through the periodic check while open). renewingPorts
// reacts to `opened` in a reaction registered before the test's own and would ask for a renewal synchronously inside
// it, so awaiting the socket's `opened` (inUse() true proves the reaction ran) is the signal that the opened path ran.
for (const code of [4403, 4401]) {
  test(`MSGR-11.116 R1: opened then ${code} renews through neither the opened nor the ended path`, async () => {
    const { base, sockets } = fakeBase('linked'), uses = [];
    const r = renewingPorts(base, async () => { uses.push('use'); });
    const wrapped = r.ports.watch({ username: 'u', password: 'p' });
    sockets[0].open();
    await within(wrapped.opened, `${code}: opened signal delivered`);
    assert.equal(r.inUse(), true, 'the opened path ran');
    assert.deepEqual(uses, [], 'the authenticated upgrade alone renews nothing');
    const end = { kind: 'revoked', code, opened: true, openMs: 5 };
    sockets[0].finish(end);
    assert.deepEqual(await within(wrapped.ended, `${code}: revocation handled`), end);
    assert.deepEqual(uses, [], 'the revocation end renews nothing either');
    assert.equal(r.inUse(), false);
  });
}
test('MSGR-11.116 R2: production composition: opened then 4403 leaves lastUseAt unchanged; only highWater advances', async () => {
  const f = fakeIdle(), { base, sockets } = fakeBase('linked');
  let uses = 0;
  const idle = createIdleExpiry({ ...f.ports, inUse: () => r.inUse() });
  const r = renewingPorts(base, () => { uses++; return idle.recordUse(); });
  const initial = structuredClone(f.stored());
  const wrapped = r.ports.watch({ username: 'u', password: 'p' });
  at(f, 10); sockets[0].open();
  await within(wrapped.opened, 'opened signal delivered');
  assert.equal(r.inUse(), true);
  assert.equal(uses, 0, 'no renewingPorts callback on open');
  at(f, 10, minute); sockets[0].finish({ kind: 'revoked', code: 4403, opened: true, openMs: minute });
  await within(wrapped.ended, '4403 handled');
  assert.equal(r.inUse(), false);
  assert.equal(uses, 0, 'no ended-path renewal callback');
  assert.deepEqual(f.writes, [], 'nothing persisted by the socket');
  assert.equal(await within(idle.check(), 'high-water persisted after revocation'), 'ok');
  assert.deepEqual(f.stored(), { ...initial, highWater: T0 + 10 * dayMs + minute }, 'lastUseAt unchanged: no renewal');
  assert.equal(uses, 0);
  assert.deepEqual(f.expiries, []);
});
test('MSGR-11.116 R2: the periodic check still renews while an authenticated socket stays open', async () => {
  const f = fakeIdle(), { base, sockets } = fakeBase('linked');
  const idle = createIdleExpiry({ ...f.ports, inUse: () => r.inUse() });
  const r = renewingPorts(base, () => idle.recordUse());
  const wrapped = r.ports.watch({ username: 'u', password: 'p' });
  at(f, 10); sockets[0].open();
  await within(wrapped.opened, 'opened signal delivered');
  at(f, 11);
  assert.equal(await within(idle.check(), 'periodic use persisted while open'), 'ok');
  assert.deepEqual(f.stored(), { format: idleUseFormat, lastUseAt: T0 + 11 * dayMs, highWater: T0 + 11 * dayMs });
});
for (const answer of ['network', 'revoked']) {
  test(`MSGR-11.116 R3: refused upgrades and ${answer} probes renew nothing`, async () => {
    const { base, sockets } = fakeBase(answer), uses = [];
    const r = renewingPorts(base, async () => { uses.push('use'); });
    for (let i = 0; i < 3; i++) {
      const wrapped = r.ports.watch({ username: 'u', password: 'p' });
      sockets[i].finish({ kind: 'network', code: 1006, opened: false, openMs: 0 });
      await within(wrapped.ended, `refused upgrade ${i} handled`);
      assert.equal(await within(r.ports.probe({ username: 'u', password: 'p' }), `probe ${i} answered`), answer);
    }
    assert.deepEqual(uses, [], `refused upgrades + probe ${answer}: no renewal`);
    assert.equal(r.inUse(), false);
  });
}
test('MSGR-11.116 R3: an ordinary socket renews once, at its non-revocation end', async () => {
  const { base, sockets } = fakeBase('linked'), uses = [];
  let endedRenewed;
  const endedUse = new Promise((resolve) => { endedRenewed = resolve; });
  const r = renewingPorts(base, async () => { uses.push('use'); endedRenewed(); });
  const wrapped = r.ports.watch({ username: 'u', password: 'p' });
  sockets[0].open(); await within(wrapped.opened, 'ordinary opened signal');
  assert.deepEqual(uses, [], 'opening alone renews nothing'); assert.equal(r.inUse(), true);
  sockets[0].finish({ kind: 'network', code: 1006, opened: true, openMs: 5 });
  await within(endedUse, 'ordinary ended renewal callback');
  await within(wrapped.ended, 'ordinary end handled');
  assert.deepEqual(uses, ['use'], 'its end renews'); assert.equal(r.inUse(), false);
});
test('MSGR-11.116 R3: a linked probe renews without making a socket in use', async () => {
  const { base } = fakeBase('linked'), uses = [];
  let recorded;
  const observed = new Promise((resolve) => { recorded = resolve; });
  const r = renewingPorts(base, async () => { uses.push('use'); recorded(); });
  assert.equal(await within(r.ports.probe({ username: 'u', password: 'p' }), 'linked probe answered'), 'linked');
  await within(observed, 'linked probe renewal callback');
  assert.deepEqual(uses, ['use']);
  assert.equal(r.inUse(), false);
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

test('MSGR-11.120 main-equivalent idle ports persist renewal and clock high-water at equal byte cost with 1- and 50-item retained batches', async (t) => {
  const sizes = [];
  for (const count of [1, 50]) {
    const s = await freshStore();
    try {
      const entries = Array.from({ length: maxSentHistory + 6 }, (_, n) => ({ id: `idle-cost-${n}`, destinationAci: recipient, timestamp: n,
        messages: Array.from({ length: count }, (_, i) => ({ ...batch(n, i + 1)[0], content: Buffer.alloc(256, n).toString('base64') })), state: 'sent', reason: null }));
      await s.store.put('session', 'outbox', { format: outboxFormat, entries });
      await prepareMailboxStore(s.store); // Same barrier that main.ts awaits before exposing idle's store ports.
      const m = createMailbox(() => s.store), history = m.history();
      let wall = T0, mono = 0, socketOpen = true;
      const ports = { linked: () => true, read: () => s.store.get(idleUseNamespace, idleUseRecordId),
        write: (r) => s.store.put(idleUseNamespace, idleUseRecordId, r), now: () => wall, monotonic: () => mono,
        inUse: () => socketOpen, expire: async () => { assert.fail('authenticated use cannot expire'); } };
      const idle = createIdleExpiry(ports); await idle.recordUse();
      const measured = [];
      for (let n = 0; n < 3; n++) {
        const before = await snapshotTree(s.dir); wall += dayMs; mono += dayMs;
        assert.equal(await idle.check(), 'ok');
        assert.equal(ports.read().lastUseAt, wall, 'authenticated open socket renews through production check()');
        const renewed = await snapshotTree(s.dir); socketOpen = false; wall += dayMs; mono += dayMs;
        assert.equal(await idle.check(), 'ok');
        assert.equal(ports.read().lastUseAt, wall - dayMs); assert.equal(ports.read().highWater, wall);
        const checked = await snapshotTree(s.dir);
        for (const [a, b] of [[before, renewed], [renewed, checked]]) {
          assert.deepEqual(Object.keys(b).filter((path) => a[path] !== b[path]), ['/device-store/session.rec']);
          measured.push(b['/device-store/session.rec'].length / 2);
        }
        assert.deepEqual(m.history(), history); socketOpen = true;
      }
      sizes.push(measured); t.diagnostic(`batch=${count}, idle session ciphertext bytes=${measured.join(',')}`);
      const persisted = ports.read(); s.store.close();
      const reopened = await s.reopen(); assert.equal(reopened.ok, true);
      try {
        assert.deepEqual(reopened.store.get(idleUseNamespace, idleUseRecordId), persisted);
        assert.deepEqual(createMailbox(() => reopened.store).history(), history);
        wall -= 10 * dayMs; mono = 0;
        const restart = createIdleExpiry({ ...ports, inUse: () => false, read: () => reopened.store.get(idleUseNamespace, idleUseRecordId),
          write: (r) => reopened.store.put(idleUseNamespace, idleUseRecordId, r) });
        assert.deepEqual(restart.status(), { state: 'ok', daysLeft: 44 }, 'persisted high-water survives clock rollback and restart');
      } finally { reopened.store.close(); }
    } finally { await s.cleanup(); }
  }
  assert.deepEqual(sizes[1], sizes[0], 'retained batch volume has no effect on the actual rewritten session ciphertext sizes');
});
