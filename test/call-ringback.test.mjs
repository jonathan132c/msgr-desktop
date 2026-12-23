// MSGR-15.17-DESKTOP: the outgoing ringback through the production call state machine (dist/main/call.js) over controlled ports
// (fixtures/calls/state.mjs: a fake media host that logs every request in call order, answers the ringback request as the scenario
// chooses and records stop()) and through the production call.status dispatcher (call-boundary.ts / call-security.ts via security.ts).
// Time is ONLY the fixture clock (advance() fires each due timer through its own callback, the production expiry path); every wait is
// the machine's own promise or one event-loop turn (settle). The host side (the tone itself) is test/call-ringback-host.test.mjs.
// AC tests are the ones that fail on the base (fixtures/calls/prefix-red-msgr-15-17.mjs); R tests are green before and after.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callBoundary } from '../dist/main/call-boundary.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { callFixture, offerTimeoutMs, peerAci, rowRef, sdp } from './fixtures/calls/state.mjs';

const callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e', entry = 'file:///app/dist/renderer/index.html';
const answer = () => ({ callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) });
const hangup = () => ({ callId, type: 'hangup', video: false });
const incoming = (video) => ({ callId, type: 'offer', video, sdp: sdp({ byte: 'CD' }) });
const status = (call) => dispatchCapability(callBoundary(() => call, () => { throw new Error('unused'); }), { senderUrl: entry, entrypoint: entry, channel: 'call.status', payload: {} });
const starts = (f, leg = 0) => f.legs[leg].ops.filter((op) => op === 'ringback:on').length;
/** A voice call's MSGR-15.10-DESKTOP video fields in call.status. */
const noVideo = Object.freeze({ video: false, camera: 'off', remoteVideo: false, cameraRef: '', window: 'none', withheld: false, withheldNote: '', share: 'off', shareLabel: '' });

/** An outgoing call placed (voice unless `options.video`) and one event-loop turn settled, so the host's acknowledgement was heard. */
async function placed(fixtureOptions, options) {
  const f = callFixture(fixtureOptions);
  assert.equal(await f.call.place(rowRef, options), true);
  await f.settle();
  return f;
}
/** The exit contract of every way a `calling` call can end: the tone is off in the view and the status, the host is gone, and nothing restarted it. */
async function assertSilent(f, reason) {
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', reason]);
  assert.equal(f.call.view().ringback, false);
  assert.equal((await status(f.call)).ringback, false);
  assert.equal(f.legs[0].stopped, true, 'the media host (and its tone) is destroyed synchronously');
  assert.equal(starts(f), 1, 'no ringback request after the exit');
  assert.equal(f.legs[0].ops.at(-1), 'stop');
}

test('MSGR-15.17 AC1a a voice call asks its host for the ringback right after the sealed offer was accepted for sending', async () => {
  const f = await placed();
  assert.deepEqual(f.legs[0].ops, ['offer', 'ringback:on']);
  assert.deepEqual([f.sent[0].doc.type, f.sent[0].doc.video], ['offer', false]);
  assert.equal(f.call.view().state, 'calling');
});

test('MSGR-15.17 AC1d the in-progress call status reports ringback playing, through the production dispatcher', async () => {
  const f = await placed();
  assert.equal(f.call.view().ringback, true);
  assert.deepEqual(await status(f.call), { schemaVersion: 1, state: 'calling', reason: '', incoming: false, muted: false, ringback: true, revision: f.call.view().revision, ...noVideo });
});

test('MSGR-15.17 AC1e a request alone never claims playback: a held acknowledgement reads false until it arrives, a refusal stays false and keeps the call', async () => {
  const held = callFixture();
  held.state.ringback = 'hold';
  assert.equal(await held.call.place(rowRef), true);
  await held.settle();
  assert.deepEqual(held.legs[0].ops, ['offer', 'ringback:on'], 'the request was made');
  assert.equal(held.call.view().ringback, false);
  assert.equal((await status(held.call)).ringback, false);
  held.release();
  await held.settle();
  assert.equal(held.call.view().ringback, true, 'the host acknowledged');

  const refused = callFixture();
  refused.state.ringback = 'failed';
  assert.equal(await refused.call.place(rowRef), true);
  await refused.settle();
  assert.equal(starts(refused), 1, 'the request was made');
  assert.deepEqual([refused.call.view().state, refused.call.view().ringback, (await status(refused.call)).ringback], ['calling', false, false]);
  assert.equal(refused.legs[0].stopped, false, 'a refused tone does not end the call');
});

test('MSGR-15.17 AC1f the dispatcher refuses a ringback that is not a boolean, or that claims playback off an outgoing `calling` call', async () => {
  const view = (fields) => ({ state: 'calling', reason: '', peerRef: '', incoming: false, muted: false, ringback: false, revision: 1, ...noVideo, ...fields });
  const run = (v) => dispatchCapability(callBoundary(() => ({ view: () => v }), () => { throw new Error('unused') }), { senderUrl: entry, entrypoint: entry, channel: 'call.status', payload: {} });
  assert.deepEqual(await run(view({ ringback: true })), { schemaVersion: 1, state: 'calling', reason: '', incoming: false, muted: false, ringback: true, revision: 1, ...noVideo });
  for (const bad of [view({ state: 'connecting', ringback: true }), view({ state: 'in-call', ringback: true }), view({ state: 'ended', reason: 'hangup', ringback: true }),
    view({ state: 'ringing', incoming: true, ringback: true }), view({ incoming: true, ringback: true }), view({ ringback: undefined }), view({ ringback: 'true' }), view({ ringback: 1 })]) {
    await assert.rejects(run(bad), /capability refused/, JSON.stringify([bad.state, bad.incoming, bad.ringback]));
  }
  assert.equal((await run(view({ state: 'in-call', ringback: false }))).ringback, false);
  // MSGR-15.10-DESKTOP widened call.status after `revision` with the video fields.
  assert.deepEqual(Object.keys(capabilities['call.status'].response), ['schemaVersion', 'state', 'reason', 'incoming', 'muted', 'ringback', 'revision', 'video', 'camera', 'remoteVideo', 'cameraRef', 'window', 'withheld', 'withheldNote', 'share', 'shareLabel']); // MSGR-15.11 `window`, MSGR-16.3 `withheld` / `withheldNote`, MSGR-15.12 `share` / `shareLabel`
});

test('MSGR-15.17 AC2a a video call rings back exactly as a voice call: the sealed offer says video, the request, the flag and the status are the same', async () => {
  const f = await placed(undefined, { video: true });
  assert.deepEqual([f.sent[0].doc.type, f.sent[0].doc.video], ['offer', true]);
  assert.deepEqual(f.legs[0].ops, ['offer', 'ringback:on']);
  assert.equal(f.call.view().ringback, true);
  // The ringback is the same; the video fields are this call's (MSGR-15.10: the fixture's camera starts on with its default ref).
  assert.deepEqual(await status(f.call), { schemaVersion: 1, state: 'calling', reason: '', incoming: false, muted: false, ringback: true, revision: f.call.view().revision,
    video: true, camera: 'on', remoteVideo: false, cameraRef: 'a'.repeat(32), window: 'none', withheld: false, withheldNote: '', share: 'off', shareLabel: '' });
});

test('MSGR-15.17 AC3a the ringback is off in the view at once when the peer answers, and its off request reaches the host BEFORE the answer is applied', async () => {
  const f = await placed();
  assert.equal(f.call.view().ringback, true);
  f.call.received(peerAci, answer(), f.clock.now);
  assert.equal(f.call.view().ringback, false, 'synchronously, before anything settles');
  assert.equal((await status(f.call)).ringback, false);
  await f.settle();
  assert.deepEqual(f.legs[0].ops, ['offer', 'ringback:on', 'ringback:off', 'accept'], 'off strictly before accept: the only request after which call audio can arrive');
  assert.equal(f.call.view().state, 'connecting');
});

test('MSGR-15.17 AC3c a late acknowledgement of the start never claims playback after the answer', async () => {
  const f = callFixture();
  f.state.ringback = 'hold';
  assert.equal(await f.call.place(rowRef), true);
  await f.settle();
  assert.equal(starts(f), 1);
  f.call.received(peerAci, answer(), f.clock.now);
  await f.settle();
  f.release();
  await f.settle();
  assert.equal(f.call.view().ringback, false);
  assert.equal((await status(f.call)).ringback, false);
  f.legs[0].events.state('connected');
  assert.deepEqual([f.call.view().state, f.call.view().ringback], ['in-call', false]);
});

test('MSGR-15.17 AC3d it does not restart for the remainder of the call: reconnects, mute, ice, duplicate answers and stale timers never ring again', async () => {
  const f = await placed();
  assert.equal(starts(f), 1);
  const quiet = async (step) => {
    assert.equal(starts(f), 1, `${step}: one ringback request in the whole call`);
    assert.equal(f.call.view().ringback, false, step);
    assert.equal((await status(f.call)).ringback, false, step);
  };
  f.call.received(peerAci, answer(), f.clock.now);
  await f.settle();
  await quiet('answered');
  f.legs[0].events.state('connected'); await quiet('in-call');
  assert.equal(f.advance(offerTimeoutMs), 0, 'the stale offer timer is inert');
  await quiet('stale offer timer');
  f.legs[0].events.state('disconnected'); await quiet('signaling-reconnecting');
  f.legs[0].events.state('connected'); await quiet('back in-call');
  assert.equal(await f.call.mute(true), true); assert.equal(await f.call.mute(false), true); await quiet('mute');
  f.call.received(peerAci, { callId, type: 'ice', video: false, candidates: [{ candidate: 'candidate:9 1 udp 1 203.0.113.9 3478 typ relay raddr 0.0.0.0 rport 0', sdpMLineIndex: 0, sdpMid: '0' }] }, f.clock.now);
  await f.settle(); await quiet('ice');
  f.call.received(peerAci, answer(), f.clock.now); await f.settle(); await quiet('duplicate answer');
  f.call.received(peerAci, { callId, type: 'busy', video: false }, f.clock.now); await quiet('late busy');
  assert.equal(f.call.view().state, 'in-call');
});

test('MSGR-15.17 AC4a the callee declining ends the ringback and the call: ended peer-hangup', async () => {
  const f = await placed();
  assert.equal(f.call.view().ringback, true);
  f.call.received(peerAci, hangup(), f.clock.now);
  await assertSilent(f, 'peer-hangup');
});

test('MSGR-15.17 AC4b a busy callee ends the ringback and the call: ended busy', async () => {
  const f = await placed();
  assert.equal(f.call.view().ringback, true);
  f.call.received(peerAci, { callId, type: 'busy', video: false }, f.clock.now);
  await assertSilent(f, 'busy');
});

test('MSGR-15.17 AC4c TIMER EXPIRY of the unanswered offer ends the ringback: ended timeout, the hangup carries reason timeout (not the explicit stop of AC4d)', async () => {
  const f = await placed();
  assert.equal(f.advance(offerTimeoutMs - 1), 0);
  assert.deepEqual([f.call.view().state, f.call.view().ringback], ['calling', true], 'still ringing one tick before the expiry');
  assert.equal(f.advance(1), 1, 'the offer timer fired through its own callback');
  await assertSilent(f, 'timeout');
  assert.deepEqual(f.sent.at(-1).doc, { callId, video: false, type: 'hangup', reason: 'timeout' });
});

test('MSGR-15.17 AC4d the caller hanging up (an explicit stop) ends the ringback: ended hangup, a hangup without a reason', async () => {
  const f = await placed();
  assert.equal(f.call.view().ringback, true);
  assert.equal(f.call.end(), true);
  await assertSilent(f, 'hangup');
  assert.deepEqual(f.sent.at(-1).doc, { callId, video: false, type: 'hangup' });
});

test('MSGR-15.17 AC4e closing the window / quitting ends the call (main.ts), and End silences the ringback', async () => {
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  // MSGR-15.13-DESKTOP: windowClosed() ends every call but a RINGING one (the OS notification takes that over); an outgoing call is never ringing.
  // MSGR-15.11-DESKTOP: only a call that has NO window of its own goes through it (a call in its own window goes on).
  assert.match(main, /mainWindow\.on\('closed', \(\) => \{ mainWindow = null; if \(call\.windows\.word\(\) === 'none'\) call\.windowClosed\(\); \}\);/, 'the workspace window closing ends the call when it has no window of its own');
  assert.match(main, /app\.on\('before-quit', \(\) => \{[^}]*call\.end\(\);/, 'quitting ends the call');
  const f = await placed();
  assert.equal(f.call.view().ringback, true);
  f.call.end();
  await assertSilent(f, 'hangup');
});

test('MSGR-15.17 AC4f the media host window lost while ringing ends the call failed-media and the tone with it', async () => {
  const f = await placed();
  assert.equal(f.call.view().ringback, true);
  f.legs[0].events.state('failed');
  await assertSilent(f, 'failed-media');
});

test('MSGR-15.17 AC4g unlink / revocation / wipe ends the ringback and sends nothing', async () => {
  const f = await placed();
  assert.equal(f.call.view().ringback, true);
  f.call.unlinked();
  await assertSilent(f, 'unlinked');
  assert.deepEqual(f.sent.map((s) => s.doc.type), ['offer'], 'no hangup is sent');
});

test('MSGR-15.17 R1 no duplicate or late document after the answer ever asks for another ringback', async () => {
  const f = await placed();
  f.call.received(peerAci, answer(), f.clock.now);
  f.call.received(peerAci, answer(), f.clock.now);
  f.call.received(peerAci, { callId, type: 'busy', video: false }, f.clock.now);
  await f.settle();
  assert.ok(starts(f) <= 1);
  assert.notEqual(f.call.view().ringback, true);
});

test('MSGR-15.17 R2 the callee never rings back: an incoming voice or video offer, answered or not, asks its host for no tone', async () => {
  for (const video of [false, true]) {
    const f = callFixture();
    f.call.received(peerAci, incoming(video), f.clock.now);
    assert.equal(f.call.view().state, 'ringing');
    assert.notEqual(f.call.view().ringback, true);
    assert.equal(await f.call.accept(), true);
    await f.settle();
    assert.equal(f.legs.length, 1);
    assert.equal(f.legs[0].ops.some((op) => op.startsWith('ringback') && op !== 'ringback:off'), false, `video ${video}`);
    assert.notEqual(f.call.view().ringback, true);
  }
});

test('MSGR-15.17 R3 an outgoing call that never reached `calling` (no relay, microphone denied, offer not sent, description failed) never rings back', async () => {
  const noRelay = callFixture({ turn: null });
  assert.equal(await noRelay.call.place(rowRef), false);
  assert.deepEqual([noRelay.call.view().state, noRelay.legs.length], ['relay-unavailable', 0]);

  const denied = callFixture();
  denied.state.next.push({ kind: 'denied' });
  assert.equal(await denied.call.place(rowRef), false);
  assert.equal(denied.call.view().state, 'mic-denied');
  assert.equal(starts(denied), 0);

  const unsent = callFixture({ sendOk: false });
  assert.equal(await unsent.call.place(rowRef), false);
  assert.deepEqual([unsent.call.view().state, unsent.call.view().reason], ['ended', 'failed-signal']);
  assert.equal(starts(unsent), 0);

  const broken = callFixture();
  broken.state.next.push(new Error('description failed'));
  assert.equal(await broken.call.place(rowRef), false);
  assert.deepEqual([broken.call.view().state, broken.call.view().reason], ['ended', 'failed-media']);
  assert.equal(starts(broken), 0);
  for (const f of [noRelay, denied, unsent, broken]) assert.notEqual(f.call.view().ringback, true);
});

// MSGR-15.10-DESKTOP owns the video field of call.place ({ref, video}); the ringback added none and reads none.
test('MSGR-15.17 R7 call.place is exactly {ref, video} (MSGR-15.10-DESKTOP\'s widening): the ringback adds no field', () => {
  assert.deepEqual(Object.keys(capabilities['call.place'].request), ['ref', 'video']);
  assert.equal(validateCapabilityRequest('call.place', { ref: rowRef, video: true }).ok, true);
  assert.deepEqual(validateCapabilityRequest('call.place', { ref: rowRef, video: true, ringback: true }), { ok: false, reason: 'malformed-request' });
});
