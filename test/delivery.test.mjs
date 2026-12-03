// MSGR-12.12-DESKTOP AC1: loss and restoration of connectivity. Driven through the production composition
// (fixtures/delivery/harness.mjs): the watcher's real reconnect loop and socket factory, the real delivery session and
// the real encrypted mailbox over a store the production link flow linked. Only the platform socket, msgr-server's
// delete-on-ack mailbox, the HTTPS sender and the reconnect timer are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDeliverySession } from '../dist/main/delivery.js';
import { backoffMs } from '../dist/main/unlink.js';
import { inboxFormat, inboxNamespace, inboxSegmentEnvelopes, inboxSegmentId } from '../dist/main/outbox.js';
import { snapshotTree } from './fixtures/fake-secret-store.mjs';
import { linkHarness } from './fixtures/provisioning/flow.mjs';
import { linkedDevice, within } from './fixtures/unlink/harness.mjs';
import { batch, deliveryHarness, frame, guid, headers, origin, recipient } from './fixtures/delivery/harness.mjs';

const compat = JSON.parse(await readFile(new URL('./fixtures/delivery/server-compat-vectors.json', import.meta.url), 'utf8'));
const persistedInbox = `persisted ${inboxNamespace}/${inboxSegmentId(0)}`;

test('AC1 reconnect: a network close reopens wss /v1/websocket with the SAME device auth and compatibility headers once the backoff timer fires', async () => {
  const h = await deliveryHarness();
  try {
    h.service.start();
    const first = await h.sockets.next(0, 'first socket dialed');
    first.accept();
    assert.equal(h.session.status().state, 'online');
    first.drop(1006);
    const delay = await h.delays.next(0, 'reconnect backoff requested');
    assert.equal(delay.ms, backoffMs(0), 'the watcher\'s bounded backoff');
    assert.equal(h.session.status().state, 'offline', 'a network loss is offline, never a revocation');
    assert.equal(h.sockets.items.length, 1, 'nothing reconnects before the timer fires');
    await delay.release();
    const second = await h.sockets.next(1, 'reconnect dialed after the timer');
    assert.equal(second.url, `wss://${new URL(origin).host}/v1/websocket`);
    assert.deepEqual(second.headers, first.headers, 'the same authenticated upgrade');
    assert.equal(second.headers.authorization, `Basic ${Buffer.from(`${h.ctx.aci}.${h.ctx.deviceId}:${h.ctx.deviceAuth().password}`).toString('base64')}`);
    assert.equal(second.headers['x-msgr-protocol'], '1'); assert.equal(second.headers['x-msgr-client'], headers['x-msgr-client']);
    second.accept();
    assert.equal(h.session.status().state, 'online');
  } finally { await h.cleanup(); }
});
test('AC1 reconnect boundary: an explicit stop() cancels the pending reconnect; the timer firing later opens nothing', async () => {
  // Control first: the same observation point (the timer's own continuation having run) DOES see a reconnect.
  const control = await deliveryHarness();
  try {
    control.service.start(); (await control.sockets.next(0, 'socket')).drop(1006);
    await (await control.delays.next(0, 'backoff')).release();
    assert.equal(control.sockets.items.length, 2, 'control: the timer\'s continuation reconnected');
  } finally { await control.cleanup(); }
  const h = await deliveryHarness();
  try {
    h.service.start(); (await h.sockets.next(0, 'socket')).drop(1006);
    const delay = await h.delays.next(0, 'backoff');
    h.service.stop(); h.session.stop();
    await delay.release();
    assert.equal(h.sockets.items.length, 1, 'stopped: the fired timer opens no socket');
    assert.equal(h.service.state(), 'stopped');
  } finally { await h.cleanup(); }
});
test('AC1 acknowledgements: each pushed envelope is persisted to the encrypted inbox BEFORE its ack is sent', async () => {
  const h = await deliveryHarness();
  try {
    h.server.deposit(frame(guid(1), 1)); h.server.deposit(frame(guid(2), 2));
    h.service.start();
    (await h.sockets.next(0, 'socket')).accept();
    await h.server.acks.next(1, 'both envelopes acknowledged');
    assert.deepEqual(h.server.acks.items, [guid(1), guid(2)], 'acked in arrival order');
    assert.deepEqual(h.order, [persistedInbox, `ack ${guid(1)}`, persistedInbox, `ack ${guid(2)}`]);
    assert.equal(h.server.pending.size, 0, 'the server deleted what was acked');
    assert.deepEqual(h.mailbox.history().received.map((e) => e.guid), [guid(1), guid(2)]);
    assert.equal(h.mailbox.history().received[0].content, JSON.parse(frame(guid(1), 1)).content, 'kept as the ciphertext received');
    assert.deepEqual(h.sockets.items[0].sent, [JSON.stringify({ ack: guid(1) }), JSON.stringify({ ack: guid(2) })], 'only {ack} frames are sent');
  } finally { await h.cleanup(); }
});
test('AC1 acknowledgements boundary: a failed persist sends NO ack; the server redelivers on reconnect and it is stored once', async () => {
  const h = await deliveryHarness();
  try {
    h.server.deposit(frame(guid(3), 3));
    h.faults.put = (ns) => ns === inboxNamespace;
    h.service.start();
    const first = await h.sockets.next(0, 'socket'); first.accept();
    await h.session.settled();
    assert.deepEqual(first.sent, [], 'received but not durable: not acknowledged');
    assert.deepEqual(h.server.acks.items, []); assert.equal(h.server.pending.has(guid(3)), true, 'the server keeps it');
    assert.deepEqual(h.mailbox.history().received, [], 'nothing partial was stored');
    h.faults.put = null;
    first.drop(1006);
    await (await h.delays.next(0, 'backoff')).release();
    (await h.sockets.next(1, 'reconnect')).accept();
    assert.equal(await h.server.acks.next(0, 'redelivered envelope acknowledged'), guid(3));
    assert.deepEqual(h.mailbox.history().received.map((e) => e.guid), [guid(3)]);
  } finally { await h.cleanup(); }
});
for (const [position, missing] of [['initial', 0], ['middle', 1]]) {
  test(`MSGR-11.119 inbox gap prevents acknowledgement (${position})`, async () => {
    const device = await linkedDevice(), later = JSON.parse(frame(guid(inboxSegmentEnvelopes + 2), inboxSegmentEnvelopes + 2));
    let h = null, reopened = null;
    try {
      await device.s.store.put(inboxNamespace, inboxSegmentId(missing + 1), { format: inboxFormat, envelopes: [later] });
      if (missing > 0) await device.s.store.put(inboxNamespace, inboxSegmentId(0), { format: inboxFormat,
        envelopes: Array.from({ length: inboxSegmentEnvelopes }, (_, i) => JSON.parse(frame(guid(i + 1), i + 1))) });
      device.s.store.close();
      const opened = await device.s.reopen(); assert.equal(opened.ok, true);
      reopened = opened.store;
      // Resume the production link flow too: its context must read the reopened encrypted identity.
      h = await deliveryHarness({ device: { ...device, s: { ...device.s, store: reopened }, flow: linkHarness({ store: reopened }).flow } });
      const before = await snapshotTree(device.s.dir), puts = [];
      h.faults.put = (ns, id) => { puts.push({ ns, id }); return false; }; // Observe only; no injected failure.
      const incoming = frame(guid(inboxSegmentEnvelopes + 3), inboxSegmentEnvelopes + 3);
      h.server.deposit(incoming); h.server.deposit(JSON.stringify(later));
      h.service.start(); const socket = await h.sockets.next(0, 'gapped inbox socket'); socket.accept();
      await within(h.session.settled(), `${position} gap receives settled`);
      assert.equal(h.session.status().state, 'online', 'valid frames reached an authenticated delivery session');
      assert.deepEqual(socket.sent, [], 'refused receives send no acknowledgement frame');
      assert.deepEqual(h.server.acks.items, []);
      assert.deepEqual([...h.server.pending.keys()], [JSON.parse(incoming).guid, later.guid], 'the server retains both unacknowledged envelopes');
      assert.deepEqual(puts, [], 'the production mailbox refuses before any attempted write');
      assert.deepEqual(h.order, [], 'no persisted segment or acknowledgement');
      assert.throws(() => h.mailbox.history(), /mailbox unreadable/);
      assert.equal(reopened.get(inboxNamespace, inboxSegmentId(missing)), undefined);
      assert.deepEqual(await snapshotTree(device.s.dir), before, 'surviving sealed files stay byte-for-byte unchanged');
      h.service.stop(); h.session.stop(); reopened.close();
      const again = await device.s.reopen(); assert.equal(again.ok, true);
      reopened = again.store;
      assert.deepEqual(reopened.get(inboxNamespace, inboxSegmentId(missing + 1)).envelopes, [later]);
      assert.equal(reopened.get(inboxNamespace, inboxSegmentId(missing)), undefined);
      assert.deepEqual(await snapshotTree(device.s.dir), before, 'later ciphertext survives another reopen');
    } finally {
      reopened?.close();
      if (h) await h.cleanup(); else await device.s.cleanup();
    }
  });
}
test('AC1 duplicate server delivery creates ONE message: a redelivered guid (lost ack, or twice on one socket) is stored once and acked again', async () => {
  const h = await deliveryHarness();
  try {
    h.server.deposit(frame(guid(4), 4));
    h.service.start();
    const first = await h.sockets.next(0, 'socket'); first.accept();
    await h.server.acks.next(0, 'first ack');
    first.push(frame(guid(4), 4));
    await h.server.acks.next(1, 'the same frame again on the same socket is acked again');
    // The ack was lost in transit: the server still holds the envelope and redelivers it on the next connect.
    h.server.deposit(frame(guid(4), 4)); first.drop(1006);
    await (await h.delays.next(0, 'backoff')).release();
    (await h.sockets.next(1, 'reconnect')).accept();
    await h.server.acks.next(2, 'redelivery acked');
    assert.deepEqual(h.server.acks.items, [guid(4), guid(4), guid(4)]);
    assert.deepEqual(h.mailbox.history().received.map((e) => e.guid), [guid(4)], 'exactly one stored message');
    assert.equal(h.order.filter((o) => o === persistedInbox).length, 1, 'duplicates write nothing');
  } finally { await h.cleanup(); }
});
test('AC1 malformed frames are neither stored nor acknowledged', async () => {
  const h = await deliveryHarness();
  try {
    h.service.start(); const s = (await h.sockets.next(0, 'socket')); s.accept();
    s.push('not json'); s.push(JSON.stringify({ guid: guid(5), type: 'text', sourceAci: null, sourceDeviceId: null, timestamp: 1, content: 'AQ==' }));
    s.push(frame(guid(6), 6));
    await h.server.acks.next(0, 'the valid frame after them is acked');
    assert.deepEqual(h.server.acks.items, [guid(6)]); assert.deepEqual(h.mailbox.history().received.map((e) => e.guid), [guid(6)]);
  } finally { await h.cleanup(); }
});
test('AC1 flush: sends queued offline stay pending with no request, then flush oldest first on the authenticated reconnect', async () => {
  const h = await deliveryHarness();
  try {
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1000, messages: batch(1) });
    await h.session.enqueue({ id: 'q2', destinationAci: recipient, timestamp: 2000, messages: batch(2) });
    assert.deepEqual(h.session.status(), { state: 'offline', pending: 2, parked: 0 });
    assert.equal(h.requests.items.length, 0, 'offline: nothing is sent');
    h.service.start(); (await h.sockets.next(0, 'socket')).accept();
    await h.requests.next(1, 'both queued sends were PUT'); await h.session.settled();
    assert.deepEqual(h.sends().map((r) => [r.method, r.path, r.body.timestamp]), [['PUT', `/v1/messages/${recipient}`, 1000], ['PUT', `/v1/messages/${recipient}`, 2000]]);
    assert.deepEqual(h.sends()[0].body, { timestamp: 1000, messages: batch(1) }, 'exactly the server\'s PUT body');
    assert.equal(h.sends()[0].username, `${h.ctx.aci}.${h.ctx.deviceId}`, 'device auth from the linked context');
    assert.deepEqual(h.session.status(), { state: 'online', pending: 0, parked: 0 });
    assert.deepEqual(h.mailbox.history().sent.map((e) => [e.id, e.state]), [['q1', 'sent'], ['q2', 'sent']]);
  } finally { await h.cleanup(); }
});
test('AC1 flush idempotence: a network failure stops the flush and keeps the rest pending; the next reconnect sends each exactly once', async () => {
  const h = await deliveryHarness({ answer: (_r, n) => (n === 1 ? 'network' : { status: 200, body: {} }) });
  try {
    for (const n of [1, 2, 3]) await h.session.enqueue({ id: `q${n}`, destinationAci: recipient, timestamp: n, messages: batch(n) });
    h.service.start(); const s = await h.sockets.next(0, 'socket'); s.accept();
    await h.requests.next(1, 'second PUT failed'); await h.session.settled();
    assert.deepEqual(h.mailbox.outbox().map((e) => e.state), ['sent', 'pending', 'pending'], 'stopped at the failure, nothing dropped');
    s.drop(1006); await (await h.delays.next(0, 'backoff')).release();
    (await h.sockets.next(1, 'reconnect')).accept();
    await h.requests.next(3, 'the rest flushed'); await h.session.settled();
    assert.deepEqual(h.sends().map((r) => r.body.timestamp), [1, 2, 2, 3], 'q1 once; q2 retried only because its send failed; q3 once');
    assert.deepEqual(h.mailbox.outbox().map((e) => e.state), ['sent', 'sent', 'sent']);
  } finally { await h.cleanup(); }
});
test('AC1 flush: 409/410 answers park the entry with its typed reason; it is kept, visible and never re-sent in a loop', async () => {
  const answers = [{ status: 409, body: { error: { code: 'MISMATCHED_DEVICES', message: 'm', requestId: 'r' }, missingDevices: [3], extraDevices: [] } },
    { status: 410, body: { error: { code: 'STALE_DEVICES', message: 'm', requestId: 'r' }, staleDevices: [1] } }, { status: 200, body: {} }];
  const h = await deliveryHarness({ answer: (_r, n) => answers[n] ?? { status: 200, body: {} } });
  try {
    for (const n of [1, 2, 3]) await h.session.enqueue({ id: `q${n}`, destinationAci: recipient, timestamp: n, messages: batch(n) });
    h.service.start(); const s = await h.sockets.next(0, 'socket'); s.accept();
    await h.requests.next(2, 'three PUTs'); await h.session.settled();
    assert.deepEqual(h.mailbox.outbox().map((e) => [e.id, e.state, e.reason]), [['q1', 'parked', 'mismatched-devices'], ['q2', 'parked', 'stale-devices'], ['q3', 'sent', null]]);
    assert.deepEqual(h.session.status(), { state: 'online', pending: 0, parked: 2 });
    s.drop(1006); await (await h.delays.next(0, 'backoff')).release(); (await h.sockets.next(1, 'reconnect')).accept();
    await h.session.settled();
    assert.equal(h.sends().length, 3, 'parked entries are not retried on reconnect');
  } finally { await h.cleanup(); }
});
test('AC1 protocol compatibility: a 426 PROTOCOL_INCOMPATIBLE stops delivery for good, keeps the queue and never retries with another version', async () => {
  const refusal = compat.responses.incompatible;
  const h = await deliveryHarness({ answer: () => refusal });
  try {
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    await h.session.enqueue({ id: 'q2', destinationAci: recipient, timestamp: 2, messages: batch(2) });
    h.service.start(); const s = await h.sockets.next(0, 'socket'); s.accept();
    await h.requests.next(0, 'first PUT refused'); await h.session.settled();
    assert.equal(h.session.status().state, 'incompatible');
    assert.deepEqual(h.session.advice(), compat.responses.incompatible.body.compat);
    assert.deepEqual(h.session.status(), { state: 'incompatible', pending: 2, parked: 0 }, 'nothing dropped, nothing parked');
    h.server.deposit(frame(guid(7), 7)); s.push(frame(guid(7), 7));
    await h.session.enqueue({ id: 'q3', destinationAci: recipient, timestamp: 3, messages: batch(3) });
    s.drop(1006); await (await h.delays.next(0, 'backoff')).release(); (await h.sockets.next(1, 'reconnect')).accept();
    await h.session.settled();
    assert.equal(h.requests.items.length, 1, 'no further send, and no retry with a downgraded version');
    assert.deepEqual(h.server.acks.items, [], 'no acknowledgement once incompatible');
    for (const socket of h.sockets.items) assert.equal(socket.headers['x-msgr-protocol'], '1', 'the protocol header is never dropped or changed');
  } finally { await h.cleanup(); }
});
test('AC1 a 426 that is not exactly the server envelope is not an incompatibility: the entry stays pending (no downgrade, no drop)', async () => {
  const h = await deliveryHarness({ answer: () => ({ status: 426, body: { error: { code: 'protocol_incompatible', message: 'm', requestId: 'r' },
    compat: { acceptedMin: 1, acceptedMax: 1, updateUrl: null } } }) });
  try {
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    h.service.start(); (await h.sockets.next(0, 'socket')).accept();
    await h.requests.next(0, 'PUT'); await h.session.settled();
    assert.deepEqual(h.session.status(), { state: 'online', pending: 1, parked: 0 }, 'case-sensitive code: kept for the next attempt');
    assert.deepEqual(h.updates.items, [], 'not an incompatibility: the update flow is NOT started');
  } finally { await h.cleanup(); }
});

// MSGR-16.13-DESKTOP: the incompatibility signal starts the verified update flow (the session's REQUIRED update port, which
// main.ts binds to the MSGR-16.17 updater's check). Driven through the same production composition as above.
test('MSGR-16.13 AC1: a 426 on a flush starts the update flow exactly once, after the session is already incompatible; nothing else is sent, never another version', async () => {
  const h = await deliveryHarness({ answer: () => compat.responses.incompatible });
  try {
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    await h.session.enqueue({ id: 'q2', destinationAci: recipient, timestamp: 2, messages: batch(2) });
    h.service.start(); const s = await h.sockets.next(0, 'socket'); s.accept();
    assert.deepEqual(await h.updates.next(0, 'update flow started'), { state: 'incompatible' }, 'messaging already stopped when the prompt starts');
    await h.session.settled();
    h.session.incompatible(compat.responses.incompatible.body.compat);
    s.drop(1006); await (await h.delays.next(0, 'backoff')).release(); (await h.sockets.next(1, 'reconnect')).accept();
    await h.session.settled();
    assert.equal(h.updates.items.length, 1, 'a second incompatibility does not start it again');
    assert.equal(h.requests.items.length, 1, 'no request after the terminal answer');
    assert.deepEqual(h.sockets.items.map((x) => x.headers['x-msgr-protocol']), ['1', '1'], 'every upgrade still declares protocol 1: no downgrade');
  } finally { await h.cleanup(); }
});
test('MSGR-16.13 AC1: a 426 on the PRODUCTION revocation probe (an upgrade that never opened) starts the update flow once and is never a revocation', async () => {
  const h = await deliveryHarness({ probeAnswer: 'http', answer: (r) => (r.method === 'GET' ? compat.responses.incompatible : { status: 200, body: {} }) });
  try {
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    h.service.start(); (await h.sockets.next(0, 'socket')).drop(1006);
    await h.updates.next(0, 'update flow started by the probe');
    await (await h.delays.next(0, 'backoff: a network end, never a wipe')).release();
    (await h.sockets.next(1, 'reconnect')).accept(); await h.session.settled();
    assert.deepEqual(h.requests.items.map((r) => `${r.method} ${r.path}`), ['GET /v1/devices'], 'the probe only: the queued send is never PUT');
    assert.deepEqual(h.session.status(), { state: 'incompatible', pending: 1, parked: 0 });
    assert.equal(h.updates.items.length, 1); assert.notEqual(h.service.state(), 'revoked');
  } finally { await h.cleanup(); }
});
test('MSGR-16.13 AC1 boundaries: an explicit stop() starts nothing (even if a 426 lands after it); a failing update port leaves the terminal state; the port gets no advice', async () => {
  const stopped = await deliveryHarness();
  try {
    stopped.session.stop(); stopped.session.incompatible(compat.responses.incompatible.body.compat);
    assert.deepEqual(stopped.updates.items, [], 'stopping is not an incompatibility, and a stopped session launches nothing');
  } finally { await stopped.cleanup(); }
  const h = await deliveryHarness({ answer: () => compat.responses.incompatible, update: () => { throw new Error('updater down'); } });
  try {
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    h.service.start(); (await h.sockets.next(0, 'socket')).accept();
    await h.updates.next(0, 'update attempted'); await h.session.settled();
    assert.deepEqual(h.session.status(), { state: 'incompatible', pending: 1, parked: 0 }, 'the updater failing changes nothing');
  } finally { await h.cleanup(); }
  const args = [];
  const bare = createDeliverySession({ context: () => ({ state: 'unlinked' }), mailbox: { counts: () => ({ pending: 0, parked: 0 }) },
    send: async () => { throw new Error('unused'); }, update: (...a) => { args.push(a); } });
  bare.incompatible({ acceptedMin: 2, acceptedMax: 2, updateUrl: 'https://attacker.example/fake-update' });
  assert.deepEqual(args, [[]], 'called once with nothing: the unauthenticated updateUrl never reaches the update flow');
});

// MSGR-15.9-DESKTOP: the OPTIONAL call sink. Without it nothing changes; with it, `call` envelopes are handled, then acked.
test('without a call sink a `call` envelope is persisted to the inbox and then acked, exactly like any other type', async () => {
  const h = await deliveryHarness();
  try {
    h.server.deposit(frame(guid(1), 1, 'call'));
    h.service.start(); (await h.sockets.next(0, 'socket')).accept();
    await h.server.acks.next(0, 'call envelope acknowledged');
    assert.deepEqual(h.order, [persistedInbox, `ack ${guid(1)}`]);
    assert.deepEqual(h.mailbox.history().received.map((e) => [e.guid, e.type]), [[guid(1), 'call']]);
  } finally { await h.cleanup(); }
});
test('with a call sink a `call` envelope is acked only AFTER the sink handled it, never stored; other types still persist first', async () => {
  const handled = [], online = [];
  let release, saw;
  const held = new Promise((resolve) => { release = resolve; }), seen = new Promise((resolve) => { saw = resolve; });
  const h = await deliveryHarness({ calls: { receive: async (e) => { handled.push(e.guid); saw(); await held; }, connection: (up) => online.push(up) } });
  try {
    h.server.deposit(frame(guid(1), 1, 'call')); h.server.deposit(frame(guid(2), 2));
    h.service.start();
    const socket = await h.sockets.next(0, 'socket'); socket.accept();
    assert.deepEqual(online, [true], 'the sink hears the socket open');
    await within(seen, 'the sink received the call envelope');
    assert.deepEqual(handled, [guid(1)]);
    assert.deepEqual(h.server.acks.items, [], 'no ack while the sink has not finished');
    release();
    await h.server.acks.next(1, 'both acknowledged');
    assert.deepEqual(h.server.acks.items, [guid(1), guid(2)], 'in arrival order');
    assert.deepEqual(h.order, [`ack ${guid(1)}`, persistedInbox, `ack ${guid(2)}`], 'the call envelope wrote nothing to the inbox');
    assert.deepEqual(h.mailbox.history().received.map((e) => e.guid), [guid(2)]);
    socket.drop(1006);
    assert.deepEqual(online, [true, false], 'and hears it drop');
  } finally { release(); await h.cleanup(); }
});
test('a call sink that fails gets no ack, so the server redelivers the envelope on the next connect', async () => {
  let fail = true;
  const handled = [];
  const h = await deliveryHarness({ calls: { receive: async (e) => { handled.push(e.guid); if (fail) throw new Error('store closed'); } } });
  try {
    h.server.deposit(frame(guid(1), 1, 'call'));
    h.service.start();
    const first = await h.sockets.next(0, 'socket'); first.accept();
    await h.session.settled();
    assert.deepEqual(h.server.acks.items, []); assert.equal(h.server.pending.size, 1, 'kept on the server');
    fail = false; first.drop(1006);
    await (await h.delays.next(0, 'backoff')).release();
    (await h.sockets.next(1, 'reconnect')).accept();
    await h.server.acks.next(0, 'acked once handled');
    assert.deepEqual(handled, [guid(1), guid(1)]);
  } finally { await h.cleanup(); }
});
