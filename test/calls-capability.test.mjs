// MSGR-15.9-DESKTOP: the six call channels through the production dispatcher (security.ts validateCapabilityRequest /
// dispatchCapability over call-boundary.ts and call-security.ts): request shapes refused whole on doubt, response shapes
// re-derived (closed state words, a reason exactly when ended, call.peer bounded as profiles.view), and nothing secret either
// way: no aci, call id, SDP, ICE candidate, TURN credential or key, no field containing "pin" (the registry's rule).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { callBoundary } from '../dist/main/call-boundary.js';
import { callEndReasons, callStates } from '../dist/main/call.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';

const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);
const channels = ['call.status', 'call.place', 'call.accept', 'call.end', 'call.mute', 'call.peer'];
const fakeCall = (view) => ({ view: () => view, place: async () => true, accept: async () => true, end: () => true, mute: async () => true });
const dispatch = (handlers, channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });

test('MSGR-15.9 the registry\'s call channels: exact shapes, no secret-shaped field, no field containing "pin"', () => {
  assert.deepEqual(channels.map((c) => [c, Object.keys(capabilities[c].request), Object.keys(capabilities[c].response)]), [
    ['call.status', [], ['schemaVersion', 'state', 'reason', 'incoming', 'muted', 'revision']],
    ['call.place', ['ref'], ['schemaVersion', 'placed', 'state']],
    ['call.accept', [], ['schemaVersion', 'accepted', 'state']],
    ['call.end', [], ['schemaVersion', 'done', 'state']],
    ['call.mute', ['on'], ['schemaVersion', 'done', 'muted']],
    ['call.peer', [], ['schemaVersion', 'state', 'width', 'height', 'rgba', 'found', 'name', 'about', 'members', 'sharedName', 'username', 'revision']]]);
  for (const c of channels) for (const field of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) {
    assert.doesNotMatch(field, /aci|callId|sdp|ice|candidate|turn|credential|password|key|pin/i, `${c}.${field}`);
  }
  assert.deepEqual(capabilities['call.peer'].response, capabilities['profiles.view'].response, 'call.peer is the profiles.view shape');
});

test('MSGR-15.9 requests refused whole: a malformed ref, an extra field, a mistyped flag', () => {
  assert.equal(validateCapabilityRequest('call.place', { ref }).ok, true);
  for (const [channel, payload] of [['call.place', { ref: 'A'.repeat(32) }], ['call.place', { ref, aci: 'x' }], ['call.place', {}], ['call.mute', { on: 'yes' }],
    ['call.accept', { sdp: 'v=0' }], ['call.status', { callId: 'x' }]]) {
    assert.deepEqual(validateCapabilityRequest(channel, payload), { ok: false, reason: 'malformed-request' }, `${channel} ${JSON.stringify(payload)}`);
  }
});

test('MSGR-15.9 responses re-derived: every state word with its reason passes; an off-list state, a reason without ended or a stray field refuses whole', async () => {
  for (const state of callStates) {
    const reasons = state === 'ended' ? callEndReasons : [''];
    for (const reason of reasons) {
      const handlers = callBoundary(() => fakeCall({ state, reason, peerRef: '', incoming: false, muted: false, revision: 3 }), () => { throw new Error('unused'); });
      assert.deepEqual(await dispatch(handlers, 'call.status', {}), { schemaVersion: 1, state, reason, incoming: false, muted: false, revision: 3 });
    }
  }
  for (const view of [{ state: 'ringing', reason: 'hangup' }, { state: 'ended', reason: '' }, { state: 'on-hold', reason: '' }, { state: 'ended', reason: 'declined' }]) {
    const handlers = callBoundary(() => fakeCall({ ...view, peerRef: '', incoming: false, muted: false, revision: 1 }), () => { throw new Error('unused'); });
    await assert.rejects(dispatch(handlers, 'call.status', {}), /capability refused/, JSON.stringify(view));
  }
});

test('MSGR-15.9 call.peer: the current call\'s row as profiles.view shows it; no call = an empty view; an over-long or mismatched picture refuses whole', async () => {
  const view = { state: 'in-call', reason: '', peerRef: ref, incoming: false, muted: false, revision: 1 };
  const asked = [];
  const ready = { schemaVersion: 1, state: 'ready', width: 1, height: 1, rgba: Buffer.from([1, 2, 3, 4]).toString('base64'), found: true, name: 'Mara Okafor', about: '', members: 0, sharedName: '', username: '', revision: 7 };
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
  for (const c of channels) assert.ok(preload.includes(`'${c}'`), c);
  const media = await readFile(new URL('../src/preload/call-media.cjs', import.meta.url), 'utf8');
  assert.doesNotMatch(media, /contextBridge|exposeInMainWorld|invoke\(/, 'the media host\'s preload exposes no bridge');
});
