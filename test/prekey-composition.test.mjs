// MSGR-12.5-DESKTOP AC1/AC4: the PRODUCTION composition (prekey-ports.ts prekeyProvisioning + prekeys.ts scheduler, as
// main.ts wires them). A device linked through the production link flow (fixtures/provisioning/flow.mjs: real native
// adapter, real encrypted store) gets the real libsignal generator signing with ITS linked identity and the
// authenticated PUT /v1/keys publisher; an unlinked, unreadable or unconfigured device gets nothing and sends nothing.
// The network edge is a controlled `send` port answering like msgr-server (bodies parsed by the counterpart transcription).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PublicKey } from '@signalapp/libsignal-client';
import { readLinkedDevice, linkedDeviceRecordId } from '../dist/main/identity-adapter.js';
import { linkNative, prekeyNative, usedPrekeysRecordId } from '../dist/main/link-native.js';
import { keyCountsPath, keysPath, parseKeyCounts, prekeyProvisioning, prekeyPublisher } from '../dist/main/prekey-ports.js';
import { maintainPrekeys, maintenanceIntervalMs, nextMaintenanceDelay, prekeyStateId, schedulePrekeys } from '../dist/main/prekeys.js';
import { capabilities } from '../dist/main/security.js';
import { httpsAuthed } from '../dist/main/unlink-ports.js';
import { snapshotTree } from './fixtures/fake-secret-store.mjs';
import { freshStore, linkHarness, phoneEnvelope } from './fixtures/provisioning/flow.mjs';
import { aci } from './fixtures/provisioning/phone.mjs';
import { serverDeviceAuth, serverParse } from './fixtures/prekeys/server-parse.mjs';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { vector } from './fixtures/sync/phone.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const HOUR = 3_600_000, T0 = Date.UTC(2026, 9, 26, 12), DUE = T0 + 48 * HOUR, origin = 'https://chat.example.test';
const json = (value) => new Uint8Array(Buffer.from(JSON.stringify(value)));

function barrier() {
  let enter, release;
  const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
  return { entered, release, pause: async () => { enter(); await released; } };
}
const wait = (promise, name) => within(promise, `MSGR-11.122 ${name}`, 60000);

for (const path of ['own', 'peer']) for (const stage of ['counts', 'generation', 'publication']) for (const first of ['maintenance', 'consumption']) {
  test(`MSGR-11.122 maintenance cannot restore a consumed EC record (${path}, held ${stage}, ${first} first)`, async () => {
    const f = path === 'peer' ? await messagesFixture() : null;
    let h = f?.h ?? await syncHarness();
    let current = f, job = null, hold = null;
    const gate = barrier(), order = [];
    try {
      const upload = await h.publishPrekeys(), id = upload.oneTimePreKeys[0].keyId;
      const sender = f ? f.device(alice, 1) : h.phone;
      await sender.installFromUpload({ aci: h.ctx.aci, deviceId: h.ctx.deviceId }, upload, h.ctx.registrationId);
      const frames = f ? [await f.frame(sender, textDoc(h.clock.now, 'serialized consumption'))] : await h.frames(vector.chunks);
      const pair = h.ctx.identityKeyPair(), native = prekeyNative(pair); pair.fill(0);
      const paused = async (name) => { if (stage === name) { order.push(`${name} entered`); await gate.pause(); order.push(`${name} released`); } };
      const absent = () => {
        const state = h.store().get('protocol', prekeyStateId);
        assert.equal(state.oneTime.some((k) => k.id === id), false, 'record absent from real persisted state');
        assert.equal(state.unpublished.oneTime.includes(id), false);
        assert.equal(h.store().get('protocol', usedPrekeysRecordId).oneTime.includes(id), true);
      };
      const run = () => h.maintainPrekeys({ generator: { ...native, generateOneTimePrekeys: async (ids) => {
        await paused('generation'); return native.generateOneTimePrekeys(ids);
      } }, publisher: {
        counts: async () => { if (first === 'consumption') absent(); await paused('counts'); return { oneTime: 9, pqOneTime: 100 }; },
        publish: async (body) => {
          await paused('publication');
          assert.equal(body.oneTimePreKeys.some((k) => k.keyId === id), false, 'maintenance never republishes the consumed/previously confirmed EC key');
          order.push('published'); return { ok: true };
        },
      } }).then((result) => { order.push('maintenance finished'); assert.equal(result.ok, true); });
      if (first === 'maintenance') {
        job = run();
        await wait(gate.entered, `${path} maintenance held at ${stage}`);
        const opens = f ? f.decrypts.length : h.opens.length;
        h.push(frames);
        await wait(h.session.settled(), `${path} inbox persisted and receive queued`);
        assert.equal(f ? f.decrypts.length : h.opens.length, opens, 'native receive cannot enter while maintenance holds the queue');
        gate.release();
      } else {
        // Queue the actual receive before maintenance, while a named lane barrier prevents either from starting.
        const lane = barrier(); hold = { release: lane.release, done: h.sync.exclusive(() => lane.pause()) };
        await wait(lane.entered, 'session queue held before incoming receive');
        h.push(frames);
        await wait(h.session.settled(), `${path} inbox persisted before maintenance queues`);
        job = run(); hold.release();
        await wait(gate.entered, `${path} consumed before ${stage}`);
        absent(); gate.release();
      }
      await wait(job, `${path} maintenance finished`);
      await wait(f ? f.settled('consumption finished') : h.settled('consumption finished'), `${path} consumption finished`);
      if (f) assert.equal((await f.transcript('Alice Liddell')).some((row) => row.text === 'serialized consumption'), true);
      else assert.equal(h.sync.status().state, 'applied');
      absent();
      assert.deepEqual(order, [`${stage} entered`, `${stage} released`, 'published', 'maintenance finished']);
      if (f) { current = await f.relaunch(); h = current.h; } else h = await h.restart();
      absent();
    } finally {
      gate.release(); hold?.release();
      await wait(Promise.allSettled([job, hold?.done].filter(Boolean)), 'owned maintenance and lane barriers settled');
      if (current) await current.cleanup(); else await h.cleanup();
    }
  });
}

test('MSGR-11.122 stopped maintenance resolves the active store inside the session queue', async () => {
  const h = await syncHarness(), lane = barrier();
  let store = h.store(), reads = 0, queued;
  const entered = new Promise((resolve) => { queued = resolve; });
  const held = h.sync.exclusive(() => lane.pause());
  const scheduler = schedulePrekeys({ now: () => T0, timer: () => { assert.fail('stopped scheduler cannot rearm'); },
    run: () => {
      const tick = h.sync.exclusive(async () => {
        const active = store;
        if (!active) return null;
        reads++; return maintainPrekeys({ store: active, now: T0 });
      });
      queued(); return tick;
    } });
  let tick = null, stopping = null;
  try {
    await wait(lane.entered, 'queue held before scheduler tick');
    tick = scheduler.kick(); await wait(entered, 'scheduler tick queued');
    store = null; stopping = scheduler.stop(); lane.release();
    await wait(Promise.all([held, tick, stopping]), 'stopped queued tick finished');
    assert.equal(reads, 0, 'a tick queued before wipe never acquires the old store afterward');
    assert.equal(h.store().get('protocol', prekeyStateId), undefined);
  } finally {
    lane.release(); await wait(Promise.allSettled([held, tick, stopping, scheduler.stop()].filter(Boolean)), 'shutdown test owned jobs settled');
    await h.cleanup();
  }
});

/** A controlled msgr-server behind the AuthedSend port: records every request, answers counts and PUT like the server. */
function serverPort({ putStatus = 204 } = {}) {
  const requests = [], held = { oneTime: 0, pqOneTime: 0 };
  const send = async (method, path, auth, body) => {
    requests.push({ method, path, auth, body });
    if (method === 'GET' && path === keyCountsPath) return { status: 200, body: json(held) };
    if (method === 'PUT' && path === keysPath) {
      const verdict = serverParse(body);
      if (verdict.status !== 204) return { status: 400, body: json({ error: { code: 'VALIDATION_FAILED', message: verdict.message } }) };
      if (putStatus === 204) { held.oneTime += verdict.upload.oneTimePreKeys.length; held.pqOneTime += verdict.upload.pqOneTimePreKeys.length; }
      return { status: putStatus, body: new Uint8Array(0) };
    }
    return { status: 404, body: new Uint8Array(0) };
  };
  return { send, requests, held };
}
async function linkedDevice(t) {
  const s = await freshStore();
  t.after(() => s.cleanup());
  const h = linkHarness({ store: s.store });
  const phone = phoneEnvelope(await h.flow.newCode());
  h.channels[0].deliver(phone.frame);
  assert.equal((await h.flow.settled()).state, 'ready-for-initial-sync');
  return { s, phone, context: readLinkedDevice(s.store, linkNative) };
}

test('AC1/AC4: a linked device composes the real native generator with ITS linked identity and the authenticated publisher', async (t) => {
  const { s, phone, context } = await linkedDevice(t);
  const port = serverPort();
  const provisioned = prekeyProvisioning({ store: s.store, native: linkNative, origin, send: port.send });
  assert.ok(provisioned.generator && provisioned.publisher, 'a provisioned device has a real generator and publisher');
  assert.ok(Buffer.from(provisioned.generator.identityKey()).equals(context.identityPublicKey()));
  const result = await maintainPrekeys({ store: s.store, now: T0, ...provisioned });
  assert.equal(result.ok, true); assert.equal(result.published, true);
  assert.deepEqual(port.requests.map((r) => `${r.method} ${r.path}`), ['GET /v1/keys/count', 'PUT /v1/keys']);
  for (const r of port.requests) assert.deepEqual(r.auth, context.deviceAuth(), 'every request carries this device\'s auth');
  const header = `Basic ${Buffer.from(`${context.deviceAuth().username}:${context.deviceAuth().password}`).toString('base64')}`;
  assert.deepEqual(serverDeviceAuth(header)?.aci, aci); assert.equal(serverDeviceAuth(header)?.deviceId, context.deviceId);
  const body = JSON.parse(port.requests[1].body);
  assert.equal(serverParse(port.requests[1].body).status, 204, 'the server parser accepts the production body');
  const identity = PublicKey.deserialize(new Uint8Array(context.identityPublicKey()));
  assert.ok(identity.verify(new Uint8Array(Buffer.from(body.signedPreKey.publicKey, 'base64')), new Uint8Array(Buffer.from(body.signedPreKey.signature, 'base64'))),
    'signed by the identity the phone provisioned');
  const text = port.requests[1].body;
  for (const secret of [phone.identity, phone.identity.subarray(-32)]) {
    assert.ok(!text.includes(secret.toString('base64')) && !text.includes(secret.toString('hex')), 'no identity private material in the upload');
  }
  assert.ok(!text.includes(context.deviceAuth().password), 'the device password never enters a body');
  assert.equal(s.store.get('protocol', prekeyStateId).unpublished.oneTime.length, 0);
});
test('AC4: an unlinked device fails closed: nothing composed, no request, no byte written', async (t) => {
  const s = await freshStore(); t.after(() => s.cleanup());
  const port = serverPort(), before = await snapshotTree(s.dir);
  const provisioned = prekeyProvisioning({ store: s.store, native: linkNative, origin, send: port.send });
  assert.deepEqual(provisioned, {});
  assert.deepEqual(await maintainPrekeys({ store: s.store, now: T0, ...provisioned }), { ok: false, reason: 'not-provisioned', recoverable: true });
  assert.deepEqual(port.requests, []); assert.deepEqual(await snapshotTree(s.dir), before);
});
test('AC4: an unconfigured build or an unreadable linked record composes nothing and sends nothing', async (t) => {
  const { s } = await linkedDevice(t);
  const port = serverPort();
  for (const bad of ['', 'http://chat.example.test', 'not a url']) {
    assert.deepEqual(prekeyProvisioning({ store: s.store, native: linkNative, origin: bad, send: port.send }), {}, bad);
  }
  const good = s.store.get('protocol', linkedDeviceRecordId);
  const pair = Buffer.from(good.identityKeyPair, 'base64'); pair[12] ^= 1;
  await s.store.put('protocol', linkedDeviceRecordId, { ...good, identityKeyPair: pair.toString('base64') });
  assert.deepEqual(prekeyProvisioning({ store: s.store, native: linkNative, origin, send: port.send }), {});
  assert.equal(linkNative.prekeys(new Uint8Array(10)), null, 'the native adapter refuses a malformed identity pair');
  assert.deepEqual(port.requests, []);
});
test('AC3: only a 204 confirms; malformed, unauthenticated, rejected and network-failed uploads stay unconfirmed', async () => {
  const auth = { username: `${aci}.2`, password: 'p'.repeat(32) };
  for (const status of [200, 400, 401, 409, 500]) {
    assert.deepEqual(await prekeyPublisher(async () => ({ status, body: new Uint8Array(0) }), auth).publish({}), { ok: false }, String(status));
  }
  assert.deepEqual(await prekeyPublisher(async () => { throw new Error('socket hang up'); }, auth).publish({}), { ok: false });
  assert.deepEqual(await prekeyPublisher(async () => ({ status: 204, body: new Uint8Array(0) }), auth).publish({}), { ok: true });
  await assert.rejects(prekeyPublisher(async () => ({ status: 401, body: json({ oneTime: 1, pqOneTime: 1 }) }), auth).counts());
  await assert.rejects(httpsAuthed('http://chat.example.test')('PUT', keysPath, auth, '{}'), /request refused/, 'https only, refused before any socket');
});
test('AC2: the server-reported counts are read strictly ({oneTime, pqOneTime}, non-negative integers only)', () => {
  assert.deepEqual(parseKeyCounts(json({ oneTime: 9, pqOneTime: 10 })), { oneTime: 9, pqOneTime: 10 });
  for (const bad of [{ oneTime: 9 }, { oneTime: -1, pqOneTime: 0 }, { oneTime: 1.5, pqOneTime: 0 }, { oneTime: '9', pqOneTime: 0 },
    { oneTime: 1, pqOneTime: 1, extra: 1 }, [1, 2], null]) assert.equal(parseKeyCounts(json(bad)), null, JSON.stringify(bad));
  assert.equal(parseKeyCounts(new Uint8Array(Buffer.from('{'))), null);
});
test('AC1: the production scheduler wakes exactly when the rotation falls due: no rotation at 47h59m59.999s, rotation at 48h', async (t) => {
  const { s } = await linkedDevice(t);
  const port = serverPort();
  let clock = T0, armed = null, signal = null;
  const results = [];
  const scheduler = schedulePrekeys({ now: () => clock,
    run: async () => { const r = await maintainPrekeys({ store: s.store, now: clock, ...prekeyProvisioning({ store: s.store, native: linkNative, origin, send: port.send }) }); results.push(r); return r; },
    timer: (fn, ms) => { armed = { fn, ms }; signal?.(); return () => { if (armed?.fn === fn) armed = null; }; } });
  t.after(() => scheduler.stop());
  const nextArm = () => new Promise((resolve) => { signal = resolve; });
  await scheduler.kick();
  assert.equal(results[0].rotated, true); assert.equal(armed.ms, maintenanceIntervalMs, 'at most an hour between ticks');
  clock = DUE - 1;
  await scheduler.kick();
  assert.equal(results[1].rotated, false, '47h59m59.999s does not rotate');
  assert.equal(armed.ms, 1, 'the next tick is armed for the exact moment the rotation falls due');
  clock += armed.ms;
  const fired = nextArm(); armed.fn(); await wait(fired, 'timer-triggered maintenance completed and rearmed');
  assert.equal(results[2].rotated, true, 'crossing 48 hours rotates'); assert.equal(results[2].published, true);
  assert.equal(nextMaintenanceDelay({ ok: false, reason: 'publish-failed', recoverable: true }, clock), maintenanceIntervalMs, 'a failure retries hourly');
  await scheduler.stop(); assert.equal(armed, null, 'stop disarms the timer');
});
test('a wipe stops maintenance: stop() resolves only after the in-flight tick finished, and nothing runs or re-arms after it', async () => {
  let release, entered, runs = 0, armed = 0;
  const order = [];
  const started = new Promise((resolve) => { entered = resolve; });
  const scheduler = schedulePrekeys({ now: () => T0, timer: () => { armed++; return () => {}; },
    run: async () => { runs++; entered(); await new Promise((resolve) => { release = resolve; }); order.push('tick finished'); return null; } });
  const tick = scheduler.kick();
  try {
    await wait(started, 'in-flight maintenance entered before stop');
    const stopping = scheduler.stop();
    assert.ok(stopping instanceof Promise, 'stop() hands the wipe a promise to await');
    const stopped = stopping.then(() => order.push('stop resolved'));
    release(); await wait(Promise.all([tick, stopped]), 'stop awaited in-flight maintenance');
    assert.deepEqual(order, ['tick finished', 'stop resolved'], 'the store is not closed under a running tick');
    assert.equal(armed, 0, 'a tick that finishes after stop() arms no timer');
    await scheduler.kick();
    assert.equal(runs, 1, 'a stopped scheduler never runs again');
  } finally { release?.(); await wait(scheduler.stop(), 'in-flight scheduler test cleanup'); }
});
test('main.ts composes maintenance from the linked context, kicks it at launch and after a link, and stops it on quit', async () => {
  const main = await readFile(new URL('../dist/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /from '\.\/prekey-ports\.js'/);
  assert.match(main, /prekeyProvisioning\(\{ store, native: linkNative, origin, send: httpsAuthed\(origin, 30000\) \}\)/);
  assert.match(main, /schedulePrekeys\(\{ run: prekeyTick, now: Date\.now,/);
  assert.match(main, /t\.unref\(\)/);
  assert.match(main, /openStore = opened\.store;[\s\S]{0,600}?void link\.newCode\(\);\s*void prekeys\.kick\(\);\s*return link;/, 'composeLink kicks a tick once the store is open');
  assert.match(main, /onLinked: \(\) => \{[^}]*void prekeys\.kick\(\);/);
  assert.match(main, /void prekeys\.stop\(\);/);
});
test('main.ts: a tick racing an unlink/idle wipe never reopens the store or authenticates, and relink composes a fresh scheduler', async () => {
  const main = await readFile(new URL('../dist/main/main.js', import.meta.url), 'utf8');
  const tick = main.match(/function prekeyTick\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.notEqual(tick, '', 'prekeyTick found');
  assert.doesNotMatch(tick, /deviceStore\(|deviceStoreOpen/, 'a tick only uses the store composeLink opened, never opens one');
  assert.match(tick, /return initialSync\.exclusive\(async \(\) => \{\s*const store = openStore;\s*if \(!store\)\s*return null;/,
    'the active store is resolved inside the session queue');
  assert.match(tick, /return maintainPrekeys\([\s\S]*?prekeyProvisioning\([\s\S]*?\}\);\s*\}\);/,
    'generation, persistence and publication all finish before the session queue is released');
  assert.match(main, /closeStore: async \(\) => \{ openStore = null; await prekeys\.stop\(\);/,
    'the wipe stops maintenance and waits out an in-flight tick before closing and deleting the store');
  assert.match(main, /relink: async \(\) => \{ prekeys = composePrekeys\(\); await composeLink\(\);/);
});
test('AC4: no renderer capability, log or prekey-ports network primitive carries prekey material', async (t) => {
  for (const [channel, spec] of Object.entries(capabilities)) {
    assert.doesNotMatch(channel, /prekey|keys/i, channel);
    for (const field of [...Object.keys(spec.request), ...Object.keys(spec.response)]) assert.doesNotMatch(field, /prekey|identity|private|record/i);
  }
  const ports = await readFile(new URL('../dist/main/prekey-ports.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ports, /from ['"](node:)?https?['"]|console\.|electron/, 'the only network primitive stays unlink-ports\' httpsAuthed');
  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) t.mock.method(console, method, (...args) => logged.push(args));
  const { s } = await linkedDevice(t);
  const port = serverPort({ putStatus: 401 });
  const r = await maintainPrekeys({ store: s.store, now: T0, ...prekeyProvisioning({ store: s.store, native: linkNative, origin, send: port.send }) });
  assert.deepEqual(r, { ok: false, reason: 'publish-failed', recoverable: true }, 'an unauthenticated upload remains unconfirmed');
  assert.deepEqual(logged, []);
});
