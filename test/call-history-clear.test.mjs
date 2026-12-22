// MSGR-15.15-DESKTOP AC2, secondary state: disappearing expiry, local deletion and unlink each clear the call history's secondary state, each through its
// PRODUCTION path (disappearing.ts sweepNow, chat-actions.ts deleteLocal, call.ts unlinked() and the store wipe) over the real encrypted device store
// (fixtures/calls/history.mjs). Expiry, explicit delete and unlink are three distinct paths with three distinct assertions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { staleOfferMs } from '../dist/main/call.js';
import { createChatActions } from '../dist/main/chat-actions.js';
import { createDisappearing } from '../dist/main/disappearing.js';
import { fakeSecretStore } from './fixtures/fake-secret-store.mjs';
import { aliceConv, aliceRef, bobAci, bobRef, callId, historyRig, peerAci, secondCallId } from './fixtures/calls/history.mjs';

const rigFor = async (t, options = {}) => {
  const dataDir = options.dataDir ?? await mkdtemp(join(tmpdir(), 'msgr-call-clear-')), { store: secretStore } = fakeSecretStore();
  if (!options.dataDir) t.after(() => rm(dataDir, { recursive: true, force: true }));
  const rig = await historyRig({ dataDir, secretStore, ...options });
  t.after(async () => { try { await rig.close(); } catch { /* closed by the test */ } });
  return rig;
};
/** A missed call from Alice and one from Bob, both stale offers (a missed call that never rang). */
async function twoMissed(rig) {
  const old = rig.f.clock.now - staleOfferMs - 1;
  rig.call.received(peerAci, rig.offer(), old);
  rig.call.received(bobAci, rig.offer({ callId: secondCallId }), old);
  await rig.settle();
  return old;
}
const titles = (rig) => rig.rows().map((r) => r.title);

test('MSGR-15.15 AC2f TIMER EXPIRY: the missed row and the entry carry the chat timer; both leave at read time, the sweep tombstones them, and a re-delivered offer records nothing; a chat without a timer keeps its call', async (t) => {
  const rig = await rigFor(t, { timers: { alice: 3600 } });
  const old = await twoMissed(rig);
  assert.deepEqual(rig.notices().map((m) => m.expiresAt), [old + 3_600_000], 'the system row expires with the chat timer');
  assert.deepEqual(rig.notices(bobRef).map((m) => m.expiresAt), [null], 'control: a chat without a timer never expires');
  assert.deepEqual(rig.opened.store.get('inbox', 'call-history').entries.map((e) => e.expiresAt).sort(), [null, old + 3_600_000].sort());
  rig.f.clock.now += 3_700_000;
  const puts = rig.sw.puts.length;
  assert.deepEqual([titles(rig), rig.notices().length, rig.notices(bobRef).length], [['Bob Stone'], 0, 1], 'excluded at read time');
  assert.equal(rig.sw.puts.length, puts, 'reading writes nothing');
  const disappearing = createDisappearing({ store: () => rig.store, linked: () => true, now: () => rig.f.clock.now, search: () => rig.search, callHistory: () => rig.history,
    chats: () => rig.chats, emit: async () => 'sent' });
  await disappearing.sweepNow();
  const stored = rig.opened.store.get('inbox', 'call-history');
  assert.deepEqual([stored.entries.map((e) => e.callId), stored.seen], [[secondCallId], [callId]], 'the entry is gone, its callId stays as a tombstone');
  rig.call.received(peerAci, rig.offer(), old); // re-delivered after the sweep
  await rig.settle();
  assert.deepEqual([titles(rig), rig.notices().length], [['Bob Stone'], 0], 'nothing is recorded again');
});

test('MSGR-15.15 AC2g LOCAL DELETION: deleting a chat (this device only) drops its calls inside the journalled purge and keeps their callIds; other chats are untouched', async (t) => {
  const rig = await rigFor(t);
  const old = await twoMissed(rig);
  const actions = createChatActions({ store: () => rig.store, linked: () => true, ownAci: () => null, chats: () => rig.chats, search: () => rig.search,
    saveDraft: async () => undefined, emit: async () => 'sent', now: () => rig.f.clock.now, callHistory: () => rig.history });
  assert.equal(await actions.deleteLocal(aliceRef), true);
  const stored = rig.opened.store.get('inbox', 'call-history');
  assert.deepEqual([stored.entries.map((e) => e.callId), stored.seen], [[secondCallId], [callId]]);
  assert.deepEqual([titles(rig), rig.notices().length, rig.notices(bobRef).length], [['Bob Stone'], 0, 1], 'the control chat keeps its call and its row');
  assert.deepEqual(rig.opened.store.get('inbox', 'chat-purge'), { format: 'msgr-chat-purge/1', pending: [] }, 'the purge journal completed');
  rig.call.received(peerAci, rig.offer(), old);
  await rig.settle();
  assert.equal(rig.rows().length, 1, 'a re-delivered invite of the deleted chat\'s call records nothing');
});

test('MSGR-15.15 AC2h Delete for me of the missed system row removes only that row: the entry stays and opens the conversation', async (t) => {
  const rig = await rigFor(t);
  await twoMissed(rig);
  assert.match(rig.rows().find((r) => r.title === 'Alice Liddell').messageRef, /^[0-9a-f]{32}$/);
  assert.equal(await rig.search.deleteMessage(aliceConv, `system-call:${callId}`), true);
  const row = rig.rows().find((r) => r.title === 'Alice Liddell');
  assert.deepEqual([rig.rows().length, row.messageRef, row.chatRef], [2, '', aliceRef], 'the entry stays; its message ref now reads empty (open at the newest)');
});

test('MSGR-15.15 AC2i UNLINK: ending a ringing call records nothing; the store wipe takes the history; the relinked store knows no old call', async (t) => {
  const rig = await rigFor(t);
  rig.ring();
  rig.call.unlinked();
  await rig.settle();
  assert.deepEqual([rig.call.view().state, rig.call.view().reason, rig.f.sent.length, rig.opened.store.get('inbox', 'call-history')], ['ended', 'unlinked', 0, undefined], 'nothing sent, nothing recorded');
  // A recorded call, then the wipe sequence's order: services settle, then release, then the store goes.
  rig.call.end(); rig.ring({ callId: secondCallId }, peerAci, staleOfferMs + 1);
  await rig.settle();
  assert.equal(rig.rows().length, 1);
  rig.f.state.linked = false;
  assert.deepEqual([rig.history.view().state, rig.history.view().rows.length, rig.history.known(secondCallId)], ['unavailable', 0, false], 'unlinked: no stale snapshot');
  await rig.history.settled(); rig.history.release();
  const fresh = await rigFor(t); // the wiped store, relinked
  assert.deepEqual([fresh.rows().length, fresh.history.known(secondCallId), fresh.opened.store.get('inbox', 'call-history')], [0, false, undefined]);
});
