// MSGR-12.9-DESKTOP: the unlink watcher's backoff and the production unlink ports (split out of test/unlink.test.mjs for the
// size gate, unchanged): the jittered reconnect backoff through the production unlink service, and the socket / probe /
// DELETE ports with the socket and HTTPS sender replaced at their seams.
import test from 'node:test';
import assert from 'node:assert/strict';
import { backoffMs, jitteredMs } from '../dist/main/unlink.js';
import { classifyClose, httpsDeleteDevice, httpsProbe, revokedCloseCodes, watchSocket } from '../dist/main/unlink-ports.js';
import { aci } from './fixtures/provisioning/phone.mjs';
import { unlinkHarness } from './fixtures/unlink/harness.mjs';

test('backoff doubles from 1 s to a 60 s ceiling', () => {
  assert.deepEqual([0, 1, 2, 5, 6, 7, 50].map(backoffMs), [1000, 2000, 4000, 32000, 60000, 60000, 60000]);
});
test('each backoff wait is jittered within [half, full] of its step', async () => {
  assert.deepEqual([0, 0.5, 1, -1, 2].map((r) => jitteredMs(8000, r)), [4000, 6000, 8000, 4000, 8000]);
  const h = await unlinkHarness({ jitter: 0 });
  try {
    h.service.start();
    (await h.sockets.next(0, 'watcher socket opened')).end('network', 1006, true, 10);
    assert.equal((await h.delays.next(0, 'jittered backoff')).ms, backoffMs(0) / 2, 'the service applies the jitter source');
  } finally { await h.cleanup(); }
});

// Production ports, with the socket and HTTPS sender replaced at their seams.
test('ports: only 4403 and 4401 classify as revoked; every other end is network', () => {
  assert.deepEqual([...revokedCloseCodes], [4403, 4401]);
  for (const code of [4403, 4401]) assert.equal(classifyClose(code, true).kind, 'revoked');
  for (const code of [1000, 1001, 1006, 1011, 4409, 4400, 0, undefined, '4403', 4403.5]) assert.equal(classifyClose(code, true).kind, 'network', String(code));
});
test('ports: the watch socket dials wss://<host>/v1/websocket with Basic device auth and never reads a frame', async () => {
  const opened = [];
  const open = (url, headers) => {
    const listeners = {};
    const socket = { url, headers, listeners, closed: 0, addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); }, close() { socket.closed++; } };
    opened.push(socket); return socket;
  };
  let clock = 1000;
  const watch = watchSocket('https://chat.example', open, () => clock);
  const auth = { username: `${aci}.3`, password: 'p'.repeat(24) };
  const live = watch(auth);
  const [socket] = opened;
  assert.equal(socket.url, 'wss://chat.example/v1/websocket');
  assert.deepEqual(socket.headers, { authorization: `Basic ${Buffer.from(`${aci}.3:${'p'.repeat(24)}`).toString('base64')}` });
  assert.ok(!socket.url.includes(auth.password), 'the credential is never in the URL');
  assert.deepEqual(Object.keys(socket.listeners).sort(), ['close', 'error', 'open'], 'no message listener: frames are never read');
  socket.listeners.open[0](); clock += 75000; socket.listeners.close[0]({ code: 4403 });
  assert.deepEqual(await live.ended, { kind: 'revoked', code: 4403, opened: true, openMs: 75000 }, 'how long it stayed open is measured');
  const second = watch(auth); opened[1].listeners.error[0](); opened[1].listeners.close[0]({ code: 1006 });
  assert.deepEqual(await second.ended, { kind: 'network', code: 1006, opened: false, openMs: 0 });
  const refused = watchSocket('http://chat.example', open)(auth);
  assert.deepEqual(await refused.ended, { kind: 'network', code: 0, opened: false, openMs: 0 }); assert.equal(opened.length, 2, 'a non-https origin opens nothing');
});
test('ports: the probe reads only the server\'s exact 401 UNAUTHORIZED as revoked', async () => {
  const body = (value) => new Uint8Array(Buffer.from(JSON.stringify(value)));
  const answer = (status, b = body({})) => httpsProbe(async (method, path) => { assert.deepEqual([method, path], ['GET', '/v1/devices']); return { status, body: b }; });
  const auth = { username: `${aci}.3`, password: 'p'.repeat(24) };
  assert.equal(await answer(403, body({ error: { code: 'NOT_PRIMARY_DEVICE' } }))(auth), 'linked');
  assert.equal(await answer(401, body({ error: { code: 'UNAUTHORIZED', message: 'invalid credentials' } }))(auth), 'revoked');
  assert.equal(await answer(401, body({ error: { code: 'PROXY' } }))(auth), 'network');
  assert.equal(await answer(401, new Uint8Array(Buffer.from('<html>')))(auth), 'network');
  assert.equal(await answer(502)(auth), 'network');
  assert.equal(await httpsProbe(async () => { throw new Error('offline'); })(auth), 'network');
});
test('ports: DELETE /v1/devices/<this deviceId> only, and a malformed id is refused before any request', async () => {
  const sent = [];
  const del = httpsDeleteDevice(async (method, path, auth) => { sent.push([method, path, auth.username]); return { status: 204, body: new Uint8Array() }; });
  assert.equal(await del({ username: `${aci}.3`, password: 'x'.repeat(16) }, 3), 204);
  assert.deepEqual(sent, [['DELETE', '/v1/devices/3', `${aci}.3`]]);
  for (const bad of [1, 0, 2.5, NaN, '3']) await assert.rejects(del({ username: 'u', password: 'p' }, bad), /request refused/);
  assert.equal(sent.length, 1);
});
