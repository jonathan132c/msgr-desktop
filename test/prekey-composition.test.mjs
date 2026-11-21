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
import { createPrekeyWorker, keyCountsPath, keysPath, parseKeyCounts, prekeyProvisioning, prekeyPublisher } from '../dist/main/prekey-ports.js';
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
import { operationGate, within } from './fixtures/unlink/harness.mjs';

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
        // MSGR-11.144-DESKTOP: counts run beside the session queue, so they no longer wait for a queued consumption.
        counts: async () => { await paused('counts'); return { oneTime: 9, pqOneTime: 100 }; },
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
        if (stage === 'generation') {
          assert.equal(f ? f.decrypts.length : h.opens.length, opens, 'native receive cannot enter while maintenance holds the queue');
        } else {
          // MSGR-11.144-DESKTOP: a held count/upload request holds no session queue; the consumption lands meanwhile.
          await wait(f ? f.settled(`consumed during held ${stage}`) : h.settled(`consumed during held ${stage}`), `${path} consumed during held ${stage}`);
          assert.equal((f ? f.decrypts.length : h.opens.length) > opens, true, `native receive runs while ${stage} is held`);
          absent();
        }
        gate.release();
      } else {
        // Queue the actual receive before maintenance, while a named lane barrier prevents either from starting.
        const lane = barrier(); hold = { release: lane.release, done: h.sync.exclusive(() => lane.pause()) };
        await wait(lane.entered, 'session queue held before incoming receive');
        h.push(frames);
        await wait(h.session.settled(), `${path} inbox persisted before maintenance queues`);
        job = run(); hold.release();
        await wait(gate.entered, `${path} consumed before ${stage}`);
        if (stage === 'counts') await wait(f ? f.settled('consumed during held counts') : h.settled('consumed during held counts'), `${path} consumed during held counts`);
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
function serverPort({ putStatus = 204, redact = false } = {}) {
  const requests = [], held = { oneTime: 0, pqOneTime: 0 };
  const send = async (method, path, auth, body) => {
    requests.push(redact ? { method, path } : { method, path, auth, body });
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
test('MSGR-11.118: an unstopped due timer runs maintenance: no rotation at 47h59m59.999s, rotation at 48h', async (t) => {
  const { s } = await linkedDevice(t);
  const port = serverPort();
  let clock = T0, armed = null, signal = null;
  const results = [];
  const scheduler = schedulePrekeys({ now: () => clock,
    run: async (signal) => { const r = await maintainPrekeys({ store: s.store, now: clock, signal, ...prekeyProvisioning({ store: s.store, native: linkNative, origin, send: port.send }) }); results.push(r); return r; },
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
test('MSGR-11.118: stop synchronously cancels and drains the running chain, suppressing queued ticks and rearming', async () => {
  let runs = 0, armed = 0, signal, notified = false;
  const gate = operationGate();
  const order = [];
  const scheduler = schedulePrekeys({ now: () => T0, timer: () => { armed++; return () => {}; },
    run: async (s) => { runs++; signal = s; s.addEventListener('abort', () => { notified = true; }, { once: true });
      await gate.hold(); order.push('tick finished'); return null; } });
  try {
    const tick = scheduler.kick();
    await within(gate.entered, 'running scheduler tick entered');
    assert.equal(signal.aborted, false);
    const queued = scheduler.kick();
    const stopping = scheduler.stop();
    assert.equal(signal.aborted, true); assert.equal(notified, true, 'cancellation happens before stop returns');
    assert.ok(stopping instanceof Promise, 'stop() hands the wipe a promise to await');
    const stopped = stopping.then(() => order.push('stop resolved'));
    gate.release(); await within(Promise.all([tick, queued, stopped]), 'running and queued ticks drained');
    assert.deepEqual(order, ['tick finished', 'stop resolved'], 'the store is not closed under a running tick');
    assert.equal(armed, 0, 'a tick that finishes after stop() arms no timer');
    await scheduler.kick();
    assert.equal(runs, 1, 'a stopped scheduler never runs again');
  } finally { gate.release(); await within(scheduler.stop(), 'scheduler cleanup drained'); }
});
test('MSGR-11.118: stop cancels an armed timer and suppresses its already-queued callback', async () => {
  const arms = []; let runs = 0;
  const scheduler = schedulePrekeys({ now: () => T0, run: async () => { runs++; return null; },
    timer: (fn, ms) => { const arm = { fn, ms, cancelled: false }; arms.push(arm); return () => { arm.cancelled = true; }; } });
  try {
    await scheduler.kick();
    assert.equal(arms.length, 1);
    const alreadyQueued = arms[0].fn;
    await scheduler.stop();
    assert.equal(arms[0].cancelled, true);
    alreadyQueued();
    await scheduler.kick();
    assert.equal(runs, 1); assert.equal(arms.length, 1, 'no run or rearm after cancellation');
  } finally { await scheduler.stop(); }
});
test('main.ts composes maintenance from the linked context, kicks it at launch and after a link, and stops it on quit', async () => {
  const main = await readFile(new URL('../dist/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /from '\.\/prekey-ports\.js'/);
  assert.match(main, /createPrekeyWorker\(\{ store: \(\) => openStore, native: linkNative, origin, send: httpsAuthed\(origin, 30000\), now: Date\.now,/);
  assert.match(main, /t\.unref\(\)/);
  // The window spans composeLink's body only (MSGR-23.4-DESKTOP added the launch stories sweep before the link flow).
  assert.match(main, /openStore = opened\.store;[\s\S]{0,700}?void link\.newCode\(\);\s*void prekeys\.kick\(\);\s*return link;/, 'composeLink kicks a tick once the store is open');
  assert.match(main, /onLinked: \(\) => \{[^}]*void prekeys\.kick\(\);/);
  assert.match(main, /void prekeys\.stop\(\);/);
});
test('main.ts wires the shared worker and drain into the wipe and constructs a fresh worker on relink', async () => {
  const main = await readFile(new URL('../dist/main/main.js', import.meta.url), 'utf8');
  const ports = await readFile(new URL('../dist/main/prekey-ports.js', import.meta.url), 'utf8');
  const tick = ports.match(/function createPrekeyWorker\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.notEqual(tick, '', 'shared production worker found');
  assert.doesNotMatch(tick, /deviceStore\(|deviceStoreOpen/, 'a tick only uses the store composeLink opened, never opens one');
  // MSGR-11.144-DESKTOP (deliberate pin update): the queue goes to maintainPrekeys for its store steps only (the MSGR-11.122
  // matrix proves no consumed record is restored; MSGR-11.144 N1/N2 that requests and stop() never wait on it).
  assert.match(tick, /run: async \(signal\) => \{\s*const store = currentStore\(\);\s*if \(!store\)\s*return null;/,
    'the active store is resolved when the tick starts');
  assert.match(tick, /return maintainPrekeys\(\{ store, now: now\(\), signal, exclusive, [\s\S]*?prekeyProvisioning\([\s\S]*?\}\);\s*\} \}\);/,
    'maintenance gets the session queue for its store steps');
  assert.match(main, /function composePrekeys\(\) \{[\s\S]*?exclusive: \(work\) => initialSync\.exclusive\(work\) \}\);/,
    'main.ts gives every tick the session queue');
  assert.match(main, /closeStore: async \(\) => \{ stories\.stop\(\); openStore = null; await prekeys\.stop\(\);/,
    'the wipe stops maintenance and waits out an in-flight tick before closing and deleting the store');
  assert.match(main, /relink: async \(\) => \{ prekeys = composePrekeys\(\); await composeLink\(\);/);
});

// MSGR-11.144-DESKTOP: the production worker over the real linked store, native generator and session queue (bounded, named waits; 10 s = the regression's own signal).
const wait144 = (promise, name, ms = 60000) => within(promise, `MSGR-11.144 ${name}`, ms), cleared = { signed: false, lastResort: false, oneTime: [], pq: [] };
const productionWorker = (h, send, exclusive = (work) => h.sync.exclusive(work)) => createPrekeyWorker({ store: () => h.store(),
  native: linkNative, origin, send, now: () => h.clock.now, timer: () => () => {}, exclusive });
for (const [request, method] of [['counts', 'GET'], ['upload', 'PUT']]) {
  test(`MSGR-11.144 N1: a session job runs while a prekey tick's ${request} request is held`, async () => {
    const h = await syncHarness(), server = serverPort(), held = barrier();
    let armed = true, tick = null, job = null;
    const send = async (m, path, auth, body) => { if (armed && m === method) { armed = false; await held.pause(); } return server.send(m, path, auth, body); };
    const worker = productionWorker(h, send);
    try {
      tick = worker.kick();
      await wait144(held.entered, `N1 ${request} request held`);
      job = h.sync.exclusive(async () => 'ran');
      assert.equal(await wait144(job, `N1 session job beside the held ${request} request`, 10000), 'ran', 'the session queue is free during the request');
      held.release();
      await wait144(tick, 'N1 tick finished');
      assert.deepEqual(server.requests.map((r) => `${r.method} ${r.path}`), ['GET /v1/keys/count', 'PUT /v1/keys']);
      assert.deepEqual(h.store().get('protocol', prekeyStateId).unpublished, cleared, 'the tick still persisted and confirmed its upload');
    } finally {
      held.release();
      await wait144(Promise.allSettled([tick, job, worker.stop()].filter(Boolean)), 'N1 owned work settled');
      await h.cleanup();
    }
  });
}
test('MSGR-11.144 N2: stop() resolves while session jobs queued ahead of a tick step still run; the step then touches nothing', async () => {
  const h = await syncHarness(), server = serverPort(), lane = barrier();
  let queued, held = null, tick = null;
  const stepQueued = new Promise((resolve) => { queued = resolve; });
  const worker = productionWorker(h, server.send, (work) => { const done = h.sync.exclusive(work); queued(); return done; });
  try {
    held = h.sync.exclusive(() => lane.pause());
    await wait144(lane.entered, 'N2 an unrelated session job holds the queue');
    tick = worker.kick();
    await wait144(stepQueued, 'N2 a tick step queued behind it');
    await wait144(worker.stop(), 'N2 stop() resolved with the unrelated job still holding the queue', 10000);
    lane.release();
    await wait144(Promise.all([held, tick]), 'N2 queue drained');
    await wait144(h.sync.exclusive(async () => {}), 'N2 the abandoned step ran its turn');
    assert.deepEqual(server.requests.map((r) => `${r.method} ${r.path}`).filter((r) => r !== 'GET /v1/keys/count'), [], 'no upload after stop');
    assert.equal(h.store().get('protocol', prekeyStateId), undefined, 'the abandoned step generated and persisted nothing');
  } finally {
    lane.release();
    await wait144(Promise.allSettled([held, tick, worker.stop()].filter(Boolean)), 'N2 owned work settled');
    await h.cleanup();
  }
});

for (const [boundary, expected] of [
  ['signed', ['signed']],
  ['lastResort', ['signed', 'lastResort']],
  ['oneTime', ['signed', 'lastResort', 'oneTime']],
  ['pq', ['signed', 'lastResort', 'oneTime', 'pq']],
  ['persist', ['signed', 'lastResort', 'oneTime', 'pq', 'persist']],
  ['confirm', ['signed', 'lastResort', 'oneTime', 'pq', 'persist', 'confirm']],
]) {
  test(`MSGR-11.118: shutdown during ${boundary} prevents later generation, persistence and authenticated publication`, async (t) => {
    const { s } = await linkedDevice(t);
    const gate = operationGate(), port = serverPort({ redact: true }), steps = [], arms = [], order = [];
    const native = { ...linkNative, prekeys: (pair) => {
      const generator = linkNative.prekeys(pair); let pqCalls = 0;
      const produce = async (kind, method, args) => {
        steps.push(kind);
        const keys = await generator[method](...args);
        if (kind === boundary) await gate.hold();
        return keys;
      };
      return { ...generator,
        generateSignedPrekey: (...args) => produce('signed', 'generateSignedPrekey', args),
        generateOneTimePrekeys: (...args) => produce('oneTime', 'generateOneTimePrekeys', args),
        generatePqPrekeys: (...args) => produce(pqCalls++ === 0 ? 'lastResort' : 'pq', 'generatePqPrekeys', args) };
    } };
    const store = { get: (ns, id) => s.store.get(ns, id), put: async (ns, id, value) => {
      const phase = value.unpublished.signed ? 'persist' : 'confirm';
      steps.push(phase);
      // Hold the started put BEFORE it lands: shutdown must drain it with the captured store still open.
      if (boundary === phase) await gate.hold();
      await s.store.put(ns, id, value);
    } };
    const worker = createPrekeyWorker({ store: () => store, native, origin, send: port.send, now: () => T0,
      timer: () => { arms.push(true); return () => {}; } });
    try {
      const tick = worker.kick().then(() => { s.store.get('protocol', prekeyStateId); order.push('tick drained'); });
      await within(gate.entered, `${boundary} operation entered`);
      const before = await snapshotTree(s.dir);
      let finalState;
      const stopped = worker.stop().then(() => {
        finalState = s.store.get('protocol', prekeyStateId); s.store.close(); order.push('store closed');
      });
      assert.deepEqual(order, [], 'the store stays open while the operation is held');
      gate.release();
      await within(Promise.all([tick, stopped]), `${boundary} tick drained before closing store`);
      assert.deepEqual(order, ['tick drained', 'store closed']);
      assert.deepEqual(steps, expected, 'no later native or persistence operation starts');
      assert.deepEqual(port.requests.map((r) => `${r.method} ${r.path}`),
        boundary === 'confirm' ? ['GET /v1/keys/count', 'PUT /v1/keys'] : ['GET /v1/keys/count'],
        'no authenticated PUT starts after shutdown');
      assert.deepEqual(arms, []);
      if (boundary === 'persist' || boundary === 'confirm') {
        assert.notDeepEqual(await snapshotTree(s.dir), before, 'the already-started encrypted write finishes before closure');
        if (boundary === 'persist') assert.equal(finalState.unpublished.signed, true, 'durable keys remain pending');
        else assert.deepEqual(finalState.unpublished, { signed: false, lastResort: false, oneTime: [], pq: [] },
          'an already-started confirmation write may finish');
      } else {
        assert.deepEqual(await snapshotTree(s.dir), before, 'no write follows the held generation boundary');
        assert.equal(finalState, undefined, 'unpersisted generation is discarded');
      }
    } finally { gate.release(); await within(worker.stop(), `${boundary} worker cleanup`); }
  });
}
for (const boundary of ['persistence', 'an already-dispatched PUT']) {
  test(`MSGR-11.118: cancellation during ${boundary} keeps pending keys for an identical retry by a fresh worker`, async (t) => {
    const { s } = await linkedDevice(t);
    const gate = operationGate(), requests = [], generated = [];
    const dispatched = boundary === 'an already-dispatched PUT';
    let firstUpload = null, publishAttempts = 0;
    const native = { ...linkNative, prekeys: (pair) => {
      const generator = linkNative.prekeys(pair);
      const produce = (method, args) => { generated.push(method); return generator[method](...args); };
      return { ...generator,
        generateSignedPrekey: (...args) => produce('generateSignedPrekey', args),
        generateOneTimePrekeys: (...args) => produce('generateOneTimePrekeys', args),
        generatePqPrekeys: (...args) => produce('generatePqPrekeys', args) };
    } };
    const send = async (method, path, _auth, body) => {
      requests.push({ method, path });
      if (method === 'GET' && path === keyCountsPath) return { status: 200, body: json({ oneTime: 0, pqOneTime: 0 }) };
      assert.equal(method, 'PUT'); assert.equal(path, keysPath);
      assert.equal(serverParse(body).status, 204, 'the persisted keys yield a server-accepted upload');
      if (firstUpload === null) firstUpload = body;
      else assert.ok(body === firstUpload, 'a retry republishes the identical body without exposing it in the witness');
      publishAttempts++;
      if (dispatched && publishAttempts === 1) {
        await gate.hold();
        return { status: 204, body: new Uint8Array(0) };
      }
      return { status: publishAttempts === (dispatched ? 2 : 1) ? 503 : 204, body: new Uint8Array(0) };
    };
    const store = { get: (ns, id) => s.store.get(ns, id), put: async (ns, id, value) => {
      await s.store.put(ns, id, value);
      if (!dispatched) await gate.hold();
    } };
    const options = { native, origin, send, now: () => T0, timer: () => () => {} };
    const worker = createPrekeyWorker({ ...options, store: () => store });
    let fresh = null;
    try {
      const tick = worker.kick();
      await within(gate.entered, `${boundary} entered after pending keys were durably persisted`);
      const pending = s.store.get('protocol', prekeyStateId), before = await snapshotTree(s.dir);
      const stopped = worker.stop();
      gate.release(); await within(Promise.all([tick, stopped]), 'cancelled pending tick drained');
      const beforeRestart = [{ method: 'GET', path: keyCountsPath }, ...(dispatched ? [{ method: 'PUT', path: keysPath }] : [])];
      assert.deepEqual(requests, beforeRestart, 'cancellation starts no later upload');
      assert.ok(JSON.stringify(s.store.get('protocol', prekeyStateId)) === JSON.stringify(pending), 'pending records remain unchanged');
      assert.deepEqual(await snapshotTree(s.dir), before, 'shutdown does not confirm or discard pending keys, even after a dispatched PUT returns 204');
      assert.equal(pending.unpublished.oneTime.length, 100); assert.equal(pending.unpublished.pq.length, 100);
      const generatedBeforeRestart = [...generated];
      fresh = createPrekeyWorker({ ...options, store: () => s.store });
      await within(fresh.kick(), 'fresh worker attempted the retained upload');
      assert.ok(JSON.stringify(s.store.get('protocol', prekeyStateId)) === JSON.stringify(pending), 'a failed retry leaves every key pending');
      await within(fresh.kick(), 'fresh worker confirmed the identical retained upload');
      assert.deepEqual(s.store.get('protocol', prekeyStateId).unpublished, { signed: false, lastResort: false, oneTime: [], pq: [] });
      assert.deepEqual(generated, generatedBeforeRestart, 'neither retry regenerates any key');
      assert.deepEqual(requests, [...beforeRestart, { method: 'PUT', path: keysPath }, { method: 'PUT', path: keysPath }],
        'pending retries bypass counts');
      await within(worker.kick(), 'cancelled worker remains inert after replacement');
      assert.equal(requests.length, beforeRestart.length + 2);
    } finally {
      gate.release();
      await within(Promise.all([worker.stop(), fresh?.stop()]), 'pending retry workers drained during cleanup');
    }
  });
}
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
