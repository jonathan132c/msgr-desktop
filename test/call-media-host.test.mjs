// MSGR-15.10-DESKTOP: the PRODUCTION private call media host script (src/renderer/call-media.js) run verbatim in a vm realm
// (fixtures/calls/media-realm.mjs) over fake getUserMedia, RTCPeerConnection, tracks and elements. A track records its own stop() and
// readyState, a sender its replaceTrack calls and a <video> its srcObject, so "the correct track was stopped" and "no sink still holds a
// frame source" are direct assertions, not inferences. Every wait is a promise the script resolves, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { domError, loadMediaHost, page, within } from './fixtures/calls/media-realm.mjs';

const servers = [{ urls: ['turn:t.example.test:3478'], username: 'u', credential: 'p' }];
const cams = { 'raw-cam-a': 'raw-cam-a', 'raw-cam-b': 'raw-cam-b' };
/** A video call's host with its offer taken and a camera (raw-cam-a) on. */
async function onCall(options = {}) {
  const h = await loadMediaHost({ devices: { video: cams, ...options.devices } });
  const offer = await h.send('offer', { iceServers: servers, output: 'speaker', microphone: 'raw-mic-b', speaker: 'raw-spk-b', video: true });
  assert.equal(offer.kind, 'sdp');
  if (options.camera !== false) assert.deepEqual(await h.send('camera', { on: true, device: 'raw-cam-a' }), { v: 'msgr-call-media/1', id: 2, kind: 'camera', state: 'on' });
  return h;
}
const mic = (h) => h.created.find((t) => t.kind === 'audio');
const cameraTracks = (h) => h.created.filter((t) => t.kind === 'video');

test('MSGR-15.10 AC1 the host opens exactly the chosen microphone and speaker and a video call adds ONE sendrecv video section', async () => {
  const h = await loadMediaHost();
  const reply = await h.send('offer', { iceServers: servers, output: 'speaker', microphone: 'raw-mic-b', speaker: 'raw-spk-b', video: true });
  assert.equal(reply.kind, 'sdp');
  assert.deepEqual(h.requests, [{ audio: { deviceId: { exact: 'raw-mic-b' } }, video: false }], 'the exact microphone, no camera yet');
  assert.deepEqual(h.log.find(([what]) => what === 'setSinkId'), ['setSinkId', 'raw-spk-b']);
  assert.equal(h.document.audio.sinks.at(-1), 'raw-spk-b');
  assert.deepEqual(h.RTCPeerConnection.last.transceivers, [{ kind: 'video', init: { direction: 'sendrecv' } }]);
  assert.equal(h.RTCPeerConnection.last.config.iceTransportPolicy, 'relay', 'video follows the relay-only policy');
  assert.deepEqual(h.senders.length, 1);
  assert.equal(h.senders[0].track, null, 'no camera is opened by the offer');
});

test('MSGR-15.10 AC1 an answering host sends its camera on the OFFERED video section, never a second one the peer never receives', async () => {
  const h = await loadMediaHost({ devices: { video: cams } });
  const reply = await h.send('answer', { iceServers: servers, output: 'speaker', microphone: 'raw-mic-b', speaker: '', video: true, sdp: 'v=0\r\nm=audio\r\nm=video\r\n' });
  assert.equal(reply.kind, 'sdp');
  const pc = h.RTCPeerConnection.last;
  assert.deepEqual(pc.transceivers, [], 'an answerer adds no section of its own: addTransceiver sections are not matched to the offer');
  assert.deepEqual([pc.offered.direction, reply.sdp.includes('m=video sendrecv')], ['sendrecv', true], 'the offered section is answered sendrecv');
  assert.equal(h.senders.length, 1);
  assert.equal((await h.send('camera', { on: true, device: 'raw-cam-a' })).state, 'on');
  assert.equal(h.senders[0].track, cameraTracks(h)[0], 'the camera goes out through the offered section\'s sender (the one the peer receives)');
});

test('MSGR-15.9 a voice call is unchanged: the default microphone, no video section, no camera', async () => {
  const h = await loadMediaHost();
  const reply = await h.send('offer', { iceServers: servers, output: 'speaker' });
  assert.equal(reply.kind, 'sdp');
  assert.deepEqual(h.requests, [{ audio: true, video: false }]);
  assert.deepEqual([h.RTCPeerConnection.last.transceivers.length, h.senders.length], [0, 0]);
  assert.equal((await h.send('camera', { on: true, device: 'raw-cam-a' })).state, 'unavailable', 'a voice call has no camera to open');
  assert.equal(h.requests.length, 1);
});

test('MSGR-15.10 AC1 a track of another device, a missing device or a speaker that cannot be set is a failure, never a fallback; a refused permission is denied', async () => {
  const other = await loadMediaHost({ devices: { audio: { 'raw-mic-b': 'raw-mic-a' } } });
  assert.equal((await other.send('offer', { iceServers: servers, microphone: 'raw-mic-b', video: false })).kind, 'failed', 'the track says it is another device');
  assert.deepEqual(other.created.map((t) => t.readyState), ['ended'], 'the wrong device was released at once');
  const missing = await loadMediaHost({ devices: { audio: { 'raw-mic-b': domError('NotFoundError') } } });
  assert.equal((await missing.send('offer', { iceServers: servers, microphone: 'raw-mic-b', video: false })).kind, 'failed');
  const refused = await loadMediaHost({ devices: { audio: { 'raw-mic-b': domError('NotAllowedError') } } });
  assert.equal((await refused.send('offer', { iceServers: servers, microphone: 'raw-mic-b', video: false })).kind, 'denied');
  const sink = await loadMediaHost({ sinkFails: true });
  assert.equal((await sink.send('offer', { iceServers: servers, microphone: 'raw-mic-b', speaker: 'raw-spk-x', video: false })).kind, 'failed');
});

test('MSGR-15.10 AC1 a denied or unavailable camera leaves the microphone live: the two replies differ and nothing else is stopped', async () => {
  const denied = await onCall({ camera: false, devices: { video: { 'raw-cam-a': domError('NotAllowedError') } } });
  assert.equal((await denied.send('camera', { on: true, device: 'raw-cam-a' })).state, 'denied');
  assert.deepEqual([mic(denied).readyState, mic(denied).stops], ['live', 0]);
  const gone = await onCall({ camera: false, devices: { video: { 'raw-cam-a': domError('NotFoundError') } } });
  assert.equal((await gone.send('camera', { on: true, device: 'raw-cam-a' })).state, 'unavailable');
  const another = await onCall({ camera: false, devices: { video: { 'raw-cam-a': 'raw-cam-b' } } });
  assert.equal((await another.send('camera', { on: true, device: 'raw-cam-a' })).state, 'unavailable', 'a camera that reports another device is never kept');
  assert.deepEqual([cameraTracks(another)[0].readyState, mic(another).readyState], ['ended', 'live']);
  assert.equal(another.senders[0].track, null);
});

test('MSGR-15.10 AC2 switching camera opens the new one first, replaces the sender track, then stops only the OLD camera track', async () => {
  const h = await onCall();
  const [a] = cameraTracks(h);
  assert.equal(h.senders[0].track, a);
  const reply = await h.send('camera', { on: true, device: 'raw-cam-b' });
  assert.equal(reply.state, 'on');
  const order = h.log.map(([what, value]) => (what === 'getUserMedia' && value.includes('raw-cam-b') ? 'open-b' : what === 'replaceTrack' ? `replace-${value}` : what === 'stop' ? `stop-${value}` : null)).filter(Boolean);
  assert.deepEqual(order, ['replace-video-raw-cam-a', 'open-b', 'replace-video-raw-cam-b', 'stop-video-raw-cam-a'], 'the new camera is already sending when the old one stops');
  const b = cameraTracks(h)[1];
  assert.deepEqual([a.stops, a.readyState, b.readyState, mic(h).stops], [1, 'ended', 'live', 0], 'only the old camera stopped; the microphone was never touched');
  assert.equal(h.senders[0].track, b);
  assert.deepEqual(h.byId['self-view'].srcObject.getTracks(), [b], 'the self view holds only the new camera');
});

test('MSGR-15.10 AC2 a failed switch keeps the old camera live and sending', async () => {
  const h = await onCall({ devices: { video: { ...cams, 'raw-cam-b': domError('NotFoundError') } } });
  const [a] = cameraTracks(h);
  assert.equal((await h.send('camera', { on: true, device: 'raw-cam-b' })).state, 'unavailable');
  assert.deepEqual([a.readyState, a.stops, h.senders[0].track, h.byId['self-view'].srcObject.getTracks()], ['live', 0, a, [a]]);
});

test('MSGR-15.10 AC2 protect (lock, hide, minimize) stops the camera at once, empties every video sink and keeps the microphone; reveal restores the remote video only', async () => {
  const h = await onCall();
  const [a] = cameraTracks(h);
  const remote = h.track('video', 'remote');
  h.RTCPeerConnection.last.ontrack({ track: remote, streams: [] });
  assert.equal(h.byId['remote-video'].srcObject.getTracks()[0], remote, 'the peer\'s video is shown');
  await h.send('protect');
  assert.deepEqual([a.stops, a.readyState, h.senders[0].track, h.byId['self-view'].srcObject, h.byId['remote-video'].srcObject], [1, 'ended', null, null, null],
    'nothing holds a frame source');
  assert.deepEqual([mic(h).readyState, mic(h).stops], ['live', 0]);
  remote.muted = false; remote.onunmute(); // a frame arriving after the lock reaches no sink
  assert.equal(h.byId['remote-video'].srcObject, null);
  const opened = h.requests.length;
  assert.equal((await h.send('reveal')).kind, 'done');
  assert.equal(h.byId['remote-video'].srcObject.getTracks()[0], remote, 'the remote video is back');
  assert.deepEqual([h.byId['self-view'].srcObject, h.requests.length], [null, opened], 'a camera is never started again by itself');
});

test('MSGR-15.10 review: a remote mute / unmute only moves the "Camera off" badge; the <video> keeps its srcObject (no reload) for the same track', async () => {
  const h = await onCall();
  const remote = h.track('video', 'remote');
  h.RTCPeerConnection.last.ontrack({ track: remote, streams: [] });
  const first = h.byId['remote-video'].srcObject;
  assert.equal(first.getTracks()[0], remote);
  remote.muted = true; remote.onmute();
  assert.equal(h.byId['remote-badge'].hidden, false, 'muted: the badge shows');
  remote.muted = false; remote.onunmute();
  assert.equal(h.byId['remote-badge'].hidden, true, 'unmuted: the badge hides');
  assert.equal(h.byId['remote-video'].srcObject, first, 'the same MediaStream: the element was not re-attached');
});

test('MSGR-15.10 AC2 a camera that finishes opening after a lock is stopped, never attached', async () => {
  const h = await onCall({ camera: false });
  const gate = h.gate('raw-cam-a');
  const pending = h.send('camera', { on: true, device: 'raw-cam-a' });
  await h.send('protect');
  gate.release();
  assert.equal((await pending).state, 'off');
  assert.deepEqual([cameraTracks(h)[0].readyState, h.senders[0].track, h.byId['self-view'].srcObject], ['ended', null, null]);
});

test('MSGR-15.10 AC2 an unplugged camera is reported unsolicited as unavailable; the call keeps its microphone', async () => {
  const h = await onCall();
  const [a] = cameraTracks(h);
  a.onended();
  assert.equal((await h.event('camera')).state, 'unavailable');
  assert.deepEqual([h.senders[0].track, h.byId['self-view'].srcObject, mic(h).readyState], [null, null, 'live']);
});

test('MSGR-15.10 AC2 the peer\'s video is reported, and "Camera off" shows while it is not live', async () => {
  const h = await onCall({ camera: false });
  const remote = h.track('video', 'remote');
  remote.muted = true;
  h.RTCPeerConnection.last.ontrack({ track: remote, streams: [] });
  assert.equal((await h.event('video')).remote, false);
  assert.equal(h.byId['remote-badge'].hidden, false, 'the badge says Camera off');
  remote.muted = false; remote.onunmute();
  assert.equal(h.posted.filter((m) => m.kind === 'video').at(-1).remote, true);
  assert.equal(h.byId['remote-badge'].hidden, true);
});

test('MSGR-15.10 AC2 closing the page stops every track, the microphone too', async () => {
  const h = await onCall();
  h.emitWindow('pagehide');
  assert.deepEqual(h.created.map((t) => t.readyState), ['ended', 'ended']);
});

test('MSGR-15.10 AC1 the self view drags by pointer and by arrow key, always inside the page, so it never covers the controls outside it', async () => {
  const h = await onCall();
  const tile = h.byId['self-tile'];
  assert.equal(tile.hidden, false, 'shown while a camera is on');
  const start = tile.getBoundingClientRect();
  tile.emit('pointerdown', { button: 0, pointerId: 7, clientX: start.left + 10, clientY: start.top + 10 });
  tile.emit('pointermove', { pointerId: 7, clientX: 40, clientY: 30 });
  const moved = tile.getBoundingClientRect();
  assert.deepEqual([moved.left, moved.top], [30, 20], 'a measured delta: the tile followed the pointer from where it was grabbed');
  tile.emit('pointermove', { pointerId: 7, clientX: -500, clientY: -500 });
  assert.deepEqual([tile.getBoundingClientRect().left, tile.getBoundingClientRect().top], [0, 0], 'clamped at the top left');
  tile.emit('pointermove', { pointerId: 7, clientX: 9000, clientY: 9000 });
  const far = tile.getBoundingClientRect();
  assert.deepEqual([far.right, far.bottom], [page.width, page.height], 'clamped inside the page at the bottom right');
  tile.emit('pointerup', { pointerId: 7 });
  tile.emit('pointermove', { pointerId: 7, clientX: 1, clientY: 1 });
  assert.deepEqual([tile.getBoundingClientRect().right, tile.getBoundingClientRect().bottom], [page.width, page.height], 'released: it stays');
  assert.deepEqual(tile.pointers, [['capture', 7], ['release', 7]]);
  tile.emit('keydown', { key: 'ArrowLeft' });
  tile.emit('keydown', { key: 'ArrowUp' });
  const keyed = tile.getBoundingClientRect();
  assert.deepEqual([keyed.left, keyed.top], [far.left - 16, far.top - 16], 'the arrow keys nudge it by a measured step');
  for (let i = 0; i < 40; i++) tile.emit('keydown', { key: 'ArrowRight' });
  assert.equal(tile.getBoundingClientRect().right, page.width, 'the keyboard cannot leave the page either');
});
