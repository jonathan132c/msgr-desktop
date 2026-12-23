// MSGR-15.11-DESKTOP: the call window's security surface, through the production dispatcher (dist/main/security.js dispatchCapability), the
// production boundary (call-boundary.js callBoundary over the REAL call state machine and the REAL window controller, fake windows) and the
// production IPC binder (voice-record-boundary.js bindWorkspaceCapabilities over a fake ipc and fake windows): call.status carries a REQUIRED closed
// `window` word the dispatcher re-derives, call.window is Return to call / Back to chat, and the call window is a SECOND sender admitted only for
// callWindowChannels, current and (for the trusted camera routes) focused. AC tests fail on the base (no `window`, no call.window, no second sender).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callBoundary } from '../dist/main/call-boundary.js';
import { callWindowChannels, mayCallWindowSender, trustedCallRoutes } from '../dist/main/call-security.js';
import { createCallWindows } from '../dist/main/call-window.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { bindWorkspaceCapabilities, createVoiceRecordConsent } from '../dist/main/voice-record-boundary.js';
import { callFixture, rowRef, turnCredential } from './fixtures/calls/state.mjs';

const main = 'file:///app/dist/renderer/index.html', callEntry = 'file:///app/dist/renderer/call-window.html';
const emptyPeer = () => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: false, name: '', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 0 });
const status = { schemaVersion: 1, state: 'in-call', reason: '', incoming: false, muted: false, ringback: false, revision: 3, video: false, camera: 'off', remoteVideo: false, cameraRef: '', window: 'shown', withheld: false, withheldNote: '', share: 'off', shareLabel: '' };
const via = (handlers, channel, payload = {}, trustedCall = false) => dispatchCapability(handlers, { senderUrl: main, entrypoint: main, channel, payload, trustedCall });
const refused = (promise) => assert.rejects(promise, /capability refused/);

function fakeWindows() {
  const made = [];
  const create = (onClosed) => {
    const w = { minimized: false, destroyed: false };
    made.push(w);
    return { window: w, show() { w.minimized = false; }, isMinimized: () => w.minimized, isDestroyed: () => w.destroyed,
      destroy() { if (!w.destroyed) { w.destroyed = true; onClosed(); } }, mayReveal: () => true, withheld: () => false };
  };
  return { made, create };
}

test('MSGR-15.11 AC1 call.status carries a REQUIRED closed `window` word, re-derived by the dispatcher (a foreign word, a missing one, a window on an idle call: refused)', async () => {
  assert.deepEqual(Object.keys(capabilities['call.status'].response).slice(-5), ['window', 'withheld', 'withheldNote', 'share', 'shareLabel'], 'MSGR-16.3-DESKTOP appended `withheld` / `withheldNote` after `window`, MSGR-15.12-DESKTOP share / shareLabel after them');
  for (const word of ['none', 'shown', 'minimized']) assert.deepEqual(await via({ 'call.status': () => ({ ...status, window: word }) }, 'call.status'), { ...status, window: word });
  for (const bad of ['floating', '', 'SHOWN', null, 1, true]) await refused(via({ 'call.status': () => ({ ...status, window: bad }) }, 'call.status'));
  const { window: _omitted, ...without } = status;
  await refused(via({ 'call.status': () => without }, 'call.status'));
  for (const state of ['idle', 'unlinked']) await refused(via({ 'call.status': () => ({ ...status, state, window: 'shown' }) }, 'call.status'));
  assert.equal((await via({ 'call.status': () => ({ ...status, state: 'idle', window: 'none' }) }, 'call.status')).window, 'none');
  assert.equal((await via({ 'call.status': () => ({ ...status, state: 'ended', reason: 'timeout', window: 'minimized' }) }, 'call.status')).window, 'minimized', 'an ended call keeps its window');
});

test('MSGR-15.11 AC1 call.window {action} is registered after call.videoArea, takes show | chat only, and answers a closed window word', async () => {
  const names = Object.keys(capabilities);
  assert.equal(names.indexOf('call.window'), names.indexOf('call.videoArea') + 1);
  assert.equal(validateCapabilityRequest('call.window', { action: 'show' }).ok, true);
  assert.equal(validateCapabilityRequest('call.window', { action: 'chat' }).ok, true);
  for (const payload of [{ action: 'minimize' }, { action: '' }, {}, { action: 'show', extra: 1 }, { action: 1 }]) assert.equal(validateCapabilityRequest('call.window', payload).ok, false, JSON.stringify(payload));
  assert.deepEqual(await via({ 'call.window': () => ({ schemaVersion: 1, done: true, window: 'shown' }) }, 'call.window', { action: 'show' }), { schemaVersion: 1, done: true, window: 'shown' });
  await refused(via({ 'call.window': () => ({ schemaVersion: 1, done: true, window: 'open' }) }, 'call.window', { action: 'show' }));
  await refused(via({ 'call.window': () => ({ schemaVersion: 1, done: 1, window: 'shown' }) }, 'call.window', { action: 'show' }));
});

test('MSGR-15.11 AC1 the boundary: the window word is the controller\'s, place / accept open the window only after true, call.window shows the SAME window or refuses', async () => {
  const f = callFixture(), rt = fakeWindows();
  const windows = createCallWindows({ call: f.call, create: rt.create, focusMain: () => undefined });
  const handlers = callBoundary(() => f.call, emptyPeer, windows);
  assert.equal((await via(handlers, 'call.status')).window, 'none');
  assert.deepEqual(await via(handlers, 'call.window', { action: 'show' }), { schemaVersion: 1, done: false, window: 'none' }, 'Return to call with no window is refused');
  assert.deepEqual(await via(handlers, 'call.window', { action: 'chat' }), { schemaVersion: 1, done: false, window: 'none' }, 'Back to chat has nothing to leave');
  f.state.turn = null;
  assert.equal((await via(handlers, 'call.place', { ref: rowRef, video: false }, true)).placed, false);
  assert.equal(rt.made.length, 0, 'placed: false opened no window');
  f.state.turn = turnCredential;
  assert.equal((await via(handlers, 'call.place', { ref: rowRef, video: false }, true)).placed, true);
  assert.equal(rt.made.length, 1);
  assert.equal((await via(handlers, 'call.status')).window, 'shown');
  rt.made[0].minimized = true;
  assert.equal((await via(handlers, 'call.status')).window, 'minimized');
  assert.deepEqual(await via(handlers, 'call.window', { action: 'show' }), { schemaVersion: 1, done: true, window: 'shown' });
  assert.equal(rt.made.length, 1, 'the SAME window');
  assert.deepEqual(await via(handlers, 'call.window', { action: 'chat' }), { schemaVersion: 1, done: true, window: 'shown' });
  assert.equal((await via(handlers, 'call.status')).state, 'calling', 'neither action ends or changes the call');
  const without = callBoundary(() => f.call, emptyPeer);
  assert.equal((await via(without, 'call.status')).window, 'none', 'a boundary composed with no controller says none');
  assert.deepEqual(await via(without, 'call.window', { action: 'show' }), { schemaVersion: 1, done: false, window: 'none' });
});

// A fake window as bindWorkspaceCapabilities sees it: its web contents, its one main frame and the focus.
function fakeWin(url, focused = true) {
  const frame = { url }, win = { destroyed: false, focused, frame, webContents: { mainFrame: frame }, isDestroyed: () => win.destroyed, isFocused: () => win.focused };
  return win;
}
const eventOf = (win, frame = win.frame) => ({ sender: win.webContents, senderFrame: frame });

function bound(overrides = {}) {
  const f = callFixture(), rt = fakeWindows(), hits = [];
  const windows = createCallWindows({ call: f.call, create: rt.create, focusMain: () => undefined });
  const mainWin = fakeWin(main), callWin = fakeWin(callEntry);
  const handlers = { ...callBoundary(() => f.call, emptyPeer, windows),
    'chats.status': () => { hits.push('chats.status'); return {}; },
    'calls.allow': ({ kind }) => { hits.push(`allow:${kind}`); return { schemaVersion: 1, state: 'ready' }; },
    'calls.device': () => ({ schemaVersion: 1, found: false, ref: '', label: '', selected: false }) };
  // Every channel the call window may NOT reach records a hit if its handler is ever reached (the sender check is what keeps `hits` empty).
  for (const channel of Object.keys(capabilities)) if (!Object.hasOwn(handlers, channel) && !callWindowChannels.includes(channel)) handlers[channel] = () => { hits.push(channel); return {}; };
  const routes = new Map();
  let current = callWin;
  bindWorkspaceCapabilities(handlers, { ipc: { handle: (route, fn) => routes.set(route, fn), removeHandler: () => undefined },
    dialog: { showMessageBox: async () => ({ response: 0 }) }, entrypoint: main, window: () => mainWin, eligible: () => true, consent: createVoiceRecordConsent(),
    callWindow: { window: () => current, entrypoint: callEntry }, ...overrides });
  return { f, rt, hits, routes, mainWin, callWin, setCurrent: (w) => { current = w; },
    send: (route, event, payload = {}) => { const h = routes.get(route); if (!h) throw new Error(`no route ${route}`); return h(event, payload); } };
}

test('MSGR-15.11 AC1 the call window is a SECOND sender for callWindowChannels only: its status / peer / mute / end / videoArea / window go through, nothing else does', async () => {
  const t = bound();
  assert.equal((await t.send('call.status', eventOf(t.callWin))).window, 'none');
  assert.equal((await t.send('call.peer', eventOf(t.callWin))).state, 'none');
  assert.deepEqual(await t.send('call.mute', eventOf(t.callWin), { on: true }), { schemaVersion: 1, done: false, muted: false });
  assert.equal((await t.send('call.end', eventOf(t.callWin))).done, false);
  assert.deepEqual(await t.send('call.videoArea', eventOf(t.callWin), { x: 0, y: 0, width: 10, height: 10 }), { schemaVersion: 1, done: false });
  assert.equal((await t.send('call.window', eventOf(t.callWin), { action: 'chat' })).done, false);
  assert.equal((await t.send('calls.device', eventOf(t.callWin), { kind: 'camera', index: 0 })).found, false);
  // Every other registry channel is refused from it, with the handler never reached.
  const allowed = new Set(callWindowChannels);
  const routeOf = (channel) => trustedCallRoutes[channel] ?? (channel === 'voice.recordStart' ? 'voice-record:trusted-start' : channel === 'viewOnce.open' ? 'view-once:trusted-open' : channel);
  const others = Object.keys(capabilities).filter((c) => !allowed.has(c));
  assert.ok(others.length > 100, 'the whole rest of the registry');
  for (const channel of others) {
    assert.ok(t.routes.has(routeOf(channel)), `${channel} is routed`);
    await refused(t.send(routeOf(channel), eventOf(t.callWin), {}));
  }
  assert.deepEqual(t.hits, [], 'no handler outside the allowlist ran');
  // The workspace window keeps every channel it had: its sender check is unchanged and the very same handler IS reached.
  assert.equal((await t.send('call.status', eventOf(t.mainWin))).window, 'none');
  await refused(t.send('chats.status', eventOf(t.mainWin), {}));   // the stub's {} is no valid chats.status answer, but the handler ran
  assert.deepEqual(t.hits, ['chats.status']);
});

test('MSGR-15.11 AC1 call.place and call.accept (the microphone) are never reachable from the call window, nor the recorder, nor calls.choose', async () => {
  const t = bound();
  for (const route of ['call:trusted-place', 'call:trusted-accept']) await refused(t.send(route, eventOf(t.callWin), route.endsWith('place') ? { ref: rowRef, video: false } : {}));
  await refused(t.send('voice-record:trusted-start', eventOf(t.callWin), { chatRef: rowRef }));
  if (t.routes.has('calls.choose')) await refused(t.send('calls.choose', eventOf(t.callWin), { kind: 'camera', ref: rowRef }));
  assert.equal(t.f.sent.length, 0, 'nothing was placed or sent');
  assert.equal(t.rt.made.length, 0);
  assert.equal(t.routes.has('call.camera'), false, 'the camera channels exist only as their trusted routes');
  assert.equal(t.routes.has('call.switchCamera'), false);
});

test('MSGR-15.11 AC2 the trusted camera routes act from the call window only while it is the current, FOCUSED window\'s own main frame (stale, unfocused, destroyed, foreign frame: refused)', async () => {
  const t = bound();
  assert.deepEqual(await t.send('call:trusted-camera', eventOf(t.callWin), { on: true }), { schemaVersion: 1, done: false, camera: 'off' });
  assert.equal((await t.send('call:trusted-switch-camera', eventOf(t.callWin), { ref: rowRef })).done, false);
  t.callWin.focused = false;
  await refused(t.send('call:trusted-camera', eventOf(t.callWin), { on: true }));
  await refused(t.send('call:trusted-switch-camera', eventOf(t.callWin), { ref: rowRef }));
  t.callWin.focused = true;
  await refused(t.send('call:trusted-camera', eventOf(t.callWin, { url: callEntry }), { on: true }), 'a frame that is not the main frame');
  await refused(t.send('call:trusted-camera', eventOf(t.callWin, { url: 'file:///elsewhere.html' }), { on: true }));
  const other = fakeWin(callEntry);
  t.setCurrent(other);
  await refused(t.send('call:trusted-camera', eventOf(t.callWin), { on: true }), 'a stale call window');
  assert.equal((await t.send('call:trusted-camera', eventOf(other), { on: true })).done, false, 'the current one is admitted');
  other.destroyed = true;
  await refused(t.send('call:trusted-camera', eventOf(other), { on: true }));
  await refused(t.send('call.status', eventOf(other)));
  t.setCurrent(null);
  await refused(t.send('call.status', eventOf(t.callWin)));
  // A window at the wrong URL is no call window, whatever it calls.
  const impostor = fakeWin('file:///app/dist/renderer/other.html');
  t.setCurrent(impostor);
  await refused(t.send('call.status', eventOf(impostor)));
  await refused(t.send('call:trusted-camera', eventOf(impostor), { on: true }));
});

test('MSGR-15.11 AC2 calls.allow from the call window asks for the camera only, and only while it is current and focused; the workspace window\'s rule is unchanged', async () => {
  const t = bound();
  assert.deepEqual(await t.send('calls:trusted-allow', eventOf(t.callWin), { kind: 'camera' }), { schemaVersion: 1, state: 'ready' });
  await refused(t.send('calls:trusted-allow', eventOf(t.callWin), { kind: 'microphone' }));
  await refused(t.send('calls:trusted-allow', eventOf(t.callWin), { kind: 'speaker' }));
  t.callWin.focused = false;
  await refused(t.send('calls:trusted-allow', eventOf(t.callWin), { kind: 'camera' }));
  assert.deepEqual(t.hits, ['allow:camera'], 'only the one admitted ask reached the handler');
  assert.deepEqual(await t.send('calls:trusted-allow', eventOf(t.mainWin), { kind: 'microphone' }), { schemaVersion: 1, state: 'ready' });
  t.mainWin.focused = false;
  await refused(t.send('calls:trusted-allow', eventOf(t.mainWin), { kind: 'microphone' }));
});

test('MSGR-15.11 AC1 the allowlist: closed, in registry order, no place / accept / choose, and the call window preload lists exactly its ordinary channels', async () => {
  assert.deepEqual([...callWindowChannels], ['call.status', 'call.peer', 'call.end', 'call.mute', 'call.videoArea', 'call.window', 'call.camera', 'call.switchCamera', 'calls.devices', 'calls.device', 'calls.allow',
    'lock.status', 'lock.unlock', 'lock.now', 'call.shareList', 'call.shareSource', 'call.share', 'call.shareStop']); // MSGR-16.2-DESKTOP: the app lock's three open channels (never lock.set); MSGR-15.12-DESKTOP: the share's four
  for (const channel of callWindowChannels) assert.ok(Object.hasOwn(capabilities, channel), channel);
  for (const refusedChannel of ['call.place', 'call.accept', 'calls.choose', 'voice.recordStart', 'chats.status', 'messages.send']) assert.equal(mayCallWindowSender(refusedChannel), false, refusedChannel);
  assert.equal(mayCallWindowSender(undefined), false);
  const trusted = Object.keys(trustedCallRoutes).filter((c) => callWindowChannels.includes(c));
  assert.deepEqual(trusted, ['call.camera', 'call.switchCamera', 'call.shareList', 'call.share']);
  const preload = await readFile(new URL('../src/preload/call-window.cjs', import.meta.url), 'utf8');
  const listed = JSON.parse(`[${/const channels = Object\.freeze\(\[([^\]]*)\]\)/.exec(preload)?.[1].replaceAll("'", '"')}]`);
  assert.deepEqual(listed, callWindowChannels.filter((c) => !trusted.includes(c) && c !== 'calls.allow'), 'the generic invoke carries the ordinary channels only');
  assert.match(preload, /calls:trusted-allow/);
  assert.match(preload, /call:trusted-camera/);
  assert.match(preload, /call:trusted-switch-camera/);
  // MSGR-15.12-DESKTOP: the two share routes leave only through the preload's own listeners; capture code never lives in the page or the preload.
  assert.match(preload, /call:trusted-share-list/);
  assert.match(preload, /call:trusted-share'/);
  assert.doesNotMatch(preload, /call-hand|desktopCapturer|getDisplayMedia|setDisplayMediaRequestHandler/, 'no listener, channel or capture code for Raise hand, and no capture API');
});
