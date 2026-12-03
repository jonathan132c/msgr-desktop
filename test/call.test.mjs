// MSGR-15.9-DESKTOP: independent encrypted 1:1 voice calls through the PRODUCTION call session, cipher, ports, media
// bridge and delivery session (test/fixtures/call/harness.mjs), two controlled desktop peers whose phones stay offline.
// Each named case (establishment, relay-only, explicit end vs timer expiry, microphone denied, TURN unavailable, envelope
// decrypt failure, reconnect) is its own test; every wait rides a fake's signal or a session's settled(), bounded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { offerTimeoutMs } from '../dist/main/call.js';
import { aliceAci, bobAci, canaries, reaches, sends, turnCredential, twoPeers } from './fixtures/call/harness.mjs';

/** Alice calls Bob, Bob answers: both in-call. */
async function established(h) {
  await h.alice.session.place(bobAci);
  assert.equal(h.alice.session.status().state, 'calling');
  await reaches(h.bob, 'ringing');
  await h.bob.session.accept();
  await reaches(h.bob, 'in-call');
  await reaches(h.alice, 'in-call');
}
const transcriptText = (relay) => relay.transcript.join('\n');

test('with both phones offline, two linked desktops establish an encrypted voice call over the relay', async () => {
  const h = await twoPeers();
  try {
    await established(h);
    assert.deepEqual(h.alice.session.status(), { state: 'in-call', reason: '', peer: bobAci });
    assert.deepEqual(h.bob.session.status(), { state: 'in-call', reason: '', peer: aliceAci });
    // Bob decrypted exactly Alice's offer then her relay candidates; Alice exactly Bob's answer then his.
    await h.alice.docs.next(1, 'Bob\'s relay candidates reached Alice');
    assert.deepEqual(h.bob.docs.items.map((d) => d?.type), ['offer', 'ice']);
    assert.deepEqual(h.alice.docs.items.map((d) => d?.type), ['answer', 'ice']);
    assert.equal(h.bob.docs.items[0].sdp.includes(canaries.sdp), true, 'the SDP crossed end to end, inside the ciphertext');
    // Every signal went out as `call` envelopes to EVERY device of the peer (the offline phone included), and the
    // offline phones still hold theirs: the call never needed them.
    for (const body of sends(h.relay)) {
      for (const m of body.messages) { assert.equal(m.type, 'call'); assert.match(m.content, /^[A-Za-z0-9+/]+=*$/); }
    }
    assert.deepEqual(sends(h.relay, aliceAci)[0].messages.map((m) => m.destinationDeviceId).sort(), [1, 2]);
    assert.ok(h.relay.accounts.get(bobAci).devices.get(1).mailbox.size >= 2, 'Bob\'s offline phone was never needed');
    assert.equal(h.relay.accounts.get(bobAci).devices.get(2).mailbox.size, 0, 'Bob\'s desktop acked every call envelope it handled');
  } finally { await h.cleanup(); }
});

test('signaling carries no plaintext: no SDP, ICE address, TURN credential or document field ever reaches the relay', async () => {
  const h = await twoPeers();
  try {
    await established(h);
    await h.alice.session.end();
    await reaches(h.bob, 'ended');
    const text = transcriptText(h.relay);
    assert.ok(text.length > 0 && h.relay.transcript.length >= 8, 'the scan saw the signaling');
    for (const needle of [canaries.sdp, canaries.host, canaries.srflx, canaries.relay, 'a=fingerprint', 'candidate:', turnCredential.password,
      '"callId"', '"sdp"', '"hangup"', '"offer"', 'typ relay']) {
      assert.equal(text.includes(needle), false, `relay saw ${needle}`);
    }
    // callOffer marks the offer envelopes only (the server's VoIP wake decision); every other call envelope omits it.
    const flagged = sends(h.relay).map((b) => b.messages.map((m) => m.callOffer === true));
    assert.deepEqual(flagged[0], [true, true]);
    assert.ok(flagged.slice(1).every((items) => items.every((f) => f === false)));
  } finally { await h.cleanup(); }
});

test('Always relay: the media peer is built relay-only from exactly the TURN URIs, and only relay candidates are signaled or applied', async () => {
  const h = await twoPeers();
  try {
    await established(h);
    for (const peer of [h.alice, h.bob]) {
      assert.equal(peer.renderer.configs.length, 1);
      assert.deepEqual(peer.renderer.configs[0], { iceTransportPolicy: 'relay',
        iceServers: [{ urls: turnCredential.uris, username: turnCredential.username, credential: turnCredential.password }] });
    }
    // The fake renderers gathered host + srflx + relay; only relay crossed, in the candidates and inside the SDP.
    const offer = h.bob.docs.items[0], ice = h.bob.docs.items[1];
    assert.doesNotMatch(offer.sdp, /typ host|typ srflx/); assert.match(offer.sdp, /typ relay/);
    assert.equal(ice.candidates.length, 1); assert.match(ice.candidates[0].candidate, / typ relay /);
    for (const peer of [h.alice, h.bob]) {
      for (const applied of peer.renderer.remote) {
        assert.doesNotMatch(applied.sdp, /typ host|typ srflx/);
        assert.ok(applied.candidates.every((c) => / typ relay /.test(c.candidate)));
      }
    }
  } finally { await h.cleanup(); }
});

test('an explicit end sends exactly one hangup (normal), stops every track and stays recoverable', async () => {
  const h = await twoPeers();
  try {
    await established(h);
    const before = sends(h.relay, aliceAci).length;
    assert.deepEqual(await h.alice.session.end(), { state: 'ended', reason: 'hangup', peer: bobAci });
    assert.equal(sends(h.relay, aliceAci).length, before + 1, 'one hangup batch');
    assert.ok(h.alice.renderer.tracks.length > 0);
    await h.alice.renderer.tasks.find((t) => t.task === 'stop', 'alice media stopped');
    assert.ok(h.alice.renderer.tracks.every((t) => t.stopped), 'every microphone track stopped');
    await reaches(h.bob, 'ended');
    assert.deepEqual(h.bob.session.status(), { state: 'ended', reason: 'peer-hangup', peer: aliceAci });
    assert.deepEqual(h.bob.docs.items.at(-1), { v: 1, kind: 'call', callId: h.bob.docs.items[0].callId, type: 'hangup', video: false, reason: 'normal' });
    // Recoverable: a new call starts from ended.
    await h.alice.session.place(bobAci);
    assert.equal(h.alice.session.status().state, 'calling');
  } finally { await h.cleanup(); }
});

test('offer-timer expiry is its own path: ended(timeout), one hangup saying timeout, distinct from an explicit end', async () => {
  const h = await twoPeers();
  try {
    await h.alice.session.place(bobAci);
    await reaches(h.bob, 'ringing');
    assert.equal(h.alice.timers.live(offerTimeoutMs).length, 1, 'the offer timer is armed');
    const before = sends(h.relay, aliceAci).length;
    assert.equal(h.alice.timers.fire(offerTimeoutMs), 1);
    await reaches(h.alice, 'ended');
    assert.deepEqual(h.alice.session.status(), { state: 'ended', reason: 'timeout', peer: bobAci });
    await reaches(h.bob, 'ended');
    await h.alice.settled();
    assert.equal(sends(h.relay, aliceAci).length, before + 1);
    assert.equal(h.bob.docs.items.at(-1).reason, 'timeout');
    await h.alice.renderer.tasks.find((t) => t.task === 'stop', 'alice media stopped on timeout');
    assert.ok(h.alice.renderer.tracks.every((t) => t.stopped));
    // An answered call disarms the timer: expiry can never end a live call.
    await h.alice.session.place(bobAci);
    await reaches(h.bob, 'ringing');
    await h.bob.session.accept();
    await reaches(h.alice, 'in-call');
    assert.equal(h.alice.timers.fire(offerTimeoutMs), 0);
    assert.equal(h.alice.session.status().state, 'in-call');
  } finally { await h.cleanup(); }
});

test('a denied microphone is mic-denied: no relay fetch, no offer, the mic released; allowing it then calling works', async () => {
  const h = await twoPeers({ alice: { mic: 'denied' } });
  try {
    assert.deepEqual(await h.alice.session.place(bobAci), { state: 'mic-denied', reason: 'denied', peer: bobAci });
    assert.equal(h.relay.requests.items.filter((r) => r.sourceAci === aliceAci).length, 0, 'nothing reached the server');
    assert.equal(h.alice.renderer.tasks.items.some((t) => t.task === 'offer'), false, 'no media peer was built');
    assert.equal(h.alice.bridge.port.active(), false, 'the microphone permission window closed');
    h.alice.renderer.opts.mic = 'granted';
    assert.equal((await h.alice.session.place(bobAci)).state, 'calling');
    await reaches(h.bob, 'ringing');
  } finally { await h.cleanup(); }
});

test('TURN unavailable (503) is relay-unavailable with no media peer and nothing signaled, and recovers', async () => {
  const h = await twoPeers();
  try {
    h.relay.state.turn = 'unavailable';
    assert.deepEqual(await h.alice.session.place(bobAci), { state: 'relay-unavailable', reason: 'unavailable', peer: bobAci });
    assert.equal(sends(h.relay).length, 0, 'no offer, so no unrelayed or unencrypted fallback');
    assert.equal(h.alice.renderer.configs.length, 0, 'no RTCPeerConnection was ever configured');
    h.relay.state.turn = 'network';
    assert.deepEqual(await h.alice.session.place(bobAci), { state: 'relay-unavailable', reason: 'network', peer: bobAci });
    h.relay.state.turn = 'malformed';
    assert.equal((await h.alice.session.place(bobAci)).reason, 'network', 'an off-schema credential is not a relay');
    assert.equal(h.alice.renderer.configs.length, 0);
    h.relay.state.turn = 'ok';
    assert.equal((await h.alice.session.place(bobAci)).state, 'calling');
  } finally { await h.cleanup(); }
});

test('an envelope from the peer that will not decrypt ends the call failed-signal (distinct from a TURN failure)', async () => {
  const h = await twoPeers();
  try {
    await established(h);
    const bobDesktop = h.relay.accounts.get(bobAci).devices.get(2);
    h.relay.deliver(bobDesktop, JSON.stringify({ guid: '00000000-0000-4000-8000-000000000123', type: 'call', sourceAci: aliceAci, sourceDeviceId: 2,
      timestamp: 1761700000001, content: Buffer.from('tampered ciphertext bytes').toString('base64') }));
    await reaches(h.bob, 'ended');
    assert.deepEqual(h.bob.session.status(), { state: 'ended', reason: 'failed-signal', peer: aliceAci });
    assert.equal(h.bob.docs.items.at(-1), null, 'the sink reported an undecryptable envelope, not a document');
    assert.equal(bobDesktop.mailbox.size, 0, 'handled, then acknowledged (never redelivered forever)');
    await h.bob.renderer.tasks.find((t) => t.task === 'stop', 'bob media stopped');
  } finally { await h.cleanup(); }
});

test('a dropped socket mid-call is signaling-reconnecting; the reconnect restores in-call with no re-offer and no second socket', async () => {
  const h = await twoPeers();
  try {
    await established(h);
    const offers = sends(h.relay).filter((b) => b.messages[0].callOffer === true).length;
    h.bob.socket.current.drop();
    assert.deepEqual(h.bob.session.status(), { state: 'signaling-reconnecting', reason: '', peer: aliceAci });
    // A hangup sent while Bob is offline waits in his mailbox and lands on the reconnect.
    h.bob.reconnect();
    assert.equal(h.bob.session.status().state, 'in-call');
    assert.equal(sends(h.relay).filter((b) => b.messages[0].callOffer === true).length, offers, 'no second offer');
    h.bob.socket.current.drop();
    await h.alice.session.end();
    assert.equal(h.bob.session.status().state, 'signaling-reconnecting');
    h.bob.reconnect();
    await reaches(h.bob, 'ended');
    assert.equal(h.bob.session.status().reason, 'peer-hangup');
  } finally { await h.cleanup(); }
});

test('placing while a call is live is refused locally: no second offer, the live call stands', async () => {
  const h = await twoPeers();
  try {
    await established(h);
    const before = sends(h.relay).length;
    assert.equal((await h.alice.session.place(bobAci)).state, 'in-call');
    assert.equal(sends(h.relay).length, before);
  } finally { await h.cleanup(); }
});

test('the media peer failing ends the call failed-media with one hangup (failed)', async () => {
  const h = await twoPeers();
  try {
    await established(h);
    h.alice.renderer.fail();
    await reaches(h.alice, 'ended');
    assert.equal(h.alice.session.status().reason, 'failed-media');
    await reaches(h.bob, 'ended');
    assert.equal(h.bob.docs.items.at(-1).reason, 'failed');
  } finally { await h.cleanup(); }
});
