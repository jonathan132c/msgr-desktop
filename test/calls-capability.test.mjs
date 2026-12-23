// MSGR-15.9-DESKTOP: the six call channels through the production dispatcher (security.ts validateCapabilityRequest /
// dispatchCapability over call-boundary.ts and call-security.ts): request shapes refused whole on doubt, response shapes
// re-derived (closed state words, a reason exactly when ended, call.peer bounded as profiles.view), and nothing secret either
// way: no aci, call id, SDP, ICE candidate, TURN credential or key, no field containing "pin" (the registry's rule).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { callBoundary } from '../dist/main/call-boundary.js';
import { bindWorkspaceCapabilities, createVoiceRecordConsent } from '../dist/main/voice-record-boundary.js';
import { callEndReasons, callStates } from '../dist/main/call.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { assertPreloadRun, assertRegistryRun } from './capability-pin.mjs';

const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);
const channels = ['call.status', 'call.place', 'call.accept', 'call.end', 'call.mute', 'call.peer'];
const idleView = { video: false, camera: 'off', remoteVideo: false, cameraRef: '', window: 'none', withheld: false, withheldNote: '', share: 'off', shareLabel: '' }; // MSGR-16.3-DESKTOP: `withheld` / `withheldNote` are REQUIRED too // MSGR-15.12-DESKTOP: so are `share` / `shareLabel` // MSGR-15.11-DESKTOP: `window` is REQUIRED
const fakeCall = (view) => ({ view: () => ({ ringback: false, ...idleView, ...view }), place: async () => true, accept: async () => true, end: () => true, mute: async () => true });
// call.place / call.accept open the microphone: only the preload's trusted route sets trustedCall (bindWorkspaceCapabilities).
const dispatch = (handlers, channel, payload, trustedCall = true) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall });

test('MSGR-15.9 the registry\'s call channels: exact shapes, no secret-shaped field, no field containing "pin"', () => {
  assert.deepEqual(channels.map((c) => [c, Object.keys(capabilities[c].request), Object.keys(capabilities[c].response)]), [
    ['call.status', [], ['schemaVersion', 'state', 'reason', 'incoming', 'muted', 'ringback', 'revision', 'video', 'camera', 'remoteVideo', 'cameraRef', 'window', 'withheld', 'withheldNote', 'share', 'shareLabel']],
    ['call.place', ['ref', 'video'], ['schemaVersion', 'placed', 'state']],
    ['call.accept', [], ['schemaVersion', 'accepted', 'state']],
    ['call.end', [], ['schemaVersion', 'done', 'state']],
    ['call.mute', ['on'], ['schemaVersion', 'done', 'muted']],
    ['call.peer', [], ['schemaVersion', 'state', 'width', 'height', 'rgba', 'found', 'name', 'about', 'members', 'sharedName', 'username', 'allowsShots', 'revision']]]);
  assertRegistryRun(capabilities, channels, 'MSGR-17.15: the six call.* channels, contiguous and in order, wherever the registry puts them');
  for (const c of channels) for (const field of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) {
    assert.doesNotMatch(field, /aci|callId|sdp|ice|candidate|turn|credential|password|key|pin/i, `${c}.${field}`);
  }
  assert.deepEqual(capabilities['call.peer'].response, capabilities['profiles.view'].response, 'call.peer is the profiles.view shape');
});

test('MSGR-15.9 requests refused whole: a malformed ref, an extra field, a mistyped flag', () => {
  assert.equal(validateCapabilityRequest('call.place', { ref, video: false }).ok, true);
  for (const [channel, payload] of [['call.place', { ref: 'A'.repeat(32), video: false }], ['call.place', { ref, video: false, aci: 'x' }], ['call.place', {}], ['call.place', { ref }], ['call.place', { ref, video: 'yes' }], ['call.mute', { on: 'yes' }],
    ['call.accept', { sdp: 'v=0' }], ['call.status', { callId: 'x' }]]) {
    assert.deepEqual(validateCapabilityRequest(channel, payload), { ok: false, reason: 'malformed-request' }, `${channel} ${JSON.stringify(payload)}`);
  }
});

test('MSGR-15.9 responses re-derived: every state word with its reason passes; an off-list state, a reason without ended or a stray field refuses whole', async () => {
  for (const state of callStates) {
    const reasons = state === 'ended' ? callEndReasons : [''];
    for (const reason of reasons) {
      const handlers = callBoundary(() => fakeCall({ state, reason, peerRef: '', incoming: false, muted: false, ringback: false, revision: 3 }), () => { throw new Error('unused'); });
      assert.deepEqual(await dispatch(handlers, 'call.status', {}), { schemaVersion: 1, state, reason, incoming: false, muted: false, ringback: false, revision: 3, ...idleView });
    }
  }
  for (const view of [{ state: 'ringing', reason: 'hangup' }, { state: 'ended', reason: '' }, { state: 'on-hold', reason: '' }, { state: 'ended', reason: 'declined' }]) {
    const handlers = callBoundary(() => fakeCall({ ...view, peerRef: '', incoming: false, muted: false, ringback: false, revision: 1 }), () => { throw new Error('unused'); });
    await assert.rejects(dispatch(handlers, 'call.status', {}), /capability refused/, JSON.stringify(view));
  }
});

test('MSGR-15.9 call.peer: the current call\'s row as profiles.view shows it; no call = an empty view; an over-long or mismatched picture refuses whole', async () => {
  const view = { state: 'in-call', reason: '', peerRef: ref, incoming: false, muted: false, revision: 1 };
  const asked = [];
  const ready = { schemaVersion: 1, state: 'ready', width: 1, height: 1, rgba: Buffer.from([1, 2, 3, 4]).toString('base64'), found: true, name: 'Mara Okafor', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 7 };
  const handlers = callBoundary(() => fakeCall(view), (r) => { asked.push(r); return ready; });
  assert.deepEqual(await dispatch(handlers, 'call.peer', {}), ready);
  assert.deepEqual(asked, [ref], 'asked for exactly the call\'s row ref');
  const idle = callBoundary(() => fakeCall({ ...view, peerRef: '' }), () => { throw new Error('unused'); });
  assert.equal((await dispatch(idle, 'call.peer', {})).found, false);
  const lying = callBoundary(() => fakeCall(view), () => ({ ...ready, width: 2 }));
  await assert.rejects(dispatch(lying, 'call.peer', {}), /capability refused/);
});

test('MSGR-15.9 the preload bridges the six call channels and nothing call-shaped beyond them', async () => {
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  assertPreloadRun(preload, channels, 'MSGR-17.15: the six call.* channels, contiguous and in order (the full list is pinned once, by capabilities.test.mjs)');
  const media = await readFile(new URL('../src/preload/call-media.cjs', import.meta.url), 'utf8');
  assert.doesNotMatch(media, /contextBridge|exposeInMainWorld|invoke\(/, 'the media host\'s preload exposes no bridge');
});

test('MSGR-15.9 forged IPC cannot open the microphone: call.place / call.accept without the trusted flag refuse whole, nothing placed or answered', async () => {
  const acted = [];
  const handlers = callBoundary(() => ({ ...fakeCall({ state: 'idle', reason: '', peerRef: '', incoming: false, muted: false, revision: 0 }),
    place: async (r) => { acted.push(['place', r]); return true; }, accept: async () => { acted.push(['accept']); return true; } }), () => { throw new Error('unused'); });
  await assert.rejects(dispatch(handlers, 'call.place', { ref, video: false }, false), /capability refused/);
  await assert.rejects(dispatch(handlers, 'call.accept', {}, false), /capability refused/);
  await assert.rejects(dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel: 'call.accept', payload: {}, trustedRecord: true }), /capability refused/,
    'the recorder\'s flag is not the call\'s');
  assert.deepEqual(acted, []);
  assert.equal((await dispatch(handlers, 'call.place', { ref, video: false })).placed, true);
  assert.equal((await dispatch(handlers, 'call.end', {}, false)).done, true, 'End and Mute stay on the generic bridge');
});

test('MSGR-15.9 the IPC routes: call.place / call.accept only as call:trusted-place / call:trusted-accept, from the focused workspace main frame', async () => {
  const routes = new Map(), acted = [];
  const frame = { url: entry }, sender = { mainFrame: frame };
  let focused = false;
  const win = { isFocused: () => focused, isDestroyed: () => false, webContents: sender };
  const handlers = callBoundary(() => ({ ...fakeCall({ state: 'idle', reason: '', peerRef: '', incoming: false, muted: false, revision: 0 }),
    place: async (r, options) => { acted.push(['place', r, options?.video]); return true; }, accept: async () => { acted.push(['accept']); return true; } }), () => { throw new Error('unused'); });
  bindWorkspaceCapabilities(handlers, { entrypoint: entry, window: () => win, eligible: () => false, consent: createVoiceRecordConsent(),
    ipc: { handle: (route, fn) => routes.set(route, fn), removeHandler: (route) => routes.delete(route) }, dialog: { showMessageBox: () => assert.fail('no dialog') } });
  assert.deepEqual([routes.has('call.place'), routes.has('call.accept'), routes.has('call:trusted-place'), routes.has('call:trusted-accept'), routes.has('call.end')],
    [false, false, true, true, true]);
  await assert.rejects(routes.get('call:trusted-place')({ sender, senderFrame: frame }, { ref, video: false }), /capability refused/, 'an unfocused window');
  focused = true;
  await assert.rejects(routes.get('call:trusted-accept')({ sender, senderFrame: { url: entry } }, {}), /capability refused/, 'a frame that is not the main frame');
  await assert.rejects(routes.get('call:trusted-place')({ sender: {}, senderFrame: frame }, { ref, video: false }), /capability refused/, 'another sender');
  assert.deepEqual(acted, []);
  assert.equal((await routes.get('call:trusted-place')({ sender, senderFrame: frame }, { ref, video: false })).placed, true);
  assert.equal((await routes.get('call:trusted-accept')({ sender, senderFrame: frame }, {})).accepted, true);
  assert.deepEqual(acted, [['place', ref, false], ['accept']]);
});

test('MSGR-15.9 the preload: invoke refuses call.place / call.accept; only a trusted pointer or key gesture on #call-place / #call-accept reaches the trusted routes', async () => {
  const target = (extra = {}) => {
    const callbacks = new Map();
    return { hidden: false, disabled: false, ...extra, addEventListener: (type, fn) => (callbacks.get(type) ?? callbacks.set(type, []).get(type)).push(fn),
      emit: (type, event) => { for (const fn of callbacks.get(type) ?? []) fn(event); }, dispatchEvent: (event) => { for (const fn of callbacks.get(event.type) ?? []) fn(event); } };
  };
  const place = target(), accept = target(), panel = { hidden: false }, other = {};
  const rows = { children: [{ dataset: { kind: 'direct', ref }, getAttribute: () => 'true' }] };
  const elements = { 'call-place': place, 'call-accept': accept, 'call-panel': panel, 'chat-rows': rows };
  const document = { ...target(), hidden: false, body: { dataset: { view: 'workspace' } }, getElementById: (id) => elements[id] ?? null };
  const sent = [], done = [];
  let bridge;
  const electron = { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
    ipcRenderer: { invoke: async (channel, payload) => { sent.push([channel, structuredClone(payload)]); return {}; } } }; // payload made in the vm realm
  runInNewContext(await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8'), { require: () => electron, document, Event });
  document.emit('DOMContentLoaded');
  place.addEventListener('call-trusted', () => done.push('place')); accept.addEventListener('call-trusted', () => done.push('accept'));
  await assert.rejects(bridge.invoke('call.place', { ref }), /capability refused/);
  await assert.rejects(bridge.invoke('call.accept', {}), /capability refused/);
  await assert.rejects(bridge.invoke('call:trusted-place', { ref, video: false }), /capability refused/);
  const press = (node, at = node) => { document.emit('pointerdown', { isTrusted: true, button: 0, composedPath: () => [node] }); document.emit('pointerup', { isTrusted: true, composedPath: () => [at] }); };
  place.emit('click', { isTrusted: true });
  place.emit('click', { isTrusted: false });
  press(place, other); place.emit('click', { isTrusted: true });
  press(place); place.emit('click', { isTrusted: false });
  document.emit('pointerdown', { isTrusted: false, button: 0, composedPath: () => [place] }); place.emit('click', { isTrusted: true });
  assert.deepEqual(sent, [], 'no script-made or half gesture reaches the route');
  press(place); place.disabled = true; place.emit('click', { isTrusted: true }); place.disabled = false;
  press(accept); panel.hidden = true; accept.emit('click', { isTrusted: true }); panel.hidden = false;
  press(place); document.body.dataset.view = 'settings'; place.emit('click', { isTrusted: true }); document.body.dataset.view = 'workspace';
  assert.deepEqual(sent, [], 'a disabled control, a hidden card or another view places nothing');
  press(place); place.emit('click', { isTrusted: true });
  document.emit('keydown', { isTrusted: true, target: accept, key: 'Enter' }); accept.emit('click', { isTrusted: true });
  assert.deepEqual(sent, [['call:trusted-place', { ref, video: false }], ['call:trusted-accept', {}]]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(done, ['place', 'accept'], 'call.js is told to refresh');
  rows.children[0].dataset.kind = 'group';
  press(place); place.emit('click', { isTrusted: true });
  assert.equal(sent.length, 2, 'a group row places nothing');
});
