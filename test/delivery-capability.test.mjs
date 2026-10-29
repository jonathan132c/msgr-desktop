// MSGR-12.12-DESKTOP AC1 "pending messages stay visible": the production registry entry, delivery boundary and
// dispatcher, and the production renderer script (src/renderer/delivery.js) over the REAL delivery session and mailbox
// (fixtures/delivery/harness.mjs). The UI assertions measure what the region SHOWS (status text, row count, row text)
// before the reconnect, while the flush is in flight, and after it, not merely that elements exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as deliveryBoundaryModule from '../dist/main/delivery-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { batch, deliveryHarness, recipient } from './fixtures/delivery/harness.mjs';
import { loadDeliveryUi } from './fixtures/delivery/delivery-ui.mjs';

const { deliveryBoundary } = deliveryBoundaryModule;
const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, ...args) => dispatchCapability(handlers,
  { senderUrl: args.length > 1 ? args[1] : entry, entrypoint: entry, channel, payload: args.length > 0 ? args[0] : {} });
const offlineCopy = 'Offline. Messages you send wait on this computer and go out when it reconnects.';
const onlineCopy = 'Connected. Messages arrive while this app is running.';

test('the registry gains exactly delivery.status: no input; a state and two counts; no message, recipient, guid or key', () => {
  assert.deepEqual(Object.keys(capabilities).at(-1), 'delivery.status');
  assert.deepEqual(capabilities['delivery.status'], { request: {}, response: { schemaVersion: 'number', state: 'string', pending: 'number', parked: 'number' } });
  assert.deepEqual(Object.keys(deliveryBoundaryModule), ['deliveryBoundary']);
  const handlers = deliveryBoundary(() => ({ status: () => ({ state: 'offline', pending: 0, parked: 0 }) }));
  assert.deepEqual(Object.keys(handlers), ['delivery.status']); assert.equal(Object.isFrozen(handlers), true);
});
test('delivery.status through the production dispatcher: read-only, refuses any payload or foreign sender, sends nothing', async () => {
  const h = await deliveryHarness();
  try {
    await h.session.enqueue({ id: 'q1', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    const handlers = deliveryBoundary(() => h.session);
    assert.deepEqual(await call(handlers, 'delivery.status'), { schemaVersion: 1, state: 'offline', pending: 1, parked: 0 });
    for (const payload of [null, [], { flush: true }, { id: 'q1' }, 'x', undefined]) {
      await assert.rejects(call(handlers, 'delivery.status', payload), /^Error: capability refused$/);
    }
    await assert.rejects(call(handlers, 'delivery.status', {}, 'https://evil.example/'), /^Error: capability refused$/);
    assert.equal(h.requests.items.length, 0, 'a status read sends nothing'); assert.equal(h.mailbox.counts().pending, 1);
  } finally { await h.cleanup(); }
});
test('AC1 pending stays visible: N Pending rows offline, the same N while the reconnect flush is in flight, 0 rows once flushed', async () => {
  let releaseFlush; const held = new Promise((r) => { releaseFlush = r; });
  const h = await deliveryHarness({ answer: async () => { await held; return { status: 200, body: {} }; } });
  try {
    for (const n of [1, 2, 3]) await h.session.enqueue({ id: `q${n}`, destinationAci: recipient, timestamp: n, messages: batch(n) });
    const handlers = deliveryBoundary(() => h.session);
    // structuredClone: IPC hands the main process a fresh plain object, not the renderer realm's.
    const ui = await loadDeliveryUi((channel, payload) => call(handlers, channel, structuredClone(payload)));
    const offline = await ui.rendered(1);
    assert.deepEqual(offline, { state: 'offline', hidden: false, text: offlineCopy, rows: ['Pending', 'Pending', 'Pending'] });
    await ui.scheduled(1); assert.equal(ui.timers[0].ms, 1000, 'sends queued: polled every second');
    h.service.start(); (await h.sockets.next(0, 'socket')).accept();
    ui.tick();
    const during = await ui.rendered(2);
    assert.deepEqual(during, { state: 'online', hidden: false, text: onlineCopy, rows: ['Pending', 'Pending', 'Pending'] },
      'reconnected, flush in flight: still visible as Pending');
    releaseFlush();
    await h.requests.next(2, 'all three flushed'); await h.session.settled();
    await ui.scheduled(2); ui.tick();
    const after = await ui.rendered(3);
    assert.deepEqual(after, { state: 'online', hidden: false, text: onlineCopy, rows: [] }, 'flushed: the rows are gone');
    assert.deepEqual([offline.rows.length, during.rows.length, after.rows.length], [3, 3, 0], 'a measured content change');
    await ui.scheduled(3); assert.equal(ui.timers[0].ms, 5000, 'nothing queued: polled every five seconds');
    assert.deepEqual([...new Set(ui.calls.map((c) => c.channel))], ['delivery.status']);
  } finally { releaseFlush(); await h.cleanup(); }
});
test('the UI names parked sends Not sent, shows the incompatible copy, and hides itself while unlinked or unavailable', async () => {
  const answers = [{ state: 'online', pending: 1, parked: 2 }, { state: 'incompatible', pending: 2, parked: 0 }, { state: 'unlinked', pending: 0, parked: 0 }];
  const ui = await loadDeliveryUi(async (_c, _p, n) => ({ schemaVersion: 1, ...answers[n - 1] }));
  assert.deepEqual((await ui.rendered(1)).rows, ['Pending', 'Not sent', 'Not sent']);
  await ui.scheduled(1); ui.tick();
  assert.deepEqual(await ui.rendered(2), { state: 'incompatible', hidden: false,
    text: 'This version of the app can no longer send or receive messages. Update it to continue.', rows: ['Pending', 'Pending'] });
  await ui.scheduled(2); ui.tick();
  assert.deepEqual(await ui.rendered(3), { state: 'unlinked', hidden: true, text: '', rows: [] });
  const down = await loadDeliveryUi(async () => { throw new Error('ipc down'); });
  assert.deepEqual(await down.rendered(1), { state: 'unavailable', hidden: true, text: '', rows: [] });
});
test('AC1 pending stays visible after a transient status failure: polling continues at the slow interval and the rows come back (RED against a poll that stops for good)', async () => {
  const answers = [{ state: 'offline', pending: 2, parked: 0 }, null, { state: 'offline', pending: 2, parked: 0 }];
  const ui = await loadDeliveryUi(async (_c, _p, n) => { if (answers[n - 1] === null) throw new Error('ipc hiccup'); return { schemaVersion: 1, ...answers[n - 1] }; });
  assert.deepEqual((await ui.rendered(1)).rows, ['Pending', 'Pending']);
  await ui.scheduled(1); ui.tick();
  assert.deepEqual(await ui.rendered(2), { state: 'unavailable', hidden: true, text: '', rows: [] });
  await ui.scheduled(2); assert.equal(ui.timers[0].ms, 5000, 'a failed answer re-arms the poll at the slow interval');
  ui.tick();
  assert.deepEqual(await ui.rendered(3), { state: 'offline', hidden: false, text: offlineCopy, rows: ['Pending', 'Pending'] }, 'the queued sends are shown again');
});
test('the markup holds the delivery region in the BUILT entrypoint, and the script adds no global, network or HTML sink', async () => {
  const html = await readFile(new URL('../dist/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script src="\.\/delivery\.js" defer><\/script>/);
  assert.match(html, /<section id="delivery" class="devices" aria-labelledby="delivery-title" hidden>/);
  assert.match(html, /<p id="delivery-status" role="status" aria-live="polite"><\/p>/);
  assert.match(html, /<ul id="delivery-pending" class="devices-list" aria-label="Queued messages"><\/ul>/);
  assert.match(html, /connect-src 'none'/);
  const ui = await readFile(new URL('../src/renderer/delivery.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket/);
  assert.deepEqual([...ui.matchAll(/invoke\('([^']+)', (\{\})\)/g)].map((m) => [m[1], m[2]]), [['delivery.status', '{}']]);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});
