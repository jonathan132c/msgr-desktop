// MSGR-15.17-DESKTOP: the media host side of the outgoing ringback. The PRODUCTION host script (src/renderer/call-media.js) runs verbatim
// in a node:vm realm over a fake window / port / <audio> player / AudioContext / RTCPeerConnection (fixtures/calls/media-host.mjs);
// the samples asserted are the ones the shipped script wrote into its AudioBuffer. The private channel (dist/main/call-media.js) and
// the Electron host (dist/main/call-media-electron.js, over a fake Electron runtime) are the production modules. Every wait is the
// host's own reply promise. Audibility itself is only observable by ear: docs/manual-tests.md MSGR-15.17-DESKTOP (PENDING).
// AC tests fail on the base (fixtures/calls/prefix-red-msgr-15-17.mjs); R tests are green before and after.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callMediaProtocol, createCallMediaLeg } from '../dist/main/call-media.js';
import { createElectronCallMedia } from '../dist/main/call-media-electron.js';
import { mediaHost, tonePower } from './fixtures/calls/media-host.mjs';

const rate = 8000;
const started = async (output = 'speaker') => {
  const h = mediaHost({ sampleRate: rate });
  assert.equal((await h.offer(output)).kind, 'sdp');
  return h;
};

test('MSGR-15.17 AC1b the host starts ONE looped tone into the call\'s own <audio> player and answers done only after it started', async () => {
  const h = await started();
  const reply = await h.send('ringback', { on: true });
  assert.equal(reply.kind, 'done');
  assert.equal(h.sources.length, 1);
  assert.deepEqual([h.sources[0].starts, h.sources[0].loop], [1, true], 'repetition comes from the source loop, not a timer');
  assert.equal(h.destinations.length, 1);
  assert.deepEqual(h.sources[0].connections, [h.destinations[0]], 'only into the media-stream destination, never the context\'s own hardware destination');
  assert.equal(h.player.srcObject, h.destinations[0].stream, 'the same player the call audio uses');
  assert.equal(h.player.muted, false, 'audible on the speaker output');
  assert.ok(h.player.plays >= 1);
  assert.equal((await h.send('ringback', { on: true })).kind, 'done', 'a repeated start is idempotent');
  assert.equal(h.sources.length, 1);
});

test('MSGR-15.17 AC1c the buffer is 6 s: 2 s of 440 + 480 Hz, then exactly 4 s of silence (the msgr-ios cadence)', async () => {
  const h = await started();
  assert.equal((await h.send('ringback', { on: true })).kind, 'done');
  const buffer = h.sources[0].buffer, data = buffer.getChannelData(0);
  assert.deepEqual([buffer.numberOfChannels, buffer.length, buffer.sampleRate], [1, 6 * rate, rate]);
  for (const hz of [440, 480]) {
    assert.ok(tonePower(data, 0, 2 * rate, rate, hz) > 1e-3, `${hz} Hz is present in the first 2 s`);
    assert.ok(tonePower(data, 0, 2 * rate, rate, 600) < tonePower(data, 0, 2 * rate, rate, hz) / 100, `${hz} Hz stands out from a neighbouring frequency`);
  }
  assert.ok(data.subarray(0, 2 * rate).some((x) => x !== 0));
  assert.ok(data.subarray(2 * rate).every((x) => x === 0), 'the last 4 s are exactly silent');
  assert.ok(Math.abs(data[0]) < 0.01 && Math.abs(data[2 * rate - 1]) < 0.01, 'ramped edges: no click');
  assert.ok(data.every((x) => Math.abs(x) <= 0.5), 'a moderate level');
});

test('MSGR-15.17 AC1g the media channel carries ringback as a strict boolean, resolves on done and rejects when the host refuses', async () => {
  const posted = [], timers = [];
  let receive = null;
  const channel = { post: (v) => posted.push(v), onMessage: (fn) => { receive = fn; }, onFailure() {}, stop() {} };
  const leg = createCallMediaLeg(channel, (fn, ms) => { timers.push([fn, ms]); return () => undefined; }, { state() {} }, 'speaker');
  assert.equal(typeof leg.ringback, 'function');
  const on = leg.ringback(true);
  assert.deepEqual(posted, [{ v: callMediaProtocol, id: 1, command: 'ringback', on: true }]);
  receive({ v: callMediaProtocol, id: 1, kind: 'done' });
  await on;
  const refused = leg.ringback('yes');
  assert.deepEqual(posted[1], { v: callMediaProtocol, id: 2, command: 'ringback', on: false }, 'anything but true is off');
  receive({ v: callMediaProtocol, id: 2, kind: 'failed' });
  await assert.rejects(refused, /call media failed/);
});

test('MSGR-15.17 AC2b the video call\'s host plays the identical tone: the command carries no video field and the buffer is the same', async () => {
  const voice = await started(), video = await started();
  assert.equal((await voice.send('ringback', { on: true })).kind, 'done');
  assert.equal((await video.send('ringback', { on: true })).kind, 'done');
  assert.deepEqual(video.sources[0].buffer.getChannelData(0), voice.sources[0].buffer.getChannelData(0));
  const posted = [];
  const leg = createCallMediaLeg({ post: (v) => { posted.push(v); }, onMessage() {}, onFailure() {}, stop() {} }, () => () => undefined, { state() {} });
  void leg.ringback(true).catch(() => undefined);
  assert.deepEqual(Object.keys(posted[0]).sort(), ['command', 'id', 'on', 'v']);
});

test('MSGR-15.17 AC3b the tone is stopped BEFORE the answer is applied and BEFORE any remote audio is attached, even if the off command was lost', async () => {
  const accepted = await started();
  assert.equal((await accepted.send('ringback', { on: true })).kind, 'done');
  assert.equal((await accepted.send('accept', { sdp: 'v=0' })).kind, 'done');
  const events = accepted.events;
  assert.ok(events.indexOf('source.stop') >= 0 && events.indexOf('source.stop') < events.indexOf('pc.setRemoteDescription:answer'), events.join(' > '));
  assert.equal(accepted.sources[0].stops, 1);

  const remote = await started();
  assert.equal((await remote.send('ringback', { on: true })).kind, 'done');
  remote.ontrack();
  const log = remote.events;
  assert.ok(log.indexOf('source.stop') >= 0 && log.indexOf('source.stop') < log.indexOf('player.srcObject:remote'), log.join(' > '));
  assert.equal(remote.player.srcObject, remote.remoteStream);
  assert.equal(remote.sources[0].disconnects, 1);
});

test('MSGR-15.17 AC3e once stopped, or once remote audio is attached, a ringback request is refused and starts nothing', async () => {
  const h = await started();
  assert.equal((await h.send('ringback', { on: true })).kind, 'done');
  h.ontrack();
  assert.equal((await h.send('ringback', { on: true })).kind, 'failed', 'never over the call\'s audio');
  assert.equal(h.sources.length, 1);
  assert.equal(h.sources[0].starts, 1);
  assert.equal(h.player.srcObject, h.remoteStream);

  const off = await started();
  assert.equal((await off.send('ringback', { on: true })).kind, 'done');
  assert.equal((await off.send('ringback', { on: false })).kind, 'done');
  assert.equal(off.sources[0].stops, 1);
  assert.equal(off.player.srcObject, null);
  assert.equal((await off.send('ringback', { on: true })).kind, 'failed', 'a stopped tone never restarts');
  assert.equal(off.sources.length, 1);
  assert.equal((await off.send('ringback', { on: false })).kind, 'done', 'stopping twice is harmless');
  assert.equal(off.sources[0].stops, 1);
});

test('MSGR-15.17 AC4h the Electron host is muted and destroyed synchronously by stop(), and takes no ringback request afterwards', async () => {
  const log = [], posted = [];
  let destroyed = false;
  const contents = { setWindowOpenHandler() {}, on() {}, once() {}, getURL: () => '', isDestroyed: () => false, setAudioMuted: (on) => log.push(`setAudioMuted:${on}`), mainFrame: { url: '', postMessage() {} },
    loadURL: () => new Promise(() => undefined) }; // MSGR-15.10-DESKTOP: the host loads through its webContents (a window's or a video call's view's)
  const win = { webContents: contents, on() {}, isDestroyed: () => destroyed, destroy: () => { destroyed = true; log.push('destroy'); }, loadURL: () => new Promise(() => undefined) };
  const port1 = { postMessage: (v) => posted.push(v), on() {}, start() {}, close: () => log.push('port1.close') };
  const session = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDisplayMediaRequestHandler() {}, webRequest: { onBeforeRequest() {} }, clearStorageData: () => Promise.resolve() };
  const runtime = { BrowserWindow: function BrowserWindow() { return win; }, MessageChannelMain: function MessageChannelMain() { return { port1, port2: { close() {} } }; },
    session: { fromPartition: () => session } };
  const leg = createElectronCallMedia(runtime)({ state() {} });
  assert.equal(typeof leg.ringback, 'function', 'the production host leg offers the ringback request');
  leg.stop();
  assert.deepEqual(log.slice(0, 2), ['setAudioMuted:true', 'destroy'], 'muted, then destroyed, before stop() returned');
  assert.equal(destroyed, true);
  await assert.rejects(leg.ringback(true), /call media busy/);
  assert.deepEqual(posted, [], 'nothing reaches a destroyed host');
});

test('MSGR-15.17 R5 the launcher\'s analyser output keeps the player muted: the tone is never audible in npm run call:media, and call audio still goes only to the analyser sink', async () => {
  const h = await started('analyser');
  h.ontrack();
  assert.equal(h.player.muted, true);
  assert.deepEqual(h.contexts[0].analyserInputs.map(([stream]) => stream), [h.remoteStream]);
  assert.ok(h.contexts[0].analyserInputs.every(([, target]) => target !== h.contexts[0].destination), 'the received audio is never connected to a hardware output');
  assert.equal(h.contexts[0].analysers.length, 1);
});

test('MSGR-15.17 R6 the host\'s other commands are unchanged: an unknown command, and a ringback with a non-boolean `on`, are answered failed', async () => {
  const h = await started();
  assert.equal((await h.send('dial')).kind, 'failed');
  assert.equal((await h.send('ringback', { on: 'true' })).kind, 'failed');
  assert.equal((await h.send('mute', { on: true })).kind, 'done');
  assert.equal(h.track.enabled, false);
  assert.equal(h.sources.length, 0, 'a non-boolean ringback started nothing');
});
