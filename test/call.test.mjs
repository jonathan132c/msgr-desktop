// MSGR-15.9-DESKTOP: the production call state machine (dist/main/call.js) over controlled ports (fixtures/calls/state.mjs):
// time is ONLY the fixture clock (advance() fires each due timer through its own callback, the production expiry path); every
// wait is the machine's own promise or one event-loop turn (settle), bounded by node:test's own timeout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callFixture, connectTimeoutMs, offerTimeoutMs, peerAci, reconnectWindowMs, rowRef, sdp, staleOfferMs } from './fixtures/calls/state.mjs';

const callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e', otherCall = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const offer = (id = callId) => ({ callId: id, type: 'offer', video: false, sdp: sdp({ byte: 'CD' }) });
const answer = () => ({ callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) });

/** An outgoing call carried to in-call: placed, answered, media connected. */
async function inCall() {
  const f = callFixture();
  assert.equal(await f.call.place(rowRef), true);
  f.call.received(peerAci, answer(), f.clock.now);
  await f.settle();
  f.legs[0].events.state('connected');
  return f;
}

test('MSGR-15.9 an outgoing call: TURN, the host\'s relay-only description sealed as ONE offer, calling, the answer applied, in-call', async () => {
  const f = callFixture();
  assert.equal(f.call.view().state, 'idle');
  assert.equal(await f.call.place(rowRef), true);
  assert.deepEqual(f.sent.map((s) => [s.aci, s.doc.type, s.doc.callId, s.doc.video]), [[peerAci, 'offer', callId, false]]);
  assert.equal(f.sent[0].doc.sdp, f.legs[0] && sdp(), 'the host\'s own description, unchanged');
  assert.deepEqual(f.legs[0].servers, [{ urls: ['turn:turn.example.test:3478', 'turns:turn.example.test:5349'], username: '1800003600:own', credential: 'synthetic-turn-password' }]);
  assert.deepEqual([f.call.view().state, f.call.view().peerRef, f.call.view().incoming], ['calling', rowRef, false]);
  f.call.received(peerAci, answer(), f.clock.now);
  await f.settle();
  assert.equal(f.call.view().state, 'connecting');
  assert.deepEqual(f.legs[0].accepted, [answer().sdp], 'the peer\'s description (its DTLS fingerprint) reaches the host: key agreement');
  f.legs[0].events.state('connected');
  assert.equal(f.call.view().state, 'in-call');
  assert.equal(f.armed().length, 0, 'no timer left once in-call');
});

test('MSGR-15.9 AC2 timer expiry and explicit stop are DISTINCT: an unanswered offer ends `timeout` (hangup reason timeout sent), End ends `hangup`', async () => {
  const unanswered = callFixture();
  await unanswered.call.place(rowRef);
  assert.equal(unanswered.advance(offerTimeoutMs - 1), 0);
  assert.equal(unanswered.call.view().state, 'calling');
  assert.equal(unanswered.advance(1), 1, 'the offer timer fired through its own callback');
  assert.deepEqual([unanswered.call.view().state, unanswered.call.view().reason], ['ended', 'timeout']);
  assert.deepEqual(unanswered.sent.at(-1).doc, { callId, video: false, type: 'hangup', reason: 'timeout' });
  assert.equal(unanswered.legs[0].stopped, true);

  const stopped = await inCall();
  assert.equal(stopped.call.end(), true);
  assert.deepEqual([stopped.call.view().state, stopped.call.view().reason], ['ended', 'hangup']);
  assert.deepEqual(stopped.sent.at(-1).doc, { callId, video: false, type: 'hangup' }, 'an explicit hang-up carries no reason');
  assert.equal(stopped.legs[0].stopped, true, 'the media host is gone synchronously');
  assert.equal(stopped.call.end(), true, 'End on an ended card dismisses it');
  assert.equal(stopped.call.view().state, 'idle');
});

test('MSGR-15.9 AC2 a stale timer of an earlier call is inert: a new call after an explicit stop is never ended by the old offer timer', async () => {
  const f = callFixture();
  await f.call.place(rowRef);
  const old = f.timers.find((t) => !t.cancelled);
  f.call.end(); f.call.end();
  await f.call.place(rowRef);
  old.cancelled = false; old.fn(); // the earlier call's timer firing late, even uncancelled
  assert.equal(f.call.view().state, 'calling', 'the generation guard drops the stale fire');
});

test('MSGR-15.9 AC2 reconnect: a media drop mid-call is signaling-reconnecting, back to in-call when it recovers; past the window it ends `timeout`', async () => {
  const f = await inCall();
  f.legs[0].events.state('disconnected');
  assert.equal(f.call.view().state, 'signaling-reconnecting');
  f.advance(reconnectWindowMs - 1);
  f.legs[0].events.state('connected');
  assert.equal(f.call.view().state, 'in-call', 'recovered inside the window');
  assert.equal(f.advance(reconnectWindowMs), 0, 'the reconnect timer was cancelled');
  f.legs[0].events.state('disconnected');
  assert.equal(f.call.view().state, 'signaling-reconnecting', 'dropped again');
  assert.equal(f.advance(reconnectWindowMs), 1);
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'timeout']);
});

test('MSGR-15.9 an incoming offer rings; Accept answers with the host\'s description; a second offer meanwhile gets exactly one busy', async () => {
  const f = callFixture();
  f.call.received(peerAci, offer(), f.clock.now);
  assert.deepEqual([f.call.view().state, f.call.view().incoming, f.call.view().peerRef], ['ringing', true, rowRef]);
  assert.equal(f.legs.length, 0, 'nothing opened (no microphone) before Accept');
  f.call.received(peerAci, offer(otherCall), f.clock.now);
  f.call.received(peerAci, offer(otherCall), f.clock.now);
  assert.deepEqual(f.sent.map((s) => [s.doc.type, s.doc.callId]), [['busy', otherCall]], 'one busy for the new callId, the ringing call untouched');
  assert.equal(await f.call.accept(), true);
  assert.deepEqual(f.legs[0].remote, offer().sdp);
  assert.deepEqual(f.sent.at(-1).doc, { callId, video: false, type: 'answer', sdp: sdp() });
  assert.equal(f.call.view().state, 'connecting');
  f.call.received(peerAci, { callId, type: 'ice', video: false, candidates: [{ candidate: 'candidate:9 1 udp 1 203.0.113.9 3478 typ relay raddr 0.0.0.0 rport 0', sdpMLineIndex: 0, sdpMid: '0' }] }, f.clock.now);
  await f.settle();
  assert.equal(f.legs[0].candidates.length, 1, 'a trickled candidate reaches the host once both descriptions are set');
  f.call.received(peerAci, { callId, type: 'hangup', video: false }, f.clock.now);
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'peer-hangup']);
});

test('MSGR-15.9 busy replies stay bounded: a stale offer while busy sends nothing, and the answered callIds end with the call', async () => {
  const f = callFixture();
  f.call.received(peerAci, offer(), f.clock.now);
  f.call.received(peerAci, offer(otherCall), f.clock.now - staleOfferMs - 1);
  assert.equal(f.sent.length, 0, 'a stale offer is a missed call: no sealed busy send');
  f.call.received(peerAci, offer(otherCall), f.clock.now);
  assert.deepEqual(f.sent.map((s) => [s.doc.type, s.doc.callId]), [['busy', otherCall]]);
  f.call.end(); f.call.end();
  assert.equal(await f.call.place(rowRef), true, 'a new call');
  f.call.received(peerAci, offer(otherCall), f.clock.now);
  assert.deepEqual(f.sent.filter((s) => s.doc.type === 'busy').length, 2, 'the set was cleared when the first call ended: the new call answers it busy once more');
  const ids = Array.from({ length: 40 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  for (const id of ids) f.call.received(peerAci, offer(id), f.clock.now);
  f.call.received(peerAci, offer(ids[0]), f.clock.now);
  assert.equal(f.sent.filter((s) => s.doc.callId === ids[0]).length, 2, 'past maxBusied callIds the oldest is forgotten: the set never grows past its bound');
});

test('MSGR-15.9 a stale offer (more than 60 s old), an offer from a chat that is not listed or a step of another call rings nothing', async () => {
  const f = callFixture();
  f.call.received(peerAci, offer(), f.clock.now - staleOfferMs - 1);
  f.call.received(peerAci, offer(), f.clock.now + staleOfferMs + 1); // future-dated beyond the window: bounded both ways
  f.call.received('22222222-2222-4222-8222-222222222222', offer(), f.clock.now);
  f.call.received(peerAci, { callId, type: 'hangup', video: false }, f.clock.now);
  assert.equal(f.call.view().state, 'idle');
  assert.equal(f.sent.length, 0);
  f.call.received(peerAci, offer(), f.clock.now - staleOfferMs);
  assert.equal(f.call.view().state, 'ringing', 'the positive control: exactly 60 s old still rings');
});

test('MSGR-15.9 an unanswered incoming offer stops ringing at the offer timeout (`timeout`), a busy answer ends an outgoing call `busy`', async () => {
  const f = callFixture();
  f.call.received(peerAci, offer(), f.clock.now);
  f.advance(offerTimeoutMs);
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'timeout']);
  const g = callFixture();
  await g.call.place(rowRef);
  g.call.received(peerAci, { callId, type: 'busy', video: false }, g.clock.now);
  assert.deepEqual([g.call.view().state, g.call.view().reason], ['ended', 'busy']);
});

test('MSGR-15.9 connecting that never connects ends `timeout` after the connect window; mute only once connecting', async () => {
  const f = callFixture();
  await f.call.place(rowRef);
  assert.equal(await f.call.mute(true), false, 'nothing to mute while calling');
  f.call.received(peerAci, answer(), f.clock.now);
  await f.settle();
  assert.equal(await f.call.mute(true), true);
  assert.deepEqual([f.legs[0].muted, f.call.view().muted], [true, true]);
  f.advance(connectTimeoutMs);
  assert.deepEqual([f.call.view().state, f.call.view().reason, f.call.view().muted], ['ended', 'timeout', false]);
});
