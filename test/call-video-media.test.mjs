// MSGR-15.10-DESKTOP: msgr-call-media/1 widened in place (dist/main/call-media.js) over a controlled channel and timer, and the media
// host's per-call permission set (dist/main/call-security.js). Every wait is a promise the code under test resolves; nothing sleeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callMediaProtocol, callMediaReply, createCallMediaLeg } from '../dist/main/call-media.js';
import { callMediaPermission, mayCallMediaRequest } from '../dist/main/call-security.js';

function channel() {
  const posted = [], timers = [], states = [], cameras = [], remote = [];
  let receive = null, failure = null;
  const c = { posted, timers, states, cameras, remote, stopped: 0,
    post: (v) => posted.push(v), onMessage: (fn) => { receive = fn; }, onFailure: (fn) => { failure = fn; }, stop: () => { c.stopped++; } };
  const timer = (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; };
  const leg = createCallMediaLeg(c, timer, { state: (s) => states.push(s), camera: (s) => cameras.push(s), remoteVideo: (on) => remote.push(on) }, 'speaker');
  return { c, leg, reply: (v) => receive({ v: callMediaProtocol, ...v }), fail: () => failure() };
}
const servers = [{ urls: ['turn:t.example.test:3478'], username: 'u', credential: 'p' }];

test('MSGR-15.10 an offer carries the chosen microphone, speaker and video exactly when the call names them; a voice offer is the MSGR-15.9 request', () => {
  const video = channel();
  void video.leg.offer(servers, { microphone: 'raw-mic-b', speaker: 'raw-spk-b', video: true });
  assert.deepEqual(video.c.posted, [{ v: callMediaProtocol, id: 1, command: 'offer', iceServers: servers, output: 'speaker', microphone: 'raw-mic-b', speaker: 'raw-spk-b', video: true }]);
  const voice = channel();
  void voice.leg.offer(servers);
  assert.deepEqual(voice.c.posted, [{ v: callMediaProtocol, id: 1, command: 'offer', iceServers: servers, output: 'speaker' }]);
});

test('MSGR-15.10 the camera command posts {on, device}, resolves the host\'s camera word, and an off request names no device', async () => {
  const { c, leg, reply } = channel();
  const on = leg.camera(true, 'raw-cam-b');
  assert.deepEqual(c.posted[0], { v: callMediaProtocol, id: 1, command: 'camera', on: true, device: 'raw-cam-b' });
  reply({ id: 1, kind: 'camera', state: 'denied' });
  assert.equal(await on, 'denied');
  const off = leg.camera(false, 'raw-cam-b');
  assert.deepEqual(c.posted[1], { v: callMediaProtocol, id: 2, command: 'camera', on: false, device: '' });
  reply({ id: 2, kind: 'camera', state: 'off' });
  assert.equal(await off, 'off');
});

test('MSGR-15.10 the unsolicited camera and video events reach the call; a mistyped one terminates the host', () => {
  const { c, leg, reply } = channel();
  assert.ok(leg);
  reply({ id: 0, kind: 'camera', state: 'unavailable' });
  reply({ id: 0, kind: 'video', remote: true });
  assert.deepEqual([c.cameras, c.remote, c.stopped], [['unavailable'], [true], 0]);
  for (const bad of [{ id: 0, kind: 'camera', state: 'protected' }, { id: 0, kind: 'camera', state: 'on', extra: 1 }, { id: 0, kind: 'video', remote: 'yes' }, { id: 3, kind: 'video', remote: true }, { id: 0, kind: 'done' }]) {
    assert.equal(callMediaReply({ v: callMediaProtocol, ...bad }), null, JSON.stringify(bad));
  }
  const dead = channel();
  dead.reply({ id: 0, kind: 'camera', state: 'sleeping' });
  assert.deepEqual([dead.c.stopped, dead.c.states], [1, ['failed']]);
});

test('MSGR-15.10 AC2 protect is posted at once, never queued behind a request in flight and never answered; a stray reply to it terminates the host', () => {
  const { c, leg, reply } = channel();
  void leg.camera(true, 'raw-cam-b').catch(() => undefined);
  leg.protect();
  assert.deepEqual(c.posted.map((p) => p.command), ['camera', 'protect'], 'it did not wait for the camera request');
  reply({ id: 2, kind: 'done' });
  assert.deepEqual([c.stopped, c.states], [1, ['failed']], 'protect has no reply: an answer to it is unsolicited');
  const after = channel();
  after.leg.stop();
  after.leg.protect();
  assert.equal(after.c.posted.length, 0, 'a stopped host takes nothing more');
});

test('MSGR-15.10 the media host\'s permission is per call: audio by default, video only after this call\'s camera consent, speaker selection only with a chosen speaker, never combined', () => {
  const entry = 'file:///app/dist/renderer/call-media.html';
  const ask = (permission, media, granted) => callMediaPermission(true, permission, entry, entry, true, media, granted);
  assert.equal(ask('media', ['audio']), true, 'the MSGR-15.9 default');
  assert.equal(ask('media', ['video']), false, 'no consent yet');
  assert.equal(ask('media', ['video'], ['audio', 'video']), true);
  assert.equal(ask('media', ['audio', 'video'], ['audio', 'video']), false, 'combined is refused');
  assert.equal(ask('media', ['audio'], ['video']), false, 'audio needs its own grant');
  assert.equal(ask('speaker-selection', undefined), false);
  assert.equal(ask('speaker-selection', undefined, ['audio', 'speaker']), true);
  assert.equal(callMediaPermission(true, 'media', entry, 'file:///app/dist/renderer/index.html', true, ['video'], ['video']), false, 'a foreign frame');
  assert.equal(callMediaPermission(true, 'media', entry, entry, false, ['video'], ['video']), false, 'a subframe');
  assert.equal(callMediaPermission(false, 'media', entry, entry, true, ['video'], ['video']), false, 'a stopped host');
  assert.equal(callMediaPermission(true, 'geolocation', entry, entry, true, ['video'], ['video']), false);
});

/** The production host (dist/main/call-media-electron.js) over a fake Electron runtime whose page answers each camera request it is
 * posted; `posted` records the commands that reached the page, `video()` asks the partition's permission check for a video request. */
async function productionHost(options) {
  const entry = new URL('../dist/renderer/call-media.html', import.meta.url).href;
  let check = null, loaded = null, receive = null;
  const posted = [];
  const contents = { setWindowOpenHandler() {}, on() {}, once: (name, fn) => { if (name === 'did-finish-load') loaded = fn; }, getURL: () => entry,
    isDestroyed: () => false, setAudioMuted() {}, mainFrame: { url: entry, postMessage() {} }, loadURL: () => new Promise(() => undefined) };
  const win = { webContents: contents, on() {}, isDestroyed: () => false, destroy() {} };
  // The fake host answers each camera request it is posted (the leg runs one request at a time); protect is never answered.
  const port1 = { postMessage: (v) => { posted.push(v.command === 'camera' ? `camera:${v.on}` : v.command);
    if (v.command === 'camera') queueMicrotask(() => receive({ data: { v: callMediaProtocol, id: v.id, kind: 'camera', state: v.on ? 'on' : 'off' } })); },
    on: (name, fn) => { if (name === 'message') receive = fn; }, start() {}, close() {} };
  const session = { setPermissionRequestHandler() {}, setPermissionCheckHandler: (fn) => { check = fn; }, setDisplayMediaRequestHandler() {}, webRequest: { onBeforeRequest() {} } };
  const runtime = { BrowserWindow: function BrowserWindow() { return win; }, MessageChannelMain: function MessageChannelMain() { return { port1, port2: { close() {} } }; },
    session: { fromPartition: () => session } };
  const { createElectronCallMedia } = await import('../dist/main/call-media-electron.js');
  const leg = createElectronCallMedia(runtime, options)({ state() {} });
  loaded();
  return { leg, posted, video: () => check(contents, 'media', entry, { requestingUrl: entry, isMainFrame: true, mediaType: 'video' }) };
}
/** A camera consent prompt the test answers: `asked` counts prompts, `answer(v)` resolves the pending one. */
function deferredConsent() {
  const c = { asked: 0, answer: null };
  c.camera = () => { c.asked++; return new Promise((resolve) => { c.answer = resolve; }); };
  return c;
}

test('MSGR-15.10 review (thread 136): a protect while the camera consent is pending refuses the camera-on: no grant, no camera command after protect', async () => {
  const consent = deferredConsent();
  const { leg, posted, video } = await productionHost({ camera: consent.camera, allowed: () => true });
  const on = leg.camera(true, 'raw-cam-b');
  assert.equal(consent.asked, 1);
  leg.protect(); // a lock, hide or minimize while macOS asks
  consent.answer(true);
  assert.notEqual(await on, 'on', 'the camera did not start after the protect');
  assert.equal(video(), false, 'the video grant was not restored');
  assert.deepEqual(posted, ['protect'], 'no camera command reached the host');
  leg.stop();
});

test('MSGR-15.10 review (thread 136): media no longer revealable when the consent resolves refuses the camera-on', async () => {
  const consent = deferredConsent();
  let allowed = true;
  const { leg, posted, video } = await productionHost({ camera: consent.camera, allowed: () => allowed });
  const on = leg.camera(true, 'raw-cam-b');
  allowed = false; // the screen locked while macOS asked
  consent.answer(true);
  assert.notEqual(await on, 'on');
  assert.deepEqual([video(), posted], [false, []]);
  leg.stop();
});

test('MSGR-15.10 review (thread 136): a camera-on while media may not be revealed is refused at once, without a consent prompt or a grant', async () => {
  const consent = deferredConsent();
  const { leg, posted, video } = await productionHost({ camera: consent.camera, allowed: () => false });
  leg.protect();
  assert.notEqual(await leg.camera(true, 'raw-cam-b'), 'on');
  assert.deepEqual([consent.asked, video(), posted], [0, false, ['protect']]);
  leg.stop();
});

test('MSGR-15.10 review (thread 136): a camera-on queued behind another request when protect runs never reaches the host', async () => {
  const { c, leg, reply } = channel();
  const ringback = leg.ringback(true);
  const on = leg.camera(true, 'raw-cam-b'); // queued behind the ringback request in flight
  leg.protect();
  reply({ id: 1, kind: 'done' });
  await ringback;
  assert.notEqual(await on, 'on');
  assert.deepEqual(c.posted.map((p) => p.command), ['ringback', 'protect'], 'the queued camera command was dropped, never posted after protect');
  assert.equal(c.stopped, 0);
});

test('MSGR-15.10 review: the production host revokes THIS call\'s video grant when the camera is turned off, and only the next camera-on grants it again', async () => {
  const { leg, video } = await productionHost({ camera: () => Promise.resolve(true), allowed: () => true });
  assert.equal(video(), false, 'no camera consent yet');
  assert.equal(await leg.camera(true, 'raw-cam-b'), 'on');
  assert.equal(video(), true, 'camera-on grants video to this call');
  assert.equal(await leg.camera(false, ''), 'off');
  assert.equal(video(), false, 'camera-off revokes it: the host page can no longer open the camera');
  assert.equal(await leg.camera(true, 'raw-cam-b'), 'on');
  assert.equal(video(), true, 'the next camera-on grants it again');
  leg.stop();
});

test('MSGR-15.10 the media host loads exactly its entrypoint, script and the two theme files', () => {
  const entry = 'file:///app/dist/renderer/call-media.html';
  for (const file of ['call-media.html', 'call-media.js', 'tokens.css', 'call.css']) assert.equal(mayCallMediaRequest(`file:///app/dist/renderer/${file}`, entry), true, file);
  for (const url of ['file:///app/dist/renderer/index.html', 'file:///app/dist/renderer/workspace.css', 'file:///app/dist/renderer/call-settings.css', 'https://turn.example.test/call.css',
    'file:///app/dist/preload/call-media.cjs', 'file:///app/dist/renderer/call.css?x=1']) assert.equal(mayCallMediaRequest(url, entry), false, url);
});
