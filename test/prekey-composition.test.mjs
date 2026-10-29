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
import { linkNative } from '../dist/main/link-native.js';
import { keyCountsPath, keysPath, parseKeyCounts, prekeyProvisioning, prekeyPublisher } from '../dist/main/prekey-ports.js';
import { maintainPrekeys, maintenanceIntervalMs, nextMaintenanceDelay, prekeyStateId, schedulePrekeys } from '../dist/main/prekeys.js';
import { capabilities } from '../dist/main/security.js';
import { httpsAuthed } from '../dist/main/unlink-ports.js';
import { snapshotTree } from './fixtures/fake-secret-store.mjs';
import { freshStore, linkHarness, phoneEnvelope } from './fixtures/provisioning/flow.mjs';
import { aci } from './fixtures/provisioning/phone.mjs';
import { serverDeviceAuth, serverParse } from './fixtures/prekeys/server-parse.mjs';

const HOUR = 3_600_000, T0 = Date.UTC(2026, 9, 26, 12), DUE = T0 + 48 * HOUR, origin = 'https://chat.example.test';
const json = (value) => new Uint8Array(Buffer.from(JSON.stringify(value)));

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
  const fired = nextArm(); armed.fn(); await fired;
  assert.equal(results[2].rotated, true, 'crossing 48 hours rotates'); assert.equal(results[2].published, true);
  assert.equal(nextMaintenanceDelay({ ok: false, reason: 'publish-failed', recoverable: true }, clock), maintenanceIntervalMs, 'a failure retries hourly');
  scheduler.stop(); assert.equal(armed, null, 'stop disarms the timer');
});
test('a wipe stops maintenance: stop() resolves only after the in-flight tick finished, and nothing runs or re-arms after it', async () => {
  let release, entered, runs = 0, armed = 0;
  const order = [];
  const started = new Promise((resolve) => { entered = resolve; });
  const scheduler = schedulePrekeys({ now: () => T0, timer: () => { armed++; return () => {}; },
    run: async () => { runs++; entered(); await new Promise((resolve) => { release = resolve; }); order.push('tick finished'); return null; } });
  const tick = scheduler.kick();
  await started;
  const stopping = scheduler.stop();
  assert.ok(stopping instanceof Promise, 'stop() hands the wipe a promise to await');
  const stopped = stopping.then(() => order.push('stop resolved'));
  release(); await Promise.all([tick, stopped]);
  assert.deepEqual(order, ['tick finished', 'stop resolved'], 'the store is not closed under a running tick');
  assert.equal(armed, 0, 'a tick that finishes after stop() arms no timer');
  await scheduler.kick();
  assert.equal(runs, 1, 'a stopped scheduler never runs again');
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
  assert.match(tick, /const store = openStore;\s*if \(!store\)\s*return Promise\.resolve\(null\);/);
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
