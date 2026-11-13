import test from 'node:test';
import assert from 'node:assert/strict';
import { profileObjects, profileRoutes } from '../dist/main/profile-ports.js';
import { profileObjectStore, deferred } from './fixtures/profiles/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const url = 'https://objects.example/a?signature=fixture';
test('bounded object GET receives no auth, cookies, profile key, body or redirect authority', async () => {
  const object = profileObjectStore(); object.objects.set('/a', Buffer.from('sealed-only'));
  const transfer = profileObjects(object.requester), bytes = await transfer.get(url, new AbortController().signal);
  assert.equal(bytes.toString(), 'sealed-only'); assert.deepEqual(Object.keys(transfer), ['get']);
  assert.deepEqual(object.requests[0].options, { method: 'GET', headers: {}, timeout: 30000 });
});
for (const fault of ['reject', 'http', 'interrupt', 'redirect', 'oversize']) test(`object ${fault} rejects once with a payload-free error`, async () => {
  const object = profileObjectStore(); object.faults.push(fault);
  await assert.rejects(profileObjects(object.requester).get(url, new AbortController().signal), { message: 'profile transport failed' });
  assert.equal(object.requests.length, 1);
});
test('timeout-is-not-stop: injected overall deadline expires an outstanding GET without an explicit abort', async () => {
  const object = profileObjectStore(), timers = []; object.faults.push('hold');
  const signal = new AbortController(), transfer = profileObjects(object.requester, { timer: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; } });
  const pending = transfer.get(url, signal.signal), outcome = pending.then(() => 'resolved', (e) => e.message);
  const request = await object.receipt(); assert.equal(request.req.destroyed, false);
  timers[0].fn();
  assert.equal(await within(outcome, 'deadline settled'), 'profile transport failed');
  assert.equal(signal.signal.aborted, false); assert.equal(request.req.destroyed, true);
  request.release(); // late response after the deadline has no effect
});
test('idle requester timeout independently destroys an outstanding request', async () => {
  const object = profileObjectStore(); object.faults.push('hold');
  const pending = profileObjects(object.requester).get(url, new AbortController().signal), outcome = pending.catch((e) => e.message);
  const request = await object.receipt(); request.req.emit('timeout');
  assert.equal(await within(outcome, 'idle timeout settled'), 'profile transport failed'); assert.equal(request.req.destroyed, true);
});
test('stop-aborts-transfer: AbortSignal cancels without advancing any timer and late completion cannot resolve', async () => {
  const object = profileObjectStore(); object.faults.push('hold'); const signal = new AbortController();
  const pending = profileObjects(object.requester).get(url, signal.signal), outcome = pending.then(() => 'resolved', (e) => e.message);
  const request = await object.receipt(); signal.abort();
  await within(request.aborted, 'request abort observed');
  assert.equal(await within(outcome, 'stop settled'), 'profile transport failed'); request.release();
});
test('aborted relay operation detaches from a late bounded response and emits no second outcome', async () => {
  const answer = deferred(), entered = deferred(), controller = new AbortController();
  const routes = profileRoutes(async () => { entered.resolve(); return answer.promise; });
  const pending = routes.get('11111111-1111-4111-8111-111111111111', { username: 'u', password: 'p' }, controller.signal);
  const outcome = pending.catch((e) => e.message); await within(entered.promise, 'relay entered'); controller.abort();
  assert.equal(await within(outcome, 'relay abort settled'), 'profile transport failed');
  answer.resolve({ status: 503, body: Buffer.alloc(0) });
  await answer.promise;
});
test('stop before relay dispatch sends no authenticated request', async () => {
  let calls = 0; const controller = new AbortController();
  const routes = profileRoutes(async () => { calls++; return { status: 503, body: Buffer.alloc(0) }; });
  const pending = routes.get('11111111-1111-4111-8111-111111111111', { username: 'u', password: 'p' }, controller.signal);
  const outcome = pending.catch((e) => e.message); controller.abort();
  assert.equal(await within(outcome, 'pre-dispatch stop settled'), 'profile transport failed'); assert.equal(calls, 0);
});
