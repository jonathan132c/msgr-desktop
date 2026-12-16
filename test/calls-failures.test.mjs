// MSGR-15.9-DESKTOP AC2: Always relay restricts the media path to relay; denied microphone permission, unavailable TURN, reconnect
// (test/call.test.mjs) and unlink yield explicit recoverable call states without unencrypted fallback. The production call state
// machine (dist/main/call.js, its descriptions re-checked by call-codec.ts secureSdp) over controlled ports
// (fixtures/calls/state.mjs). MSGR_CALLS_BREAK=relay-check loads the broken candidate without the relay-only re-check
// (fixtures/calls/broken-candidate.mjs; its red run is retained).
import test from 'node:test';
import assert from 'node:assert/strict';
import { callFixture, peerAci, rowRef, sdp } from './fixtures/calls/state.mjs';

const callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
const offer = (description = sdp({ byte: 'CD' })) => ({ callId, type: 'offer', video: false, sdp: description });

test('MSGR-15.9 AC2 Always relay: this computer\'s description carrying a host or reflexive candidate is never sent; the call ends failed-media', async () => {
  for (const candidates of [['relay', 'host'], ['srflx'], ['relay', 'prflx']]) {
    const f = callFixture();
    f.state.next.push({ kind: 'sdp', sdp: sdp({ candidates }) });
    assert.equal(await f.call.place(rowRef), false, candidates.join('+'));
    assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'failed-media'], candidates.join('+'));
    assert.equal(f.sent.length, 0, `${candidates.join('+')}: no offer left this computer`);
    assert.equal(f.legs[0].stopped, true, 'the host is gone');
  }
});

test('MSGR-15.9 AC2 Always relay: the host is always asked for a relay-only path, with the TURN servers only', async () => {
  const f = callFixture();
  await f.call.place(rowRef);
  assert.deepEqual(f.legs[0].servers.map((s) => s.urls), [['turn:turn.example.test:3478', 'turns:turn.example.test:5349']]);
  assert.ok(f.sent[0].doc.sdp.split('\r\n').filter((l) => l.startsWith('a=candidate:')).every((l) => / typ relay /.test(l)));
});

test('MSGR-15.9 AC2 no unencrypted fallback: a peer description without DTLS-SRTP (plain RTP/AVP, SDES keys, no fingerprint) ends failed-media', async () => {
  const insecure = [sdp({ profile: 'RTP/AVP' }), sdp({ crypto: true }), sdp().replace(/a=fingerprint:[^\r]*\r\n/, ''), sdp().replace('a=setup:actpass\r\n', '')];
  for (const description of insecure) {
    const outgoing = callFixture();
    await outgoing.call.place(rowRef);
    outgoing.call.received(peerAci, { callId, type: 'answer', video: false, sdp: description }, outgoing.clock.now);
    assert.deepEqual([outgoing.call.view().state, outgoing.call.view().reason], ['ended', 'failed-media']);
    assert.deepEqual(outgoing.legs[0].accepted, [], 'never handed to the host');
    assert.deepEqual(outgoing.sent.at(-1).doc.type, 'hangup');
    const incoming = callFixture();
    incoming.call.received(peerAci, offer(description), incoming.clock.now);
    assert.equal(await incoming.call.accept(), false);
    assert.deepEqual([incoming.call.view().state, incoming.call.view().reason], ['ended', 'failed-media'], 'an insecure offer is never answered');
  }
});

test('MSGR-15.9 AC2 denied microphone: mic-denied, explicit and recoverable; after the grant a retry places the call (outgoing) or answers it (incoming)', async () => {
  const f = callFixture();
  f.state.next.push({ kind: 'denied' });
  assert.equal(await f.call.place(rowRef), false);
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['mic-denied', '']);
  assert.equal(f.sent.length, 0, 'no offer without a microphone');
  assert.equal(await f.call.place(rowRef), true, 'Call again after allowing it');
  assert.equal(f.call.view().state, 'calling');

  const g = callFixture();
  g.call.received(peerAci, offer(), g.clock.now);
  g.state.next.push({ kind: 'denied' });
  assert.equal(await g.call.accept(), false);
  assert.deepEqual([g.call.view().state, g.call.view().incoming], ['mic-denied', true], 'the offer still rings');
  assert.equal(await g.call.accept(), true, 'Accept again answers the same offer');
  assert.equal(g.sent.at(-1).doc.type, 'answer');
});

test('MSGR-15.9 AC2 unavailable TURN: no credential, or a relay that produced no candidate, is relay-unavailable (recoverable), distinct from a signaling failure', async () => {
  const f = callFixture({ turn: null });
  assert.equal(await f.call.place(rowRef), false);
  assert.equal(f.call.view().state, 'relay-unavailable');
  assert.equal(f.legs.length, 0, 'no media host without a relay');
  f.state.turn = (await import('./fixtures/calls/state.mjs')).turnCredential;
  assert.equal(await f.call.place(rowRef), true, 'a retry recovers once TURN answers');

  const empty = callFixture();
  empty.state.next.push({ kind: 'sdp', sdp: sdp({ candidates: [] }) });
  assert.equal(await empty.call.place(rowRef), false);
  assert.equal(empty.call.view().state, 'relay-unavailable', 'the relay gathered nothing');
  assert.equal(empty.sent.length, 0);

  const unsealed = callFixture({ sendOk: false });
  assert.equal(await unsealed.call.place(rowRef), false);
  assert.deepEqual([unsealed.call.view().state, unsealed.call.view().reason], ['ended', 'failed-signal'], 'the sealed offer could not reach the relay: a different state');
});

test('MSGR-15.9 AC2 unlink ends the call at once: the host stopped synchronously, ended(unlinked), nothing sent; then unlinked', async () => {
  const f = callFixture();
  await f.call.place(rowRef);
  f.call.received(peerAci, { callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle();
  f.legs[0].events.state('connected');
  const before = f.sent.length;
  f.state.linked = false;
  f.call.unlinked();
  assert.equal(f.legs[0].stopped, true, 'stopped before unlinked() returned');
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'unlinked']);
  assert.equal(f.sent.length, before, 'nothing sent over a link being wiped');
  f.call.end();
  assert.equal(f.call.view().state, 'unlinked');
  assert.equal(await f.call.place(rowRef), false, 'no call while unlinked');
});

test('MSGR-15.9 AC2 a media host that fails or dies mid-call ends failed-media with a hang-up, never a silent zombie', async () => {
  const f = callFixture();
  await f.call.place(rowRef);
  f.call.received(peerAci, { callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle();
  f.legs[0].events.state('failed');
  assert.deepEqual([f.call.view().state, f.call.view().reason], ['ended', 'failed-media']);
  assert.equal(f.sent.at(-1).doc.type, 'hangup');
  const g = callFixture();
  g.state.next.push(new Error('host gone'));
  assert.equal(await g.call.place(rowRef), false);
  assert.deepEqual([g.call.view().state, g.call.view().reason], ['ended', 'failed-media']);
});
