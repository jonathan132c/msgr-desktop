// MSGR-15.9-DESKTOP AC1 (automated half): with the phone offline and this computer linked, the PRODUCTION call path between two
// controlled peers over the fake relay (fixtures/calls/harness.mjs: call.ts + messages.ts callSignal / receive routing + the
// real outbox / delivery session + real libsignal on both ends; only TURN, the media host and the clock are controlled).
// Signaling and key agreement complete (each side's DTLS fingerprint reaches the other only inside sealed `call` documents),
// the call ends cleanly, no relay-visible byte carries the session descriptions, and nothing is logged. Every wait is a
// production settled() signal, bounded and named. MSGR_CALLS_BREAK=log-sdp loads the broken candidate that logs the
// description (fixtures/calls/broken-candidate.mjs; its red run is retained).
import test from 'node:test';
import assert from 'node:assert/strict';
import { aliceSdp, callHarness, callId } from './fixtures/calls/harness.mjs';
import { fingerprint } from './fixtures/calls/state.mjs';

/** Captures everything the process would log (console.* and the two std streams) while `work` runs, still printing it. */
async function capturingLogs(work) {
  const lines = [], saved = {}, methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'];
  for (const m of methods) { saved[m] = console[m]; console[m] = (...args) => { lines.push(args.map(String).join(' ')); }; }
  const writes = [process.stdout.write, process.stderr.write];
  for (const stream of [process.stdout, process.stderr]) { const original = stream.write; stream.write = (chunk, ...rest) => { lines.push(String(chunk)); return original.call(stream, chunk, ...rest); }; }
  try { await work(); } finally { for (const m of methods) console[m] = saved[m]; [process.stdout.write, process.stderr.write] = writes; }
  return lines.join('\n');
}
const secrets = ['quartz-own-sdp-canary', 'quartz-alice-sdp-canary', 'a=fingerprint', fingerprint('AB'), fingerprint('CD'), 'a=candidate', 'opus/48000', 'synthetic-turn-password', 'Alice'];

test('MSGR-15.9 AC1 production call path: signaling and key agreement complete, the call ends cleanly, no plaintext reaches the relay and nothing secret is logged', async () => {
  const c = await callHarness();
  try {
    const ref = await c.f.ref('Alice Liddell');
    const logged = await capturingLogs(async () => {
      assert.deepEqual(await c.invoke('call.place', { ref, video: false }), { schemaVersion: 1, placed: true, state: 'calling' });
      await c.f.settled('offer sent');
      const offers = await c.aliceReads();
      assert.deepEqual(offers.map((o) => [o.type, o.doc.kind, o.doc.type, o.doc.callId, o.doc.video]), [['call', 'call', 'offer', callId, false]],
        'ONE sealed offer per Alice device read, envelope type call');
      assert.ok(offers[0].doc.sdp.includes(`a=fingerprint:sha-256 ${fingerprint('AB')}`), 'Alice holds this computer\'s DTLS fingerprint');
      await c.fromAlice({ callId, type: 'answer', sdp: aliceSdp });
      assert.equal((await c.invoke('call.status')).state, 'connecting');
      assert.deepEqual(c.legs[0].accepted, [aliceSdp], 'this computer\'s host holds Alice\'s DTLS fingerprint: key agreement complete');
      c.legs[0].events.state('connected');
      assert.equal((await c.invoke('call.status')).state, 'in-call');
      assert.deepEqual(await c.invoke('call.end'), { schemaVersion: 1, done: true, state: 'ended' });
      await c.f.settled('hangup sent');
      assert.deepEqual((await c.aliceReads()).map((o) => [o.doc.type, o.doc.callId, o.doc.reason]), [['hangup', callId, undefined]], 'a clean end: ONE hangup');
      assert.equal(c.legs[0].stopped, true);
      assert.deepEqual((await c.invoke('call.status')).reason, 'hangup');
    });
    // Relay-visible bytes: every request this computer made (method, path, body) and every pushed frame.
    const relay = JSON.stringify([c.f.h.requests, c.f.h.frames ?? null]);
    for (const secret of secrets.slice(0, 7)) assert.ok(!relay.includes(secret), `the relay never sees ${secret}`);
    for (const secret of secrets) assert.ok(!logged.includes(secret), `nothing logs ${secret}`);
    assert.equal(c.f.messages.refusals().unsupported, 0);
  } finally { await c.cleanup(); }
});

test('MSGR-15.9 AC1 an incoming sealed offer rings; Accept sends ONE sealed answer; Alice\'s hang-up ends it peer-hangup; nothing is a message row', async () => {
  const c = await callHarness();
  try {
    await c.fromAlice({ callId, type: 'offer', sdp: aliceSdp });
    assert.deepEqual(await c.invoke('call.status'), { schemaVersion: 1, state: 'ringing', reason: '', incoming: true, muted: false, ringback: false, revision: 1, video: false, camera: 'off', remoteVideo: false, cameraRef: '', window: 'none', withheld: false, withheldNote: '', share: 'off', shareLabel: '' });
    assert.deepEqual(await c.invoke('call.accept'), { schemaVersion: 1, accepted: true, state: 'connecting' });
    await c.f.settled('answer sent');
    const answers = await c.aliceReads();
    assert.deepEqual(answers.map((o) => [o.type, o.doc.type, o.doc.callId]), [['call', 'answer', callId]]);
    assert.equal(c.legs[0].remote, aliceSdp);
    await c.fromAlice({ callId, type: 'hangup' });
    assert.deepEqual([(await c.invoke('call.status')).state, (await c.invoke('call.status')).reason], ['ended', 'peer-hangup']);
    assert.ok((await c.f.transcript('Alice Liddell')).every((row) => !String(row.text).includes('quartz')), 'no call step became a transcript row');
  } finally { await c.cleanup(); }
});

test('MSGR-15.9 AC1 a call step in a no-wake typing envelope rings nothing (refused unsupported)', async () => {
  const c = await callHarness();
  try {
    await c.fromAlice({ callId, type: 'offer', sdp: aliceSdp }, { type: 'typing' });
    assert.equal((await c.invoke('call.status')).state, 'idle', 'the no-wake typing tag carries only a typing document');
    assert.ok(c.f.messages.refusals().unsupported >= 1);
  } finally { await c.cleanup(); }
});
