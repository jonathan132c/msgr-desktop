// MSGR-15.12-DESKTOP: a call's screen share through the WHOLE production chain (fixtures/calls/share-chain.mjs): the real call state machine, call-video.ts, the
// real share controller and its Electron adapter, the real media host (grants, the display request handler, the crash rule) bridged to the media realm running the
// PRODUCTION call-media.js, the real call window factory and the real call.* boundary; only Electron's own objects are fakes. Every named stop path is its own test and
// every one asserts the ACTUAL capture track (stops, readyState, the sender), the host's grant and handler, and the crash / close of the host, never only a callback.
// A call that is not a video call in media shares nothing. Every wait is a bounded turn loop on the signal itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shareChain, turns } from './fixtures/calls/share-chain.mjs';

const displayCheck = (c, permission = 'display-capture') => c.handlers.check(c.views.at(-1).webContents, permission, 'file://', { requestingUrl: c.views.at(-1).webContents.getURL(), isMainFrame: true, mediaType: 'video' });
/** The host's display handler asked directly (as Chromium would for a getDisplayMedia): the streams it answers, null for a denial. */
const ask = (c, request = {}) => new Promise((resolve) => c.handlers.display({ frame: c.views.at(-1).webContents.mainFrame, videoRequested: true, audioRequested: false, securityOrigin: 'file://', userGesture: false, ...request }, resolve));
const started = async (c, kind = 'display') => { const r = await c.startShare(kind); assert.equal(r.answer?.share, 'on', `the ${kind} share started: ${JSON.stringify(r.list)}`); return r; };

test('MSGR-15.12 AC1 explicit selection: the chosen window alone is captured, encrypted on the call\'s existing video sender, and Messenger\'s own windows are never offered', async () => {
  const c = await shareChain();
  await c.connect();
  assert.deepEqual([c.status().share, c.status().shareLabel, c.status().camera], ['off', '', 'on']);
  const pc = c.realm.RTCPeerConnection.last, before = { transceivers: pc.transceivers.length, local: pc.localCalls, config: pc.config };
  assert.deepEqual([before.config.iceTransportPolicy, before.config.bundlePolicy, before.config.rtcpMuxPolicy], ['relay', 'max-bundle', 'require']);
  const listed = await started(c, 'window');
  assert.deepEqual(listed.rows.map((r) => [r.kind, r.label]), [['display', 'Entire screen'], ['window', 'Quarterly plan']], 'Messenger and the call window are not listed');
  for (const row of listed.rows) assert.deepEqual(Object.keys(row).sort(), ['found', 'kind', 'label', 'ref', 'schemaVersion'], 'a ref, a kind and a label: no source id, no thumbnail');
  assert.equal(c.state.sourceRequests.length, 1);
  assert.deepEqual(c.state.sourceRequests[0], { types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false }, 'no preview pixels are ever fetched');
  const status = c.status();
  assert.deepEqual([status.share, status.shareLabel, status.camera], ['on', 'Quarterly plan', 'off'], 'the share is on; the camera that was on stopped');
  // Only the chosen source: the host's handler answered ONE source, video only, and the page's track is that source.
  assert.deepEqual(c.realm.displayRequests, [{ video: true, audio: false }]);
  assert.deepEqual(c.state.displayAnswers, [{ video: { id: 'window:42:0', name: 'Quarterly plan' } }]);
  const track = c.displayTrack();
  assert.deepEqual([track.deviceId, track.displaySurface, track.readyState, track.stops], ['window:42:0', 'window', 'live', 0]);
  assert.equal(c.videoSender().track, track, 'the display track replaced the track on the existing video sender');
  assert.equal(displayCheck(c), true, 'the host holds its `display` grant while it runs');
  assert.equal(await ask(c), null, 'a second request is never answered (the chosen source was handed over once)');
  // No renegotiation, no new peer connection: the SDP never moved.
  assert.equal(c.realm.RTCPeerConnection.last, pc);
  assert.deepEqual([pc.transceivers.length, pc.localCalls], [before.transceivers, before.local]);
  const cameraTrack = c.realm.created.find((t) => t.kind === 'video' && !t.displaySurface);
  assert.deepEqual([cameraTrack.stops, cameraTrack.readyState], [1, 'ended'], 'the camera stopped only after the share replaced it');
  assert.equal(await c.call.camera(true), false, 'the camera cannot start while the share runs');
  assert.deepEqual(c.hangups(), []);
});

test('MSGR-15.12 AC1 Cancel starts no capture: one call.shareStop, no getDisplayMedia, no grant, the listing released', async () => {
  const c = await shareChain();
  await c.connect();
  const list = await c.boundary['call.shareList']({});
  assert.equal(list.state, 'ready');
  const row = await c.boundary['call.shareSource']({ index: 1 });
  assert.equal(row.found, true);
  assert.deepEqual(await c.boundary['call.shareStop']({}), { schemaVersion: 1, done: true, share: 'off' });
  assert.deepEqual([c.realm.displayRequests.length, c.state.displayAsks, c.state.displayAnswers], [0, 0, []]);
  assert.equal(displayCheck(c), false, 'no `display` grant was ever given');
  assert.equal(await ask(c), null, 'the handler answers null: nothing was chosen');
  assert.deepEqual(await c.boundary['call.share']({ ref: row.ref }), { schemaVersion: 1, done: false, share: 'unavailable' }, 'the released listing\'s ref starts nothing');
  assert.equal((await c.boundary['call.shareSource']({ index: 1 })).found, false);
  assert.equal(c.status().share, 'unavailable', 'the stale ref is `unavailable`, which is not Cancel\'s `off`');
  assert.equal(c.realm.displayTracks.length, 0);
});

test('MSGR-15.12 AC1 the listing expires on its own: a ref used after the timer fired is unavailable, and a forged one starts nothing', async () => {
  const c = await shareChain();
  await c.connect();
  const list = await c.boundary['call.shareList']({});
  const row = await c.boundary['call.shareSource']({ index: 1 });
  assert.equal(list.state, 'ready');
  c.expireListing();
  assert.equal((await c.boundary['call.share']({ ref: row.ref })).done, false);
  assert.equal(c.status().share, 'unavailable', 'a distinct word from Cancel (off)');
  const again = await c.boundary['call.shareList']({});
  assert.equal(again.state, 'ready');
  assert.equal((await c.boundary['call.share']({ ref: 'f'.repeat(32) })).done, false, 'a forged ref');
  assert.equal(c.state.displayAsks, 0, 'no capture was asked for');
});

test('MSGR-15.12 AC1 denial starts no capture, each as its own word: consent denied / restricted lists nothing, not-determined that is not granted after the prompt is denied, an empty listing is unavailable', async () => {
  for (const consent of ['denied', 'restricted']) {
    const c = await shareChain({ consent });
    await c.connect();
    assert.deepEqual(await c.boundary['call.shareList']({}), { schemaVersion: 1, state: 'denied', count: 0, revision: 1 });
    assert.equal(c.state.sourceRequests.length, 0, `${consent}: the OS was never asked for sources`);
  }
  const prompt = await shareChain({ consent: 'not-determined' });
  await prompt.connect();
  assert.equal((await prompt.boundary['call.shareList']({})).state, 'denied');
  assert.equal(prompt.state.sourceRequests.length, 1, 'the first listing raised the OS prompt in context');
  const empty = await shareChain({ listing: [{ id: 'window:1:0', name: 'Messenger' }] });
  await empty.connect();
  assert.equal((await empty.boundary['call.shareList']({})).state, 'unavailable');
  // The page's own getDisplayMedia refused by main (a foreign frame): `denied`, no track, no grant.
  const refused = await shareChain();
  await refused.connect();
  refused.state.frame = { url: 'file:///elsewhere' };
  const r = await refused.startShare('display');
  assert.equal(r.answer.share, 'denied');
  assert.deepEqual([refused.realm.displayTracks.length, displayCheck(refused)], [0, false]);
  assert.equal(refused.state.displayAnswers[0], null, 'the handler denied a request from another frame');
});

test('MSGR-15.12 AC1 Stop sharing is visible and complete: the track stops (stops 1, ended), the sender is emptied, the grant is revoked and the status says off', async () => {
  const c = await shareChain();
  await c.connect();
  await started(c, 'display');
  const track = c.displayTrack();
  assert.equal(c.status().shareLabel, 'Entire screen');
  assert.deepEqual(await c.boundary['call.shareStop']({}), { schemaVersion: 1, done: true, share: 'off' });
  await turns(() => c.videoSender().track === null, 'the sender is emptied');
  assert.deepEqual([track.stops, track.readyState, c.videoSender().track], [1, 'ended', null]);
  assert.deepEqual([c.status().share, c.status().shareLabel, displayCheck(c), await ask(c)], ['off', '', false, null]);
  assert.equal(c.shares.capturingDisplay(), false);
  await c.boundary['call.shareStop']({});
  assert.equal(track.stops, 1, 'a second stop changes nothing');
  assert.deepEqual(c.hangups(), [], 'the call goes on');
});

/** The one assertion set every stop path shares: the capture track is ACTUALLY stopped and the host holds nothing capturable. */
async function assertReleased(c, track, word) {
  await turns(() => c.videoSender().track === null, 'the sender is emptied');
  assert.deepEqual([track.stops, track.readyState, c.videoSender().track], [1, 'ended', null], 'the real capture track stopped and the sender is empty');
  assert.equal(displayCheck(c), false, 'the host\'s display grant is gone');
  assert.equal(await ask(c), null, 'the display request handler answers null');
  assert.equal(c.shares.capturingDisplay(), false, 'the controller holds no share');
  assert.equal((await c.boundary['call.shareSource']({ index: 0 })).found, false, 'the listing is released');
  if (word) assert.deepEqual([c.status().share, c.status().shareLabel], [word, '']);
}

test('MSGR-15.12 AC2 screen lock stops the capture track and releases the controller: status locked, nothing restarts on unlock', async () => {
  const c = await shareChain();
  await c.connect();
  await started(c, 'display');
  const track = c.displayTrack();
  c.lockScreen();
  await assertReleased(c, track, 'locked');
  assert.equal((await c.boundary['call.shareList']({})).state, 'locked', 'a locked screen lists nothing');
  c.unlockScreen();
  assert.deepEqual([c.status().share, track.stops, c.realm.displayTracks.length], ['locked', 1, 1], 'unlocking never restarts a share');
  assert.equal(c.call.view().state, 'in-call');
});

test('MSGR-15.12 AC2 app lock stops the capture track and releases the controller: status locked', async () => {
  const c = await shareChain();
  await c.connect();
  await started(c, 'window');
  const track = c.displayTrack();
  c.lockApp();
  await assertReleased(c, track, 'locked');
  assert.equal((await c.boundary['call.shareList']({})).state, 'locked');
  c.unlockApp();
  assert.equal(c.status().share, 'locked');
});

test('MSGR-15.12 AC2 hide and minimize are not a lock: the share keeps its track on the sender while only the camera protection runs', async () => {
  const c = await shareChain();
  await c.connect();
  await started(c, 'window');
  const track = c.displayTrack(), win = c.made[0];
  win.minimize();
  assert.equal(c.status().camera, 'protected', 'the existing camera protection ran');
  win.hide();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([c.status().share, track.stops, track.readyState, c.videoSender().track], ['on', 0, 'live', track]);
  assert.equal(displayCheck(c), true);
});

test('MSGR-15.12 AC2 unlink stops the capture track (stops 1, ended) and releases the share before the host is destroyed: the renderer that held a capture is crashed and closed, the grants are gone, no hangup is sent', async () => {
  const c = await shareChain();
  await c.connect();
  await started(c, 'display');
  const contents = c.views.at(-1).webContents, track = c.displayTrack();
  c.call.unlinked();
  assert.deepEqual([c.call.view().state, c.call.view().reason, c.status().share], ['ended', 'unlinked', 'off']);
  assert.deepEqual([track.stops, track.readyState], [1, 'ended'], 'the page stopped the real capture track before its host was torn down');
  assert.deepEqual([contents.crashes, contents.closed, contents.destroyed], [1, 1, true], 'a host that was granted capture is crashed, then closed');
  assert.deepEqual([c.shares.capturingDisplay(), await ask(c)], [false, null]);
  assert.equal(c.handlers.check(contents, 'display-capture', 'file://', { requestingUrl: contents.getURL(), isMainFrame: true, mediaType: 'video' }), false, 'a stopped host holds no grant');
  assert.deepEqual(c.hangups(), [], 'an unlink sends nothing');
});

test('MSGR-15.12 AC2 End call stops the capture track (stops 1, ended), releases the share, crashes and closes the host and sends exactly one sealed hangup', async () => {
  const c = await shareChain();
  await c.connect();
  await started(c, 'display');
  const contents = c.views.at(-1).webContents, track = c.displayTrack();
  assert.equal(c.call.end(), true);
  assert.deepEqual([c.call.view().state, c.call.view().reason, c.status().share], ['ended', 'hangup', 'off']);
  assert.deepEqual([track.stops, track.readyState], [1, 'ended'], 'the page stopped the real capture track before its host was torn down');
  assert.deepEqual([contents.crashes, contents.closed], [1, 1]);
  assert.deepEqual([c.shares.capturingDisplay(), await ask(c)], [false, null]);
  assert.equal(c.hangups().length, 1, 'exactly one sealed hangup');
});

test('MSGR-15.12 AC2 the peer\'s hangup releases the share the same way, with no hangup of ours', async () => {
  const peer = await shareChain();
  await peer.connect();
  await started(peer, 'display');
  const track = peer.displayTrack();
  peer.call.received('11111111-1111-4111-8111-111111111111', { callId: '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e', type: 'hangup', video: true }, peer.f.clock.now);
  assert.deepEqual([peer.call.view().reason, peer.views.at(-1).webContents.crashes, peer.views.at(-1).webContents.closed, peer.shares.capturingDisplay(), peer.hangups().length], ['peer-hangup', 1, 1, false, 0]);
  assert.equal(await ask(peer), null);
  assert.deepEqual([track.stops, track.readyState], [1, 'ended'], 'the page stopped the real capture track before its renderer was crashed');
});

test('MSGR-15.12 AC2 the shared source disappearing (the track ends) empties the sender, revokes the grant and says gone, distinct from off and locked', async () => {
  const c = await shareChain();
  await c.connect();
  await started(c, 'window');
  const track = c.displayTrack();
  track.end();
  await turns(() => c.status().share === 'gone', 'the host reports the source gone');
  await turns(() => c.videoSender().track === null, 'the sender is emptied');
  assert.equal(c.videoSender().track, null);
  assert.equal(displayCheck(c), false);
  assert.deepEqual([await ask(c), c.shares.capturingDisplay(), (await c.boundary['call.shareSource']({ index: 0 })).found], [null, false, false]);
  assert.deepEqual([c.status().share, c.status().shareLabel], ['gone', '']);
  assert.equal(c.call.view().state, 'in-call', 'the call goes on');
});
