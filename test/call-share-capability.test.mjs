// MSGR-15.12-DESKTOP: the screen share's four channels and the widened call.status through the PRODUCTION dispatcher (security.ts over call-security.ts and call-boundary.ts),
// the REAL call state machine (fixtures/calls/state.mjs, whose fake leg takes share commands), the trusted routes and the call window's sender allowlist
// (voice-record-boundary.ts bindWorkspaceCapabilities), and the status poll's policy re-check. Nothing sleeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callBoundary } from '../dist/main/call-boundary.js';
import { createCallWindows } from '../dist/main/call-window.js';
import { callWindowChannels, maxShareLabel, maxShareSources, shareKinds, shareListStates, shareStates, trustedCallOnly, trustedCallRoutes } from '../dist/main/call-security.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { bindWorkspaceCapabilities, createVoiceRecordConsent } from '../dist/main/voice-record-boundary.js';
import { callFixture, peerAci, rowRef, sdp } from './fixtures/calls/state.mjs';

const main = 'file:///app/dist/renderer/index.html', callEntry = 'file:///app/dist/renderer/call-window.html', callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
const ref = 'a'.repeat(32);
const refused = (promise) => assert.rejects(promise, /capability refused/);
const peer = () => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: false, name: '', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 0 });
const via = (handlers, channel, payload = {}, trustedCall = false) => dispatchCapability(handlers, { senderUrl: main, entrypoint: main, channel, payload, trustedCall });
const status = { schemaVersion: 1, state: 'in-call', reason: '', incoming: false, muted: false, ringback: false, revision: 3, video: true, camera: 'off', remoteVideo: false, cameraRef: '', window: 'shown', withheld: false, withheldNote: '', share: 'off', shareLabel: '' };

/** A listing as the boundary reads it (the controller's shape), scripted. */
function listing(script = {}) {
  const l = { listed: 0, released: 0, rechecks: 0, recheck: () => { l.rechecks++; return script.recheck ?? null; }, release: () => { l.released++; },
    list: async () => { l.listed++; return script.list ?? { state: 'ready', count: 2, revision: 4 }; },
    source: (index) => (script.rows ?? [{ ref, kind: 'display', label: 'Entire screen' }, { ref: 'b'.repeat(32), kind: 'window', label: 'Quarterly plan' }])[index] ?? null };
  return l;
}
/** The real call, a VIDEO call connected, behind the boundary over a scripted listing. */
async function connected({ video = true, shares = listing() } = {}) {
  const f = callFixture();
  const windows = createCallWindows({ call: f.call, focusMain() {}, create: () => ({ window: {}, show() {}, isMinimized: () => false, isDestroyed: () => false, destroy() {}, mayReveal: () => true }) });
  assert.equal(await f.call.place(rowRef, { video }), true);
  f.call.received(peerAci, { callId, type: 'answer', video, sdp: sdp({ byte: 'CD' }) }, f.clock.now);
  await f.settle();
  f.legs[0].events.state('connected');
  assert.equal(f.call.view().state, 'in-call');
  return { f, shares, handlers: callBoundary(() => f.call, peer, windows, () => shares) };
}

test('MSGR-15.12 the registry: four channels appended after call.window, exact shapes, no secret-shaped field, no field containing "pin"; call.status gains share / shareLabel last', () => {
  const names = ['call.shareList', 'call.shareSource', 'call.share', 'call.shareStop'];
  assert.deepEqual(names.map((c) => [c, Object.keys(capabilities[c].request), Object.keys(capabilities[c].response)]), [
    ['call.shareList', [], ['schemaVersion', 'state', 'count', 'revision']],
    ['call.shareSource', ['index'], ['schemaVersion', 'found', 'ref', 'kind', 'label']],
    ['call.share', ['ref'], ['schemaVersion', 'done', 'share']],
    ['call.shareStop', [], ['schemaVersion', 'done', 'share']]]);
  const keys = Object.keys(capabilities), at = keys.indexOf('call.window');
  assert.deepEqual(keys.slice(at, at + 5), ['call.window', ...names], 'appended right after call.window');
  assert.deepEqual(Object.keys(capabilities['call.status'].response).slice(-2), ['share', 'shareLabel']);
  for (const c of [...names, 'call.status']) for (const field of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) assert.doesNotMatch(field, /aci|callId|sdp|ice|candidate|turn|credential|password|key|pin|source|handle|thumb/i, `${c}.${field}`);
  assert.deepEqual([...shareStates], ['off', 'on', 'denied', 'unavailable', 'gone', 'locked', 'withheld']);
  assert.deepEqual([...shareListStates], ['ready', 'denied', 'unavailable', 'locked', 'withheld']);
  assert.deepEqual([...shareKinds], ['display', 'window']);
  assert.deepEqual([maxShareSources, maxShareLabel], [32, 96]);
});

test('MSGR-15.12 requests are refused whole: an index outside 0..31 or not an integer, a ref that is not 32 lowercase hex, an extra field', () => {
  assert.equal(validateCapabilityRequest('call.shareSource', { index: 0 }).ok, true);
  assert.equal(validateCapabilityRequest('call.shareSource', { index: 31 }).ok, true);
  assert.equal(validateCapabilityRequest('call.share', { ref }).ok, true);
  for (const [channel, payload] of [['call.shareSource', { index: 32 }], ['call.shareSource', { index: -1 }], ['call.shareSource', { index: 1.5 }], ['call.shareSource', { index: '1' }], ['call.shareSource', {}],
    ['call.share', { ref: 'A'.repeat(32) }], ['call.share', { ref: 'a'.repeat(31) }], ['call.share', { ref, id: 'screen:1:0' }], ['call.share', {}], ['call.shareList', { source: 'screen:1:0' }], ['call.shareStop', { ref }]]) {
    assert.deepEqual(validateCapabilityRequest(channel, payload), { ok: false, reason: 'malformed-request' }, `${channel} ${JSON.stringify(payload)}`);
  }
});

test('MSGR-15.12 responses are re-derived: share is a closed word, `on` only in a video call in media with a non-empty bounded label, the label empty otherwise', async () => {
  const run = (fields) => via({ 'call.status': () => ({ ...status, ...fields }) }, 'call.status');
  for (const word of shareStates.filter((w) => w !== 'on')) assert.equal((await run({ share: word })).share, word, word);
  assert.deepEqual([(await run({ share: 'on', shareLabel: 'Quarterly plan' })).share, (await run({ share: 'on', shareLabel: 'x'.repeat(96) })).shareLabel.length], ['on', 96]);
  for (const bad of [{ share: 'sharing' }, { share: '' }, { share: null }, { share: 'on', shareLabel: '' }, { share: 'on', shareLabel: 'x'.repeat(97) }, { share: 'on', shareLabel: 'a\nb' }, { share: 'on', shareLabel: 'a\u0000b' },
    { share: 'on', shareLabel: 'a\u0085b' }, { share: 'off', shareLabel: 'Quarterly plan' }, { share: 'gone', shareLabel: 'x' }, { share: 'on', shareLabel: 'x', video: false, camera: 'off', remoteVideo: false },
    { share: 'on', shareLabel: 'x', state: 'calling' }, { share: 'on', shareLabel: 'x', state: 'ended', reason: 'hangup' }, { share: 'on', shareLabel: 1 }]) await refused(run(bad));
  const { share: _s, ...noShare } = status; await refused(via({ 'call.status': () => noShare }, 'call.status'));
  const { shareLabel: _l, ...noLabel } = status; await refused(via({ 'call.status': () => noLabel }, 'call.status'));
  for (const state of ['connecting', 'in-call', 'signaling-reconnecting']) assert.equal((await run({ share: 'on', shareLabel: 'x', state })).share, 'on', state);
});

test('MSGR-15.12 listing and row responses are re-derived: a count only with ready and at most 32, a found row carries a 32-hex ref, a closed kind and a non-empty bounded label, a missing row is wholly empty', async () => {
  const list = (fields) => via({ 'call.shareList': () => ({ schemaVersion: 1, state: 'ready', count: 2, revision: 4, ...fields }) }, 'call.shareList', {}, true);
  assert.equal((await list({})).count, 2);
  for (const state of ['denied', 'unavailable', 'locked', 'withheld']) assert.equal((await list({ state, count: 0 })).state, state);
  for (const bad of [{ state: 'denied', count: 1 }, { state: 'ready', count: 33 }, { state: 'ready', count: -1 }, { state: 'ready', count: 1.5 }, { state: 'listing' }, { revision: -1 }, { revision: 'x' }]) await refused(list(bad));
  const row = (fields) => via({ 'call.shareSource': () => ({ schemaVersion: 1, found: true, ref, kind: 'window', label: 'Quarterly plan', ...fields }) }, 'call.shareSource', { index: 0 });
  assert.equal((await row({})).label, 'Quarterly plan');
  for (const bad of [{ ref: 'screen:1:0' }, { ref: 'A'.repeat(32) }, { kind: 'tab' }, { kind: '' }, { label: '' }, { label: 'x'.repeat(97) }, { label: 'a\tb' }, { found: false }]) await refused(row(bad));
  assert.deepEqual(await via({ 'call.shareSource': () => ({ schemaVersion: 1, found: false, ref: '', kind: '', label: '' }) }, 'call.shareSource', { index: 0 }), { schemaVersion: 1, found: false, ref: '', kind: '', label: '' });
  await refused(via({ 'call.shareSource': () => ({ schemaVersion: 1, found: false, ref: ref, kind: '', label: '' }) }, 'call.shareSource', { index: 0 }));
  const share = (fields) => via({ 'call.share': () => ({ schemaVersion: 1, done: true, share: 'on', ...fields }) }, 'call.share', { ref }, true);
  assert.equal((await share({})).share, 'on');
  await refused(share({ share: 'started' }));
  await refused(share({ done: 1 }));
});

test('MSGR-15.12 the two capture-opening channels refuse a script: call.shareList and call.share need the trusted flag, and have routes only under their trusted names', async () => {
  assert.deepEqual([trustedCallOnly('call.shareList'), trustedCallOnly('call.share'), trustedCallOnly('call.shareSource'), trustedCallOnly('call.shareStop')], [true, true, false, false]);
  assert.deepEqual([trustedCallRoutes['call.shareList'], trustedCallRoutes['call.share']], ['call:trusted-share-list', 'call:trusted-share']);
  const { handlers, shares, f } = await connected();
  await refused(via(handlers, 'call.shareList', {}, false));
  await refused(via(handlers, 'call.share', { ref }, false));
  assert.deepEqual([shares.listed, f.legs[0].shareCalls], [0, []], 'nothing was listed or started without the trusted flag');
  assert.equal((await via(handlers, 'call.shareList', {}, true)).state, 'ready');
  assert.equal((await via(handlers, 'call.shareSource', { index: 1 }, false)).kind, 'window', 'a row read opens nothing');
  assert.equal((await via(handlers, 'call.shareStop', {}, false)).share, 'off', 'Stop / Cancel open nothing');
});

test('MSGR-15.12 the boundary answers a voice call, an idle one or no call with unavailable and opens nothing; a missing share service is no service, never a crash', async () => {
  const voice = await connected({ video: false });
  assert.deepEqual(await via(voice.handlers, 'call.shareList', {}, true), { schemaVersion: 1, state: 'unavailable', count: 0, revision: 0 });
  assert.equal(voice.shares.listed, 0, 'the OS was never asked');
  assert.deepEqual(await via(voice.handlers, 'call.share', { ref }, true), { schemaVersion: 1, done: false, share: 'off' });
  assert.deepEqual(voice.f.legs[0].shareCalls, [], 'a voice call has no video sender: the leg was never asked');
  const idle = callFixture();
  const none = callBoundary(() => idle.call, peer, undefined, () => null);
  assert.equal((await via(none, 'call.shareList', {}, true)).state, 'unavailable');
  assert.equal((await via(none, 'call.shareSource', { index: 0 })).found, false);
  const throwing = callBoundary(() => idle.call, peer, undefined, () => { throw new Error('unwired'); });
  assert.equal((await via(throwing, 'call.shareList', {}, true)).state, 'unavailable');
  assert.equal((await via(callBoundary(() => null, peer, undefined, () => listing()), 'call.shareList', {}, true)).state, 'unavailable');
});

test('MSGR-15.12 call.share starts the leg\'s share for the chosen ref; the status then says on with its label, the camera is refused while it runs, and Stop answers off once', async () => {
  const { f, handlers } = await connected();
  const leg = f.legs[0];
  const before = f.call.view().revision;
  assert.deepEqual(await via(handlers, 'call.share', { ref }, true), { schemaVersion: 1, done: true, share: 'on' });
  assert.deepEqual(leg.shareCalls, [ref]);
  assert.deepEqual([(await via(handlers, 'call.status')).share, (await via(handlers, 'call.status')).shareLabel], ['on', 'Quarterly plan']);
  assert.equal(f.call.view().revision, before + 1, 'one revision move');
  assert.equal(await f.call.camera(true), false);
  assert.equal(await f.call.switchCamera('c'.repeat(32)), false);
  assert.deepEqual((await via(handlers, 'call.shareList', {}, true)).state, 'unavailable', 'a running share lists nothing more');
  assert.deepEqual(await via(handlers, 'call.shareStop'), { schemaVersion: 1, done: true, share: 'off' });
  assert.deepEqual([leg.shareStops, (await via(handlers, 'call.status')).shareLabel], [['off'], '']);
  assert.equal(await f.call.share(ref), true, 'after a Stop a share can start again');
});

test('MSGR-15.12 every closed word the leg can answer reaches the status as its own word; a Stop or a lock that overtakes a start is not overwritten by the late answer', async () => {
  for (const word of ['denied', 'unavailable', 'locked', 'withheld']) {
    const { f, handlers } = await connected();
    f.state.share = async () => ({ state: word, label: '' });
    assert.deepEqual(await via(handlers, 'call.share', { ref }, true), { schemaVersion: 1, done: false, share: word });
    assert.equal(f.call.view().state, 'in-call', `${word}: the call goes on`);
  }
  const { f, handlers } = await connected();
  let release;
  f.state.share = () => new Promise((resolve) => { release = () => resolve({ state: 'on', label: 'Late' }); });
  const start = via(handlers, 'call.share', { ref }, true);
  await f.settle();
  assert.equal(f.call.shareStop(), true, 'Stop while the start is in flight');
  release();
  assert.equal((await start).done, false);
  assert.deepEqual([f.call.view().share, f.call.view().shareLabel], ['off', ''], 'the late `on` was dropped');
  // gone: the leg's own report; locked / withheld change nothing while no share runs.
  f.legs[0].events.share('gone', '');
  assert.equal(f.call.view().share, 'gone');
  const quiet = await connected();
  quiet.f.call.protectShare('locked');
  assert.equal(quiet.f.call.view().share, 'off', 'a lock with no share running says nothing');
  assert.equal(await quiet.f.call.share(ref), true);
  quiet.f.call.protectShare('locked');
  assert.deepEqual([quiet.f.call.view().share, quiet.f.legs[0].shareStops], ['locked', ['locked', 'locked']], 'both locks reached the leg (it always releases); only the one that stopped a share said so');
});

test('MSGR-15.12 the call ending clears the share word; a voice call and a call not in media refuse a share', async () => {
  const { f } = await connected();
  assert.equal(await f.call.share(ref), true);
  f.call.end();
  assert.deepEqual([f.call.view().state, f.call.view().share, f.call.view().shareLabel], ['ended', 'off', '']);
  const voice = await connected({ video: false });
  assert.equal(await voice.f.call.share(ref), false);
  assert.equal(voice.f.call.shareStop(), false);
  const calling = callFixture();
  assert.equal(await calling.call.place(rowRef, { video: true }), true);
  assert.equal(await calling.call.share(ref), false, 'not connecting / in-call yet');
});

test('MSGR-15.12 call.status re-asks the share policy on every poll: a withheld answer stops the share (withheld) before the status answers; a throwing check fails closed; no running share changes nothing', async () => {
  const withheld = await connected({ shares: listing({ recheck: 'withheld' }) });
  assert.equal(await withheld.f.call.share(ref), true);
  const poll = await via(withheld.handlers, 'call.status');
  assert.deepEqual([poll.share, withheld.f.legs[0].shareStops, withheld.shares.rechecks], ['withheld', ['withheld'], 1]);
  const doubt = await connected({ shares: { ...listing(), recheck: () => { throw new Error('unreadable'); } } });
  assert.equal(await doubt.f.call.share(ref), true);
  assert.equal((await via(doubt.handlers, 'call.status')).share, 'withheld');
  const quiet = await connected();
  assert.equal(await quiet.f.call.share(ref), true);
  assert.equal((await via(quiet.handlers, 'call.status')).share, 'on');
  assert.equal(quiet.shares.rechecks, 1, 'asked on this poll too');
  const none = callBoundary(() => null, peer, undefined, () => listing({ recheck: 'withheld' }));
  assert.equal((await via(none, 'call.status')).state, 'unlinked');
});

// A fake window as bindWorkspaceCapabilities sees it.
const fakeWin = (url, focused = true) => { const frame = { url }, win = { destroyed: false, focused, frame, webContents: { mainFrame: frame }, isDestroyed: () => win.destroyed, isFocused: () => win.focused }; return win; };
const eventOf = (win, frame = win.frame) => ({ sender: win.webContents, senderFrame: frame });
async function bound() {
  const t = await connected(), hits = [], routes = new Map(), mainWin = fakeWin(main), callWin = fakeWin(callEntry);
  const handlers = { ...t.handlers };
  for (const channel of Object.keys(capabilities)) if (!Object.hasOwn(handlers, channel) && !callWindowChannels.includes(channel)) handlers[channel] = () => { hits.push(channel); return {}; };
  let current = callWin;
  bindWorkspaceCapabilities(handlers, { ipc: { handle: (route, fn) => routes.set(route, fn), removeHandler: () => undefined }, dialog: { showMessageBox: async () => ({ response: 0 }) },
    entrypoint: main, window: () => mainWin, eligible: () => true, consent: createVoiceRecordConsent(), callWindow: { window: () => current, entrypoint: callEntry } });
  return { ...t, hits, routes, mainWin, callWin, setCurrent: (w) => { current = w; },
    send: (route, event, payload = {}) => { const h = routes.get(route); if (!h) throw new Error(`no route ${route}`); return h(event, payload); } };
}

test('MSGR-15.12 the call window is the sender of the share: its four channels reach the handlers, the capture-opening two only as trusted routes and only while it is the current, focused window\'s own main frame', async () => {
  const t = await bound();
  assert.equal(t.routes.has('call.shareList'), false, 'call.shareList exists only as its trusted route');
  assert.equal(t.routes.has('call.share'), false);
  for (const channel of ['call.shareSource', 'call.shareStop']) assert.equal(t.routes.has(channel), true, channel);
  assert.equal((await t.send('call:trusted-share-list', eventOf(t.callWin))).state, 'ready');
  assert.equal((await t.send('call.shareSource', eventOf(t.callWin), { index: 0 })).kind, 'display');
  assert.deepEqual(await t.send('call:trusted-share', eventOf(t.callWin), { ref }), { schemaVersion: 1, done: true, share: 'on' });
  assert.equal((await t.send('call.shareStop', eventOf(t.callWin))).share, 'off');
  t.callWin.focused = false;
  await refused(t.send('call:trusted-share-list', eventOf(t.callWin)));
  await refused(t.send('call:trusted-share', eventOf(t.callWin), { ref }));
  assert.equal((await t.send('call.shareStop', eventOf(t.callWin))).share, 'off', 'Stop does not need focus (it opens nothing)');
  t.callWin.focused = true;
  await refused(t.send('call:trusted-share-list', eventOf(t.callWin, { url: callEntry })), 'a frame that is not the main frame');
  await refused(t.send('call:trusted-share-list', eventOf(t.callWin, { url: 'file:///elsewhere.html' })));
  const other = fakeWin(callEntry);
  t.setCurrent(other);
  await refused(t.send('call:trusted-share-list', eventOf(t.callWin)), 'a stale call window');
  assert.equal((await t.send('call:trusted-share-list', eventOf(other))).state, 'ready', 'the current one is admitted');
  other.destroyed = true;
  await refused(t.send('call:trusted-share-list', eventOf(other)));
  t.setCurrent(null);
  await refused(t.send('call.shareStop', eventOf(t.callWin)));
  const impostor = fakeWin('file:///app/dist/renderer/other.html');
  t.setCurrent(impostor);
  await refused(t.send('call:trusted-share-list', eventOf(impostor)));
  assert.deepEqual(t.hits, [], 'no other handler ran');
});
