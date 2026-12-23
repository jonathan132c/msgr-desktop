// MSGR-15.12-DESKTOP: the private media channel msgr-call-media/1 widened in place for a screen share, at its three seams:
//   1. the protocol (dist/main/call-media.js): the share reply words re-derived strictly, `unshare` posted at once and never answered, `gone` only unsolicited;
//   2. the production host (dist/main/call-media-electron.js) over a fake Electron session: the display request handler grants ONE chosen source once, to the
//      main frame of an authorized host that holds the `display` grant, and denies every other request; the permission predicate (call-security.js);
//   3. the realm: the PRODUCTION page script (src/renderer/call-media.js) over fakes of the platform (fixtures/calls/media-realm.mjs): the track verified against the
//      choice, replaced on the EXISTING sender with no renegotiation, stopped by unshare / ended / pagehide, kept by a hide, and the camera interplay.
// Every wait is a promise the code under test resolves; nothing sleeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callMediaProtocol, callMediaReply, createCallMediaLeg } from '../dist/main/call-media.js';
import { callMediaPermission } from '../dist/main/call-security.js';
import { createElectronCallMedia } from '../dist/main/call-media-electron.js';
import { domError, loadMediaHost, turns } from './fixtures/calls/media-realm.mjs';

const reply = (v) => ({ v: callMediaProtocol, ...v });
function channel() {
  const posted = [], timers = [], shares = [];
  let receive = null;
  const c = { posted, timers, shares, stopped: 0, post: (v) => posted.push(v), onMessage: (fn) => { receive = fn; }, onFailure() {}, stop: () => { c.stopped++; } };
  const timer = (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; };
  const states = [];
  const leg = createCallMediaLeg(c, timer, { state: (s) => states.push(s), share: (s) => shares.push(s) }, 'speaker');
  return { c, leg, states, send: (v) => receive(reply(v)) };
}

test('MSGR-15.12 protocol: a share reply is exactly {id, kind, state}; gone only as the unsolicited id-0 event, every other word only as an answer', () => {
  for (const state of ['on', 'off', 'denied', 'unavailable']) assert.notEqual(callMediaReply(reply({ id: 3, kind: 'share', state })), null, state);
  assert.notEqual(callMediaReply(reply({ id: 0, kind: 'share', state: 'gone' })), null);
  for (const bad of [{ id: 0, kind: 'share', state: 'on' }, { id: 0, kind: 'share', state: 'off' }, { id: 3, kind: 'share', state: 'gone' }, { id: 3, kind: 'share', state: 'locked' },
    { id: 3, kind: 'share', state: 'on', extra: 1 }, { id: 3, kind: 'share' }, { id: 3, kind: 'share', state: 1 }]) assert.equal(callMediaReply(reply(bad)), null, JSON.stringify(bad));
});

test('MSGR-15.12 protocol: share posts {on, source, surface} and resolves the host\'s word; the unsolicited gone reaches the call; a malformed or late share reply terminates the host', async () => {
  const { c, leg, send, states } = channel();
  const on = leg.share('screen:1:0', 'monitor');
  assert.deepEqual(c.posted[0], { v: callMediaProtocol, id: 1, command: 'share', on: true, source: 'screen:1:0', surface: 'monitor' });
  send({ id: 1, kind: 'share', state: 'on' });
  assert.equal(await on, 'on');
  send({ id: 0, kind: 'share', state: 'gone' });
  assert.deepEqual([c.shares, c.stopped, states], [['gone'], 0, []]);
  send({ id: 5, kind: 'share', state: 'on' }); // nothing is waiting for it: unsolicited and late
  assert.deepEqual([c.stopped, states], [1, ['failed']]);
  const dead = channel();
  dead.send({ id: 0, kind: 'share', state: 'on' });
  assert.deepEqual([dead.c.stopped, dead.states], [1, ['failed']]);
});

test('MSGR-15.12 protocol: unshare is posted at once behind a request in flight, drops a queued share-on, is never answered, and a stray reply to it terminates the host', async () => {
  const { c, leg, send, states } = channel();
  void leg.ringback(true).catch(() => undefined);
  const queued = leg.share('screen:1:0', 'monitor'); // queued behind the ringback request
  leg.unshare();
  assert.deepEqual(c.posted.map((p) => p.command), ['ringback', 'unshare'], 'unshare did not wait, and the queued share never reached the host');
  assert.equal(await queued, 'unavailable', 'the dropped share-on answers unavailable');
  send({ id: 2, kind: 'done' });
  assert.deepEqual([c.stopped, states], [1, ['failed']], 'unshare has no reply: an answer to it is unsolicited');
  const after = channel();
  after.leg.stop();
  after.leg.unshare();
  assert.equal(after.c.posted.length, 0, 'a stopped host takes nothing more');
});

test('MSGR-15.12 permission: display-capture only while THIS host holds the display grant, from its own main frame; media (video) stays the camera\'s', () => {
  const entry = 'file:///app/dist/renderer/call-media.html';
  const ask = (permission, media, granted) => callMediaPermission(true, permission, entry, entry, true, media, granted);
  assert.equal(ask('display-capture', undefined, ['audio']), false);
  assert.equal(ask('display-capture', undefined, ['audio', 'display']), true);
  assert.equal(ask('media', ['video'], ['audio', 'display']), false, 'a display grant is not the camera\'s');
  assert.equal(callMediaPermission(true, 'display-capture', entry, 'file:///elsewhere.html', true, undefined, ['display']), false, 'a foreign frame');
  assert.equal(callMediaPermission(true, 'display-capture', entry, entry, false, undefined, ['display']), false, 'a subframe');
  assert.equal(callMediaPermission(false, 'display-capture', entry, entry, true, undefined, ['display']), false, 'a stopped host');
});

/** The production host over a fake Electron session: the page answers each share request, `handler(request)` is the display handler's verdict. */
async function productionHost({ answer = 'on' } = {}) {
  const entry = new URL('../dist/renderer/call-media.html', import.meta.url).href;
  let check = null, loaded = null, display = null, receive = null;
  const posted = [], frame = { url: entry, postMessage() {} }, foreign = { url: 'file:///other.html', postMessage() {} };
  const contents = { setWindowOpenHandler() {}, on() {}, once: (name, fn) => { if (name === 'did-finish-load') loaded = fn; }, getURL: () => entry, isDestroyed: () => false,
    setAudioMuted() {}, mainFrame: frame, loadURL: () => new Promise(() => undefined) };
  const win = { webContents: contents, on() {}, isDestroyed: () => false, destroy() {} };
  const port1 = { postMessage: (v) => { posted.push(v.command === 'share' ? `share:${v.source}:${v.surface}` : v.command);
    if (v.command === 'share') queueMicrotask(() => receive({ data: { v: callMediaProtocol, id: v.id, kind: 'share', state: answer } })); },
  on: (name, fn) => { if (name === 'message') receive = fn; }, start() {}, close() {} };
  const session = { setPermissionRequestHandler() {}, setPermissionCheckHandler: (fn) => { check = fn; }, setDisplayMediaRequestHandler: (fn) => { display = fn; }, webRequest: { onBeforeRequest() {} } };
  const runtime = { BrowserWindow: function BrowserWindow() { return win; }, MessageChannelMain: function MessageChannelMain() { return { port1, port2: { close() {} } }; }, session: { fromPartition: () => session } };
  const leg = createElectronCallMedia(runtime, {})({ state() {} }, false);
  const handler = (request = {}) => new Promise((resolve) => display({ frame, videoRequested: true, audioRequested: false, securityOrigin: 'file://', userGesture: false, ...request }, resolve));
  const permitted = () => check(contents, 'display-capture', 'file://', { requestingUrl: entry, isMainFrame: true, mediaType: 'video' });
  return { leg, posted, handler, permitted, authorize: () => loaded(), frame, foreign };
}
const choice = { id: 'window:42:0', kind: 'window', label: 'Quarterly plan' };

test('MSGR-15.12 host: the display handler answers the ONE chosen source, once, video only, to the main frame of an authorized host holding the grant', async () => {
  const h = await productionHost();
  assert.equal(await h.handler(), null, 'no source chosen yet: denied');
  h.authorize();
  assert.equal(await h.handler(), null, 'an authorized host with nothing chosen is denied');
  const shared = h.leg.share(choice);
  assert.equal(h.permitted(), true, 'the host holds `display` while the share starts');
  assert.deepEqual(await h.handler({ audioRequested: true }), null, 'audio is never granted');
  assert.deepEqual(await h.handler({ videoRequested: false }), null, 'a request with no video is denied');
  assert.equal(await h.handler({ frame: h.foreign }), null, 'another frame');
  assert.equal(await h.handler({ frame: null }), null, 'a destroyed frame');
  assert.deepEqual(await h.handler(), { video: { id: 'window:42:0', name: 'Quarterly plan' } });
  assert.equal(await h.handler(), null, 'a second request is denied: the choice was handed over once');
  assert.equal(await shared, 'on');
  assert.deepEqual(h.posted, ['share:window:42:0:window']);
  assert.equal(h.permitted(), true);
  h.leg.unshare();
  assert.deepEqual([h.permitted(), await h.handler(), h.posted.at(-1)], [false, null, 'unshare'], 'unshare revokes the grant and the handler denies afterwards');
  h.leg.stop();
});

test('MSGR-15.12 host: a share the page denies or cannot open revokes the grant and the pending source at once; a display share maps to the monitor surface', async () => {
  for (const answer of ['denied', 'unavailable']) {
    const h = await productionHost({ answer });
    h.authorize();
    assert.equal(await h.leg.share({ id: 'screen:1:0', kind: 'display', label: 'Entire screen' }), answer);
    assert.deepEqual([h.permitted(), await h.handler(), h.posted[0]], [false, null, 'share:screen:1:0:monitor']);
    h.leg.stop();
  }
  const stopped = await productionHost();
  stopped.authorize();
  stopped.leg.stop();
  assert.equal(await stopped.leg.share(choice), 'unavailable', 'a stopped host shares nothing');
});

// ---- the realm: the production page script ----
const offerFields = { iceServers: [], output: 'analyser', microphone: '', speaker: '', video: true };
const monitor = { deviceId: 'screen:1:0', surface: 'monitor' }, window = { deviceId: 'window:42:0', surface: 'window' };
async function realmCall(display = async () => monitor, options = {}) {
  const realm = await loadMediaHost({ devices: { video: { 'raw-cam-b': 'raw-cam-b' } }, display, ...options });
  assert.equal((await realm.send('offer', offerFields)).kind, 'sdp');
  return realm;
}
const share = (realm, source = 'screen:1:0', surface = 'monitor') => realm.send('share', { on: true, source, surface });

test('MSGR-15.12 realm: the display track replaces the track on the EXISTING video sender: one peer connection, no addTrack / addTransceiver / createOffer / setLocalDescription afterwards', async () => {
  const realm = await realmCall();
  const pc = realm.RTCPeerConnection.last, sender = realm.senders[0];
  const spy = { added: pc.audio.length, transceivers: pc.transceivers.length, local: pc.localCalls };
  let offers = 0; const createOffer = pc.createOffer.bind(pc); pc.createOffer = () => { offers++; return createOffer(); };
  assert.deepEqual(await share(realm), { v: callMediaProtocol, id: 2, kind: 'share', state: 'on' });
  assert.deepEqual(realm.displayRequests, [{ video: true, audio: false }]);
  const track = realm.displayTracks[0];
  assert.deepEqual([sender.track, sender.replaced.length, track.stops], [track, 1, 0]);
  assert.equal(realm.RTCPeerConnection.last, pc);
  assert.deepEqual([pc.audio.length, pc.transceivers.length, pc.localCalls, offers], [spy.added, spy.transceivers, spy.local, 0]);
});

test('MSGR-15.12 realm: a track that is not the chosen source (another surface or another device) is stopped and never sent; a refused permission is denied; no track is left live', async () => {
  for (const [name, answer, expected] of [['another surface', async () => window, 'unavailable'], ['another device', async () => ({ deviceId: 'screen:2:0', surface: 'monitor' }), 'unavailable'],
    ['denied', async () => domError('NotAllowedError'), 'denied'], ['security', async () => domError('SecurityError'), 'denied'], ['broken', async () => domError('AbortError'), 'unavailable']]) {
    const realm = await realmCall(answer);
    assert.equal((await share(realm)).state, expected, name);
    assert.equal(realm.senders[0].track, null, `${name}: nothing reached the sender`);
    assert.deepEqual(realm.created.filter((t) => t.displaySurface).map((t) => [t.readyState, t.stops]).every(([s, n]) => s === 'ended' && n === 1), true, `${name}: no capture track stays live`);
  }
  const noSurface = await realmCall(async () => ({ deviceId: 'screen:1:0', surface: undefined }));
  assert.equal((await share(noSurface)).state, 'unavailable', 'a track that does not report its surface fails closed');
  const missing = await realmCall(null);
  assert.equal((await share(missing)).state, 'denied', 'with no handler answer getDisplayMedia is a NotAllowedError');
});

test('MSGR-15.12 realm: a share needs a video call and a peer connection: a voice page, a malformed command or a second share answers unavailable and opens nothing', async () => {
  const voice = await loadMediaHost({ display: async () => monitor });
  assert.equal((await voice.send('offer', { ...offerFields, video: false })).kind, 'sdp');
  assert.equal((await share(voice)).state, 'unavailable');
  const realm = await realmCall();
  for (const bad of [{ on: true, source: '', surface: 'monitor' }, { on: true, source: 'screen:1:0', surface: 'tab' }, { on: true, source: 5, surface: 'monitor' }]) assert.equal((await realm.send('share', bad)).state, 'unavailable', JSON.stringify(bad));
  assert.equal(realm.displayRequests.length, 0);
  assert.equal((await share(realm)).state, 'on');
  assert.equal((await share(realm)).state, 'unavailable', 'a share is already running');
  assert.equal(realm.displayRequests.length, 1);
  assert.equal((await realm.send('share', { on: false })).kind, 'failed', 'only on:true is a command');
});

test('MSGR-15.12 realm: unshare stops the track (stops 1, ended) and empties the sender with no reply; a second one changes nothing; pagehide stops it too', async () => {
  const realm = await realmCall();
  await share(realm);
  const track = realm.displayTracks[0], sender = realm.senders[0], before = realm.posted.length;
  await realm.send('unshare');
  await turns(() => sender.track === null, 'the sender is emptied');
  assert.deepEqual([track.stops, track.readyState, sender.track, realm.posted.length], [1, 'ended', null, before], 'nothing was answered');
  await realm.send('unshare');
  assert.equal(track.stops, 1);
  const leaving = await realmCall();
  await share(leaving);
  leaving.emitWindow('pagehide');
  assert.deepEqual([leaving.displayTracks[0].stops, leaving.displayTracks[0].readyState], [1, 'ended']);
});

test('MSGR-15.12 realm: an unshare that overtakes a share still opening makes it stop its own track and answer off; nothing reaches the sender', async () => {
  let release;
  const realm = await realmCall(() => new Promise((resolve) => { release = () => resolve(monitor); }));
  const opening = share(realm);
  await turns(() => release !== undefined, 'getDisplayMedia is asked');
  await realm.send('unshare');
  release();
  assert.equal((await opening).state, 'off');
  assert.deepEqual([realm.senders[0].track, realm.displayTracks[0].stops, realm.displayTracks[0].readyState], [null, 1, 'ended']);
});

test('MSGR-15.12 realm: the shared source disappearing (the track ends) empties the sender and sends the unsolicited gone', async () => {
  const realm = await realmCall();
  await share(realm);
  realm.displayTracks[0].end();
  const gone = await realm.event('share');
  assert.deepEqual(gone, { v: callMediaProtocol, id: 0, kind: 'share', state: 'gone' });
  await turns(() => realm.senders[0].track === null, 'the sender is emptied');
  assert.equal(realm.displayTracks[0].stops, 0, 'the platform ended it: the page does not stop it again');
});

test('MSGR-15.12 realm: hide / minimize (protect) keeps the share on the sender while the camera stops; and a camera-on while sharing answers unavailable', async () => {
  const realm = await realmCall();
  await share(realm);
  const track = realm.displayTracks[0], sender = realm.senders[0];
  await realm.send('protect');
  assert.deepEqual([sender.track, track.stops, track.readyState], [track, 0, 'live'], 'protect does not empty the sender while sharing (the regression fix)');
  assert.equal((await realm.send('camera', { on: true, device: 'raw-cam-b' })).state, 'unavailable');
  assert.deepEqual([realm.requests.filter((r) => r.video).length, sender.track], [0, track], 'the camera was never opened');
  assert.equal((await realm.send('camera', { on: false, device: '' })).state, 'off');
  assert.equal(sender.track, track, 'a camera-off while sharing leaves the share on the sender');
});

test('MSGR-15.12 realm: a camera that was on stops only AFTER the share replaced it, with an unsolicited camera off; without a share protect still empties the sender', async () => {
  const realm = await realmCall();
  await realm.send('reveal');
  assert.equal((await realm.send('camera', { on: true, device: 'raw-cam-b' })).state, 'on');
  const camera = realm.created.find((t) => t.kind === 'video' && !t.displaySurface), sender = realm.senders[0];
  assert.equal(sender.track, camera);
  await share(realm);
  assert.deepEqual([camera.stops, camera.readyState, sender.track === realm.displayTracks[0]], [1, 'ended', true]);
  const order = realm.log.map((l) => l.join(':')), replaced = order.findIndex((l) => l === `replaceTrack:${realm.displayTracks[0].id}`), stopped = order.findIndex((l) => l === `stop:${camera.id}`);
  assert.ok(replaced >= 0 && stopped > replaced, 'the camera stopped after the replace');
  assert.deepEqual(await realm.event('camera'), { v: callMediaProtocol, id: 0, kind: 'camera', state: 'off' });
  const plain = await realmCall();
  await plain.send('camera', { on: true, device: 'raw-cam-b' });
  await plain.send('protect');
  await turns(() => plain.senders[0].track === null, 'protect empties the sender when nothing is shared');
});
