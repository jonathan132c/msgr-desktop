// MSGR-15.15-DESKTOP AC2: callHistory.status / callHistory.row through the PRODUCTION dispatcher (security.ts dispatchCapability over call-history-boundary.ts and
// call-history.ts on the real encrypted store, fixtures/calls/history.mjs). History in two chats opens the right conversation: each row's chatRef is that
// peer's chats row ref and a missed call's messageRef is its system row; malformed calls and off-schema answers are refused; no aci, callId, conversation id
// or SDP crosses (a canary scan of every answer).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { offerTimeoutMs, staleOfferMs } from '../dist/main/call.js';
import { callHistoryBoundary } from '../dist/main/call-history-boundary.js';
import { callHistoryResponseOk } from '../dist/main/call-history-security.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { fakeSecretStore } from './fixtures/fake-secret-store.mjs';
import { aliceConv, aliceRef, bobAci, bobConv, bobRef, callId, historyRig, peerAci, secondCallId } from './fixtures/calls/history.mjs';

const entrypoint = 'file:///app/dist/renderer/index.html';
async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'msgr-call-cap-')), { store: secretStore } = fakeSecretStore();
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const rig = await historyRig({ dataDir, secretStore });
  t.after(async () => { try { await rig.close(); } catch { /* closed */ } });
  const handlers = callHistoryBoundary(() => rig.history);
  const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  return { rig, call };
}
async function twoChats(rig) {
  rig.ring(); rig.f.advance(offerTimeoutMs); // Alice: a missed call
  rig.call.end();
  rig.call.received(bobAci, rig.offer({ callId: secondCallId }), rig.f.clock.now);
  rig.call.end(); // Bob: declined
  await rig.settle();
}

test('MSGR-15.15 AC2a the registry declares both channels; each row opens the correct conversation, a missed call its system row, a decline the conversation', async (t) => {
  assert.ok(Object.hasOwn(capabilities, 'callHistory.status') && Object.hasOwn(capabilities, 'callHistory.row'));
  const { rig, call } = await setup(t);
  await twoChats(rig);
  const status = await call('callHistory.status', {});
  assert.deepEqual([status.state, status.count, Number.isInteger(status.revision)], ['ready', 2, true]);
  const rows = [await call('callHistory.row', { index: 0 }), await call('callHistory.row', { index: 1 })];
  const byTitle = Object.fromEntries(rows.map((r) => [r.title, r]));
  assert.equal(byTitle['Alice Liddell'].chatRef, aliceRef);
  assert.equal(byTitle['Bob Stone'].chatRef, bobRef);
  assert.match(byTitle['Alice Liddell'].messageRef, /^[0-9a-f]{32}$/, 'a missed call names its system row');
  assert.equal(byTitle['Alice Liddell'].messageRef, rig.notices(aliceRef)[0].messageRef, 'the same ref messages.open accepts');
  assert.deepEqual([byTitle['Bob Stone'].messageRef, byTitle['Bob Stone'].label, byTitle['Bob Stone'].outcome], ['', 'Incoming voice call · Declined', 'declined']);
  assert.deepEqual([byTitle['Alice Liddell'].label, byTitle['Alice Liddell'].direction, byTitle['Alice Liddell'].video], ['Missed voice call', 'incoming', false]);
  assert.equal((await call('callHistory.status', {})).revision, status.revision, 'an unchanged history keeps its revision');
});

test('MSGR-15.15 AC2b malformed calls are refused, an out-of-range index is the wholly empty row, and no aci, callId, conversation id or SDP crosses', async (t) => {
  const { rig, call } = await setup(t);
  await twoChats(rig);
  await call('callHistory.status', {});
  for (const bad of [{}, { index: -1 }, { index: 1.5 }, { index: '0' }, { index: 500 }, { index: 0, extra: 1 }, null, [], 'x']) {
    assert.equal(validateCapabilityRequest('callHistory.row', bad).ok, false, `refused ${JSON.stringify(bad)}`);
  }
  assert.equal(validateCapabilityRequest('callHistory.status', { extra: 1 }).ok, false);
  const gone = await call('callHistory.row', { index: 7 });
  assert.deepEqual(gone, { schemaVersion: 1, found: false, chatRef: '', messageRef: '', title: '', label: '', timeLabel: '', outcome: '', direction: '', video: false });
  const answers = [await call('callHistory.status', {}), await call('callHistory.row', { index: 0 }), await call('callHistory.row', { index: 1 }), gone];
  const text = JSON.stringify(answers);
  for (const secret of [peerAci, bobAci, callId, secondCallId, aliceConv, bobConv, 'quartz', 'sdp']) assert.equal(text.includes(secret), false, `no ${secret}`);
  // Off-schema answers never leave the dispatcher: a row with an aci-shaped chatRef, an unknown outcome or a missing field.
  const good = answers[1];
  for (const mutate of [(r) => ({ ...r, chatRef: peerAci }), (r) => ({ ...r, outcome: 'ringing' }), (r) => ({ ...r, messageRef: 'x'.repeat(32) }), (r) => ({ ...r, schemaVersion: 2 }),
    (r) => ({ ...r, direction: 'sideways' }), (r) => ({ ...r, outcome: 'completed', messageRef: good.chatRef })]) {
    assert.equal(callHistoryResponseOk('callHistory.row', mutate(good)), false);
  }
  assert.equal(callHistoryResponseOk('callHistory.row', good), true);
  assert.equal(callHistoryResponseOk('callHistory.status', { schemaVersion: 1, state: 'unavailable', count: 3, revision: 0 }), false, 'unavailable is wholly empty');
  await assert.rejects(dispatchCapability(callHistoryBoundary(() => rig.history), { senderUrl: 'file:///elsewhere.html', entrypoint, channel: 'callHistory.status', payload: {} }), /capability refused/);
});

test('MSGR-15.15 AC2i the answers follow an unlink: unavailable and empty, and the old index is refused (no stale snapshot)', async (t) => {
  const { rig, call } = await setup(t);
  await twoChats(rig);
  assert.equal((await call('callHistory.status', {})).count, 2);
  rig.f.state.linked = false;
  assert.equal((await call('callHistory.row', { index: 0 })).found, false, 'an unlink refuses the snapshot even before the next status (review nit)');
  assert.deepEqual(await call('callHistory.status', {}), { schemaVersion: 1, state: 'unavailable', count: 0, revision: 0 });
  assert.equal((await call('callHistory.row', { index: 0 })).found, false, 'the old index is refused');
});
