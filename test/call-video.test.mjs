// MSGR-15.10-DESKTOP: video in the production call state machine (dist/main/call.js) bound to the REAL MSGR-15.14 call-device service
// (dist/main/call-devices.js, fixtures/call-devices/harness.mjs: a sealed Map-backed store, scripted device lists, a fake consent) by
// the production binding (dist/main/call-video.js). Only the media HOST is faked (a recording leg: what it was opened with, which
// camera it was told to open, whether it was protected or stopped), plus the call fixture's clock, TURN and sealed `send`. Every wait
// is the machine's own promise or one event-loop turn (settle), bounded by node:test's own timeout; nothing sleeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindCallMedia } from '../dist/main/call-video.js';
import { inertShare } from './fixtures/calls/share-ports.mjs';
import { harness, relaunch, within } from './fixtures/call-devices/harness.mjs';
import { callPorts, createCall, peerAci, rowRef, sdp } from './fixtures/calls/state.mjs';

const callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e', otherCall = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
/** A description with an audio and a video section, DTLS-SRTP and relay candidates (built here, not by the production codec). */
const videoSdp = (byte = 'AB') => `${sdp({ byte })}m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\na=rtpmap:96 VP8/90000\r\n`;

/** The fake media host: one recording leg per call, scripted by `script` ({offer, camera: (device, n) => word}). */
function fakeHost(script = {}) {
  const hosts = [];
  const host = (events, video) => {
    const h = { events, video, media: null, cameraCalls: [], protects: 0, reveals: 0, areas: [], accepted: [], muted: [], stopped: false };
    h.offer = async (_servers, media) => { h.media = media; return script.offer ?? { kind: 'sdp', sdp: video ? videoSdp() : sdp() }; };
    h.answer = async (_servers, _sdp, media) => { h.media = media; return script.offer ?? { kind: 'sdp', sdp: video ? videoSdp() : sdp() }; };
    h.accept = async (remote) => { h.accepted.push(remote); };
    h.candidates = async () => undefined;
    h.mute = async (on) => { h.muted.push(on); };
    h.camera = async (on, device) => { h.cameraCalls.push([on, device]); return on ? (script.camera?.(device, h.cameraCalls.length) ?? 'on') : 'off'; };
    h.protect = () => { h.protects++; };
    h.reveal = async () => { h.reveals++; };
    h.videoArea = (area) => h.areas.push(area);
    h.stop = () => { h.stopped = true; };
    hosts.push(h);
    return h;
  };
  return { hosts, host };
}

/** The call over the real call devices (every kind chosen in Settings unless `choose` is false) and a fake host. */
async function setup({ choose = true, devices = null, script = {}, present } = {}) {
  const d = devices ?? harness({ present });
  if (choose) for (const kind of ['microphone', 'speaker', 'camera']) { await d.open(kind); await d.pick(kind, 1); }
  const { hosts, host } = fakeHost(script);
  const f = callPorts();
  const call = createCall({ ...f.ports, media: bindCallMedia({ devices: d.service, host, share: inertShare() }) });
  const record = () => JSON.stringify(d.data.get('inbox/call-devices') ?? null);
  /** An outgoing video call carried to in-call: placed, answered, media connected. */
  const inCall = async () => {
    assert.equal(await call.place(rowRef, { video: true }), true);
    call.received(peerAci, { callId, type: 'answer', video: true, sdp: videoSdp('CD') }, f.clock.now);
    await f.settle();
    hosts.at(-1).events.state('connected');
    return hosts.at(-1);
  };
  return { d, f, call, hosts, record, inCall };
}

test('MSGR-15.10 AC1 the call acquires the microphone, speaker and camera chosen in MSGR-15.14 through CallDevices.forCall: exactly them, also after a relaunch', async () => {
  const t = await setup();
  assert.equal(await t.call.place(rowRef, { video: true }), true);
  await t.f.settle();
  const h = t.hosts[0];
  assert.deepEqual(h.media, { microphone: 'raw-mic-b', speaker: 'raw-spk-b', video: true }, 'the host is opened with exactly the chosen devices');
  assert.deepEqual(h.cameraCalls, [[true, 'raw-cam-b']], 'the camera starts on the chosen camera');
  assert.equal(t.call.view().camera, 'on');
  assert.equal(t.call.view().cameraRef, t.d.service.device('camera', 1).ref, 'the call\'s own camera is the checked row');
  assert.deepEqual(t.d.acquisitions, [], 'the MSGR-15.14 acquiring host is not used: the call\'s own host takes the selection');
  // A relaunch: every per-launch ref changed, the sealed choice is what reaches the call (forCall\'s one-shot enumeration).
  const again = await setup({ choose: false, devices: relaunch(t.d) });
  assert.equal(await again.call.place(rowRef, { video: true }), true);
  assert.deepEqual(again.hosts[0].media, { microphone: 'raw-mic-b', speaker: 'raw-spk-b', video: true });
  assert.deepEqual(again.hosts[0].cameraCalls, [[true, 'raw-cam-b']]);
});

test('MSGR-15.10 AC1 a microphone nobody chose is mic-off, distinct from mic-denied: the host is never opened and nothing is sent', async () => {
  const off = await setup({ choose: false });
  assert.equal(await off.call.place(rowRef, { video: true }), false);
  assert.deepEqual([off.call.view().state, off.hosts.length, off.f.sent.length], ['mic-off', 0, 0]);
  const denied = await setup({ script: { offer: { kind: 'denied' } } });
  assert.equal(await denied.call.place(rowRef, { video: true }), false);
  assert.equal(denied.call.view().state, 'mic-denied');
  // Recoverable: choose a microphone, call again.
  await off.d.open('microphone'); await off.d.pick('microphone', 1);
  assert.equal(await off.call.place(rowRef, { video: true }), true);
  assert.equal(off.hosts[0].media.microphone, 'raw-mic-b');
});

test('MSGR-15.10 AC1 the selected camera and the toggle affect only this call: the stored record is byte-identical and the next call starts from Settings', async () => {
  const t = await setup();
  const before = t.record(), writes = t.d.writes.length;
  const h = await t.inCall();
  const refA = t.d.service.device('camera', 0).ref;
  assert.equal(await t.call.switchCamera(refA), true);
  assert.deepEqual(h.cameraCalls.at(-1), [true, 'raw-cam-a']);
  assert.equal(t.call.view().cameraRef, refA);
  assert.equal(await t.call.camera(false), true);
  assert.deepEqual([t.call.view().camera, t.call.view().cameraRef], ['off', '']);
  assert.deepEqual([t.record(), t.d.writes.length], [before, writes], 'neither the switch nor the toggle wrote the sealed record');
  assert.equal(t.d.service.device('camera', 1).selected, true, 'Settings still shows the chosen camera');
  t.call.end(); t.call.end();
  assert.equal(await t.call.place(rowRef, { video: true }), true);
  await t.f.settle();
  assert.deepEqual(t.hosts[1].cameraCalls, [[true, 'raw-cam-b']], 'the next call: Settings\' camera on again, not the switched camera or the toggled-off state');
});

test('MSGR-15.10 AC1 an unknown, stale or non-camera ref is refused whole: no camera is opened and the state stays', async () => {
  const t = await setup();
  const h = await t.inCall();
  await t.f.settle();
  const opened = h.cameraCalls.length;
  assert.equal(await t.call.switchCamera('f'.repeat(32)), false, 'a ref never listed');
  assert.equal(await t.call.switchCamera(t.d.service.device('microphone', 0).ref), false, 'a microphone ref is no camera');
  const gone = t.d.service.device('camera', 0).ref;
  t.d.change('camera', [{ id: 'raw-cam-b', label: 'External camera' }]);
  assert.equal(await t.call.switchCamera(gone), false, 'a camera unplugged since the list');
  assert.deepEqual([h.cameraCalls.length, t.call.view().camera], [opened, 'on']);
});

test('MSGR-15.10 AC1 a denied or unavailable camera leaves voice usable, and the two are distinct', async () => {
  const denied = await setup({ script: { camera: () => 'denied' } });
  const h = await denied.inCall();
  await denied.f.settle();
  assert.deepEqual([denied.call.view().state, denied.call.view().camera], ['in-call', 'denied']);
  assert.equal(await denied.call.mute(true), true, 'voice: Mute still works');
  assert.deepEqual(h.muted, [true]);
  assert.equal(h.stopped, false);
  assert.equal(denied.f.sent.some((s) => s.doc.type === 'hangup'), false, 'the call was never ended');
  const unplugged = await setup();
  const g = await unplugged.inCall();
  await unplugged.f.settle();
  assert.equal(unplugged.call.view().camera, 'on');
  g.events.camera('unavailable'); // the host: the camera track ended after an unplug
  assert.deepEqual([unplugged.call.view().state, unplugged.call.view().camera, unplugged.call.view().cameraRef], ['in-call', 'unavailable', '']);
  const unavailable = await setup({ script: { camera: () => 'unavailable' } });
  await unavailable.inCall(); await unavailable.f.settle();
  assert.equal(unavailable.call.view().camera, 'unavailable');
  assert.notEqual(unavailable.call.view().camera, denied.call.view().camera);
});

test('MSGR-15.10 AC1 a failed switch keeps the old camera and its state', async () => {
  const t = await setup({ script: { camera: (device) => (device === 'raw-cam-a' ? 'unavailable' : 'on') } });
  const h = await t.inCall();
  await t.f.settle();
  const refA = t.d.service.device('camera', 0).ref, refB = t.d.service.device('camera', 1).ref;
  assert.equal(await t.call.switchCamera(refA), false, 'the new camera would not open');
  assert.deepEqual([t.call.view().camera, t.call.view().cameraRef], ['on', refB], 'the old camera is still the one shown');
  assert.equal(h.stopped, false);
});

test('MSGR-15.10 AC2 locking stops the camera synchronously and leaves the call and the microphone alone; a camera is never restarted by itself', async () => {
  const t = await setup();
  const h = await t.inCall();
  await t.f.settle();
  t.d.service.protect(); // media-protection screenLocked -> voiceProtection -> protectVoice -> callDevices.protect()
  assert.equal(h.protects, 1, 'the host was told in the same turn (no await)');
  assert.equal(t.call.view().camera, 'protected');
  assert.deepEqual([t.call.view().state, h.stopped, h.muted], ['in-call', false, []], 'the call and the microphone go on');
  assert.deepEqual(h.cameraCalls.length, 1, 'nothing restarted the camera');
  t.d.service.revalidate(); // allowed again (the screen unlocked): still no camera
  assert.deepEqual([t.call.view().camera, h.cameraCalls.length], ['protected', 1]);
  assert.equal(await t.call.camera(true), true, 'only the user turns it back on');
  assert.deepEqual([h.cameraCalls.at(-1), t.call.view().camera], [[true, 'raw-cam-b'], 'on']);
});

test('MSGR-15.10 review (thread 136): a lock while the camera-on is pending keeps the card protected; the refused outcome never overwrites it', async () => {
  let answer = null;
  const t = await setup({ script: { camera: (_device, n) => (n === 3 ? new Promise((resolve) => { answer = resolve; }) : 'on') } });
  const h = await t.inCall();
  await t.f.settle();
  assert.equal(await t.call.camera(false), true);
  const on = t.call.camera(true); // the user's camera-on, still waiting for the host
  await t.f.settle();
  t.d.service.protect();
  assert.equal(t.call.view().camera, 'protected');
  answer('unavailable'); // the host refused it because of the lock
  await on;
  assert.deepEqual([t.call.view().camera, h.protects], ['protected', 1], 'the lock\'s state stays: the camera was stopped by the lock, not unavailable');
});

/** As the production host (call-media-electron.ts): while media may not be revealed it refuses a camera-on `unavailable`. */
const lockedHost = (h, locked) => {
  const camera = h.camera;
  h.revealable = () => !locked();
  h.camera = async (on, device) => (on && locked() ? (h.cameraCalls.push([on, device]), 'unavailable') : camera(on, device));
};

test('MSGR-15.10 readiness (repair 3): a camera-on while still locked keeps the card protected, never unavailable', async () => {
  let locked = false;
  const t = await setup();
  const h = await t.inCall();
  await t.f.settle();
  lockedHost(h, () => locked);
  locked = true; t.d.service.protect();
  assert.equal(t.call.view().camera, 'protected');
  await t.call.camera(true); // the user presses Turn camera on while the window is still hidden or locked
  assert.deepEqual([t.call.view().camera, h.cameraCalls.length], ['protected', 1], 'no camera was tried and the lock\'s state stays');
  locked = false; t.d.service.revalidate();
  assert.equal(await t.call.camera(true), true, 'once revealable, the user turns it back on');
  assert.equal(t.call.view().camera, 'on');
});

test('MSGR-15.10 AC2 every lock stops the camera: lock, unlock, camera on, lock again', async () => {
  const t = await setup();
  const h = await t.inCall();
  await t.f.settle();
  t.d.service.protect();
  assert.deepEqual([h.protects, t.call.view().camera], [1, 'protected']);
  t.d.service.revalidate();
  assert.equal(await t.call.camera(true), true);
  assert.equal(t.call.view().camera, 'on');
  t.d.service.protect(); // the second lock must reach the call's camera too
  assert.equal(h.protects, 2, 'the second lock told the host in the same turn');
  assert.equal(t.call.view().camera, 'protected');
  assert.deepEqual([t.call.view().state, h.stopped], ['in-call', false], 'the call goes on');
  assert.equal(await t.d.service.forCall({ ready() {}, failed() {} }), null, 'the call still holds the devices');
  t.call.end();
  const next = await within(t.d.service.forCall({ ready() {}, failed() {} }), 'the ended call freed the devices');
  assert.notEqual(next, null);
  next.dispose();
});

test('MSGR-15.10 AC2 unlinking stops everything synchronously, sends nothing and frees the devices', async () => {
  const t = await setup();
  const h = await t.inCall();
  await t.f.settle();
  const sent = t.f.sent.length;
  t.call.unlinked();
  assert.equal(h.stopped, true, 'the host is destroyed in the same turn');
  assert.deepEqual([t.call.view().state, t.call.view().reason, t.call.view().camera], ['ended', 'unlinked', 'off']);
  assert.equal(t.f.sent.length, sent, 'nothing is sent to the peer');
  const next = await within(t.d.service.forCall({ ready() {}, failed() {} }), 'the next call acquires: the devices were freed');
  assert.notEqual(next, null);
  next.dispose();
});

test('MSGR-15.10 AC2 video follows the existing encrypted media policy: a video description that is not DTLS-SRTP, or carries a non-relay candidate, ends failed-media', async () => {
  const unsecured = await setup();
  assert.equal(await unsecured.call.place(rowRef, { video: true }), true);
  unsecured.call.received(peerAci, { callId, type: 'answer', video: true, sdp: videoSdp('CD').replace('m=video 9 UDP/TLS/RTP/SAVPF 96', 'm=video 9 RTP/AVP 96') }, unsecured.f.clock.now);
  await unsecured.f.settle();
  assert.deepEqual([unsecured.call.view().state, unsecured.call.view().reason], ['ended', 'failed-media']);
  const direct = await setup({ script: { offer: { kind: 'sdp', sdp: videoSdp().replace('typ relay', 'typ host') } } });
  assert.equal(await direct.call.place(rowRef, { video: true }), false);
  assert.deepEqual([direct.call.view().state, direct.call.view().reason, direct.f.sent.length], ['ended', 'failed-media', 0], 'nothing was sent');
  const srtp = await setup({ script: { offer: { kind: 'sdp', sdp: `${videoSdp()}a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:c3ludGhldGljLWtleS1zeW50aGV0aWMta2V5\r\n` } } });
  assert.equal(await srtp.call.place(rowRef, { video: true }), false, 'no SDES');
});

test('MSGR-15.10 AC2 video:true rides every step of a video call and video:false every step of a voice call (MSGR-8.4-IOS)', async () => {
  const outgoing = await setup();
  await outgoing.inCall();
  outgoing.call.end();
  assert.deepEqual(outgoing.f.sent.map((s) => [s.doc.type, s.doc.video]), [['offer', true], ['hangup', true]]);
  const voice = await setup();
  assert.equal(await voice.call.place(rowRef), true);
  voice.call.received(peerAci, { callId, type: 'answer', video: false, sdp: sdp({ byte: 'CD' }) }, voice.f.clock.now);
  await voice.f.settle();
  voice.hosts[0].events.state('connected');
  voice.call.end();
  assert.deepEqual(voice.f.sent.map((s) => [s.doc.type, s.doc.video]), [['offer', false], ['hangup', false]]);
  assert.deepEqual([voice.hosts[0].media.video, voice.hosts[0].cameraCalls], [false, []], 'a voice call never opens a camera');
  assert.equal(await voice.call.camera(true), false);
  assert.equal(voice.call.videoArea({ x: 0, y: 0, width: 1, height: 1 }), false);
  // An incoming video offer: ringing as video, answered with video:true; a second video offer while busy gets a video:true busy.
  const incoming = await setup();
  incoming.call.received(peerAci, { callId, type: 'offer', video: true, sdp: videoSdp('CD') }, incoming.f.clock.now);
  assert.deepEqual([incoming.call.view().state, incoming.call.view().video], ['ringing', true]);
  assert.equal(await incoming.call.accept(), true);
  assert.deepEqual(incoming.f.sent.map((s) => [s.doc.type, s.doc.video]), [['answer', true]]);
  incoming.call.received('22222222-2222-4222-8222-222222222222', { callId: otherCall, type: 'offer', video: true, sdp: videoSdp('CD') }, incoming.f.clock.now);
  await incoming.f.settle();
  assert.deepEqual(incoming.f.sent.at(-1).doc, { callId: otherCall, video: true, type: 'busy' });
});

test('MSGR-15.10 the video area is forwarded to the host only while a video call is connecting or connected', async () => {
  const t = await setup();
  assert.equal(await t.call.place(rowRef, { video: true }), true);
  assert.equal(t.call.videoArea({ x: 1, y: 2, width: 3, height: 4 }), false, 'nothing to draw while calling');
  t.call.received(peerAci, { callId, type: 'answer', video: true, sdp: videoSdp('CD') }, t.f.clock.now);
  await t.f.settle();
  assert.equal(t.call.videoArea({ x: 1, y: 2, width: 3, height: 4 }), true);
  assert.deepEqual(t.hosts[0].areas, [{ x: 1, y: 2, width: 3, height: 4 }]);
  t.hosts[0].events.remoteVideo(true);
  assert.deepEqual([t.call.view().remoteVideo, t.call.view().video], [true, true]);
});
