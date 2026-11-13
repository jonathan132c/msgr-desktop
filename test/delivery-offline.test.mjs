// MSGR-12.12-DESKTOP AC2: an offline restart. Encrypted history (received envelopes, sent entries) and drafts written
// through the production mailbox are readable again after the store is reopened and unlocked through the secret-store
// seam (the controlled fake; real Keychain/DPAPI/Secret Service evidence stays operator-attended), with no network at all.
// A locked secret store fails closed. No push service and no plaintext network path exist in the delivery composition.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createDeliverySession } from '../dist/main/delivery.js';
import { httpsSendMessages } from '../dist/main/delivery-ports.js';
import { openDeviceStore } from '../dist/main/device-store.js';
import { readLinkedDevice } from '../dist/main/identity-adapter.js';
import { linkNative } from '../dist/main/link-native.js';
import { createMailbox, maxSentHistory, outboxFormat, prepareMailboxStore } from '../dist/main/outbox.js';
import { httpsAuthed, watchSocket } from '../dist/main/unlink-ports.js';
import { scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';
import { batch, deliveryHarness, frame, guid, headers, recipient } from './fixtures/delivery/harness.mjs';
import { linkedDevice } from './fixtures/unlink/harness.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const draftText = 'offline draft: meet at the north entrance';

async function seededOfflineDevice() {
  const device = await linkedDevice();
  const m = createMailbox(() => device.s.store);
  await m.receive(JSON.parse(frame(guid(1), 1))); await m.receive(JSON.parse(frame(guid(2), 2)));
  await m.enqueue({ id: 'sent-1', destinationAci: recipient, timestamp: 5, messages: batch(5) });
  await m.flush(async () => ({ kind: 'sent' }));
  await m.enqueue({ id: 'queued-1', destinationAci: recipient, timestamp: 6, messages: batch(6) });
  await m.saveDraft('conv-1', draftText, 7);
  return { device, before: { history: m.history(), drafts: m.drafts(), outbox: m.outbox() } };
}

test('AC2: after an offline restart and local unlock, history and drafts read back exactly, with zero network calls', async () => {
  const { device, before } = await seededOfflineDevice();
  try {
    device.s.store.close();
    const reopened = await openDeviceStore(device.s.dir, device.s.secret.store);
    assert.equal(reopened.ok, true, 'unlocked through the secret-store seam');
    const m = createMailbox(() => reopened.store);
    assert.deepEqual(m.history(), before.history); assert.deepEqual(m.drafts(), before.drafts); assert.deepEqual(m.outbox(), before.outbox);
    assert.deepEqual(m.history().received.map((e) => e.guid), [guid(1), guid(2)]);
    assert.deepEqual(m.drafts().map((d) => d.text), [draftText]);
    // The delivery composition over the reopened store, never connected: everything is local, nothing is requested.
    const requests = [];
    const session = createDeliverySession({ context: () => readLinkedDevice(reopened.store, linkNative), mailbox: m,
      send: httpsSendMessages(async (...args) => { requests.push(args); throw new Error('offline'); }), update: () => { throw new Error('no update offline'); } });
    assert.deepEqual(session.status(), { state: 'offline', pending: 1, parked: 0 }, 'the queued send shows Pending after the restart');
    assert.equal(await session.flush(), null, 'offline: no flush is attempted');
    assert.deepEqual(requests, [], 'zero network calls');
    reopened.store.close();
    assert.deepEqual(await scanForSecrets(device.s.dir, [draftText, 'meet at the north entrance', Buffer.from('queued-ciphertext-6'),
      Buffer.from('pushed-ciphertext-1'), JSON.parse(frame(guid(1), 1)).content, guid(1)]), [], 'nothing readable on disk without the key');
  } finally { await device.s.cleanup().catch(() => undefined); }
});
test('MSGR-16.13 AC2: stopping on a 426 incompatibility keeps the encrypted store intact: the queue and history survive a restart, on-disk bytes stay ciphertext and nothing is logged', async () => {
  const compatVectors = JSON.parse(await read('test/fixtures/delivery/server-compat-vectors.json'));
  const updates = [];
  const h = await deliveryHarness({ answer: () => compatVectors.responses.incompatible, update: () => { updates.push('update'); } });
  const logged = []; const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace']; const saved = methods.map((m) => console[m]);
  try {
    for (const m of methods) console[m] = (...args) => { logged.push(m); void args; };
    h.server.deposit(frame(guid(1), 1));
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    await h.session.enqueue({ id: 'q2', destinationAci: recipient, timestamp: 2, messages: batch(2) });
    h.service.start(); (await h.sockets.next(0, 'socket')).accept();
    await h.updates.next(0, 'update flow started by the 426'); await h.session.settled();
    for (const [i, m] of methods.entries()) console[m] = saved[i];
    assert.deepEqual(h.session.status(), { state: 'incompatible', pending: 2, parked: 0 }, 'stopped by incompatibility, nothing dropped');
    assert.deepEqual(updates, ['update']);
    const before = { outbox: h.mailbox.outbox(), history: h.mailbox.history() };
    h.service.stop(); h.session.stop(); h.linked.s.store.close();
    const reopened = await openDeviceStore(h.linked.s.dir, h.linked.s.secret.store);
    assert.equal(reopened.ok, true, 'the store reopens after the incompatible stop');
    const m = createMailbox(() => reopened.store);
    assert.deepEqual(m.outbox(), before.outbox, 'the queued sends survive the restart, still pending');
    assert.deepEqual(m.outbox().map((e) => [e.id, e.state]), [['q1', 'pending'], ['q2', 'pending']]);
    assert.deepEqual(m.history(), before.history);
    reopened.store.close();
    const advice = compatVectors.responses.incompatible.body.compat;
    assert.deepEqual(await scanForSecrets(h.linked.s.dir, [Buffer.from('queued-ciphertext-1'), Buffer.from('queued-ciphertext-2'),
      JSON.parse(frame(guid(1), 1)).content, advice.updateUrl, 'PROTOCOL_INCOMPATIBLE']), [], 'nothing readable on disk, no compat advice persisted');
    assert.deepEqual(logged, [], 'nothing was logged on the incompatible path');
  } finally { for (const [i, m] of methods.entries()) console[m] = saved[i]; await h.cleanup().catch(() => undefined); }
});
test('AC2 boundary: a LOCKED secret store fails closed: nothing readable, no fallback file, nothing sent', async () => {
  const { device } = await seededOfflineDevice();
  try {
    device.s.store.close();
    const files = await snapshotTree(device.s.dir);
    device.s.secret.spy.lockedUnwrap = true;
    const refused = await openDeviceStore(device.s.dir, device.s.secret.store);
    assert.deepEqual(refused, { ok: false, reason: 'secret-store-locked', recoverable: true });
    assert.deepEqual(await snapshotTree(device.s.dir), files, 'no plaintext or fallback-key file was written');
    const m = createMailbox(() => null);
    assert.throws(() => m.history(), /device store closed/); assert.throws(() => m.drafts(), /device store closed/);
    device.s.secret.spy.lockedUnwrap = false;
    const unlocked = await openDeviceStore(device.s.dir, device.s.secret.store);
    assert.equal(unlocked.ok, true, 'readable again once unlocked');
    assert.deepEqual(createMailbox(() => unlocked.store).drafts().map((d) => d.text), [draftText]);
    unlocked.store.close();
  } finally { await device.s.cleanup().catch(() => undefined); }
});
test('AC2: no APNs/FCM dependency: a full connect-ack-flush cycle requests nothing but PUT /v1/messages and registers no push token', async () => {
  const h = await deliveryHarness();
  try {
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    h.server.deposit(frame(guid(1), 1));
    h.service.start(); (await h.sockets.next(0, 'socket')).accept();
    await h.server.acks.next(0, 'ack'); await h.requests.next(0, 'flush'); await h.session.settled();
    assert.deepEqual(h.requests.items.map((r) => `${r.method} ${r.path}`), [`PUT /v1/messages/${recipient}`]);
    assert.ok(h.requests.items.every((r) => !r.path.includes('/push')), 'no /v1/accounts/push');
  } finally { await h.cleanup(); }
  const pkg = JSON.parse(await read('package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies), ['@signalapp/libsignal-client'], 'no push SDK');
  for (const file of (await readdir(new URL('src/main/', root))).filter((f) => f.endsWith('.ts'))) {
    assert.doesNotMatch(await read(`src/main/${file}`), /\/v1\/accounts\/push|apns|firebase|\bfcm\b|pushToken/i, `${file}: no push wake path`);
  }
});
test('AC2: no plaintext network fallback: a non-https origin opens no socket and sends no request', async () => {
  const opened = [];
  const open = (url) => { opened.push(url); return { addEventListener() {}, close() {} }; };
  const live = watchSocket('http://chat.example.test', open, Date.now, { headers, attach: () => ({ frame() {}, ended() {} }) })({ username: 'u', password: 'p' });
  assert.deepEqual(await live.ended, { kind: 'network', code: 0, opened: false, openMs: 0 }); assert.deepEqual(opened, []);
  for (const origin of ['http://chat.example.test', 'ws://chat.example.test', 'https://chat.example.test/path', 'not a url', '']) {
    const send = httpsSendMessages(httpsAuthed(origin, 20000, 16384, headers));
    await assert.rejects(send({ username: 'u', password: 'p' }, { id: 'a', destinationAci: recipient, timestamp: 1, messages: batch(1), state: 'pending', reason: null }),
      /request refused/, origin);
  }
  for (const file of ['delivery.ts', 'delivery-codec.ts', 'delivery-ports.ts', 'delivery-boundary.ts', 'outbox.ts']) {
    assert.doesNotMatch(await read(`src/main/${file}`), /from ['"](node:)?(https?|net|tls|dgram)['"]|new WebSocket|fetch\(|console\./,
      `${file}: no network primitive of its own and no logging`);
  }
});

test('MSGR-11.120 migrated full-batch history stays complete offline; reconnect sends only pending batches in insertion order', async () => {
  const device = await linkedDevice();
  let s = device.s.store, session;
  try {
    const entry = (id, state, timestamp) => ({ id, destinationAci: recipient, timestamp,
      messages: Array.from({ length: 50 }, (_, i) => batch(timestamp, i + 1)[0]), state, reason: state === 'parked' ? 'refused' : null });
    const entries = Array.from({ length: maxSentHistory + 5 }, (_, n) => entry(`old-${n}`, 'sent', n));
    entries.splice(2, 0, entry('first-pending', 'pending', 900)); entries.splice(5, 0, entry('second-pending', 'pending', 100));
    entries.push(entry('parked', 'parked', 1000));
    await s.put('session', 'outbox', { format: outboxFormat, entries });
    await prepareMailboxStore(s);
    const before = createMailbox(() => s); await before.receive(JSON.parse(frame(guid(80), 80))); await before.saveDraft('conv', draftText, 1);
    const history = before.history(), queue = before.outbox();
    s.close(); const opened = await openDeviceStore(device.s.dir, device.s.secret.store); assert.equal(opened.ok, true); s = opened.store;
    const m = createMailbox(() => s), requests = [];
    assert.deepEqual(m.history(), history); assert.deepEqual(m.outbox(), queue);
    assert.equal(await m.receive(JSON.parse(frame(guid(80), 80))), 'duplicate', 'received guid dedup survives migration and restart');
    session = createDeliverySession({ context: () => readLinkedDevice(s, linkNative), mailbox: m, update: () => {},
      send: httpsSendMessages(async (method, path, _auth, body) => { requests.push({ method, path, body: JSON.parse(body) }); return { status: 200, body: new Uint8Array(Buffer.from('{}')) }; }) });
    assert.deepEqual(session.status(), { state: 'offline', pending: 2, parked: 1 });
    assert.equal(await session.flush(), null); assert.deepEqual(requests, []);
    session.attach({ send: () => true }); await session.settled();
    assert.deepEqual(requests.map((r) => [r.body.timestamp, r.body.messages.length]), [[900, 50], [100, 50]], 'oldest enqueued first, without sorting by client timestamp');
    assert.deepEqual(m.outbox().filter((e) => e.state === 'parked').map((e) => e.id), ['parked']);
    const expected = m.history(); assert.equal(expected.sent.length, maxSentHistory);
    session.stop(); s.close(); const again = await openDeviceStore(device.s.dir, device.s.secret.store); assert.equal(again.ok, true); s = again.store;
    const restarted = createMailbox(() => s); assert.deepEqual(restarted.history(), expected);
    const resends = [];
    const result = await restarted.flush(async (entry) => { resends.push(entry.id); return { kind: 'sent' }; });
    assert.deepEqual(resends, [], 'persisted sent batches never reach the send port again');
    assert.deepEqual(result, { sent: 0, parked: 0, stopped: null, advice: null });
    assert.deepEqual(restarted.drafts().map((d) => d.text), [draftText]);
    assert.deepEqual(await scanForSecrets(device.s.dir, [draftText, entries[0].messages[0].content, 'first-pending', recipient]), []);
  } finally { session?.stop(); s.close(); await device.s.cleanup(); }
});
