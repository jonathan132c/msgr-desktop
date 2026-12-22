// MSGR-15.15-DESKTOP AC1 + the encrypted-state half of AC2: every call is recorded exactly once. The PRODUCTION path throughout: call.ts createCall (the
// machine call-compose.ts builds) -> its history port -> call-history.ts -> the sealed inbox/call-history record of the REAL encrypted device store, and
// search.ts for the missed call's system row (fixtures/calls/history.mjs: the clock, timers fired by hand, the sealed steps and the media leg are the
// fakes). Missing modules fail as assertions (the fixture loads them through a guard), so the pre-fix red run is ERR_ASSERTION. Real two-party calls
// against msgr-ios are attended: docs/manual-tests.md MSGR-15.15-DESKTOP (PENDING).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { offerTimeoutMs, staleOfferMs } from '../dist/main/call.js';
import { fakeSecretStore, scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { aliceRef, bobAci, bobRef, callId, historyRig, peerAci, sdp, secondCallId, unlistedAci } from './fixtures/calls/history.mjs';

const scratch = async (t) => { const dir = await mkdtemp(join(tmpdir(), 'msgr-call-history-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const rigFor = async (t, options = {}) => {
  const dataDir = options.dataDir ?? await scratch(t), { store: secretStore } = fakeSecretStore();
  const rig = await historyRig({ dataDir, secretStore, ...options });
  t.after(async () => { try { await rig.close(); } catch { /* closed by the test */ } });
  return { rig, dataDir, secretStore };
};
const types = (rig) => rig.f.sent.map((s) => s.doc.type);
const words = (rig) => rig.rows().map((r) => r.label);

test('MSGR-15.15 AC1a a COMPLETED call yields one history entry with its duration and no system row; a failure before media is failed, not completed', async (t) => {
  const { rig } = await rigFor(t);
  assert.equal(await rig.call.place(aliceRef), true);
  rig.call.received(peerAci, { callId, type: 'answer', video: false, sdp: sdp({ byte: 'EF' }) }, rig.f.clock.now);
  rig.f.legs[0].events.state('connected');
  assert.equal(rig.call.view().state, 'in-call');
  rig.f.clock.now += 62_000;
  assert.equal(rig.call.end(), true);
  await rig.settle();
  assert.deepEqual(words(rig), ['Outgoing voice call · 1:02']);
  assert.deepEqual([rig.rows()[0].outcome, rig.rows()[0].direction, rig.rows()[0].messageRef, rig.rows()[0].chatRef], ['completed', 'outgoing', '', aliceRef]);
  assert.equal(rig.notices().length, 0, 'only a MISSED call writes a system row');
  // Incoming variant over a second peer's thread.
  const { rig: inc } = await rigFor(t);
  inc.ring();
  assert.equal(await inc.call.accept(), true);
  inc.f.legs[0].events.state('connected');
  inc.f.clock.now += 5_000;
  inc.call.end();
  await inc.settle();
  assert.deepEqual(words(inc), ['Incoming voice call · 0:05']);
  // Failure boundary: the media leg fails before it ever connected.
  const { rig: bad } = await rigFor(t);
  bad.ring();
  await bad.call.accept();
  bad.f.legs[0].events.state('failed');
  await bad.settle();
  assert.deepEqual(bad.rows().map((r) => r.outcome), ['failed']);
});

test('MSGR-15.15 AC1b a DECLINED call (this side stopped it while ringing) is one entry, one hangup on the wire, no system row', async (t) => {
  const { rig } = await rigFor(t);
  rig.ring();
  rig.call.end();
  await rig.settle();
  assert.deepEqual(types(rig), ['hangup'], 'exactly one hangup step');
  assert.deepEqual(words(rig), ['Incoming voice call · Declined']);
  assert.equal(rig.notices().length, 0);
});

test('MSGR-15.15 AC1c a MISSED call by ring TIMER expiry is one entry AND one missed-call system row; nothing is sent', async (t) => {
  const { rig } = await rigFor(t);
  rig.ring();
  const startedAt = rig.f.clock.now;
  assert.equal(rig.f.advance(offerTimeoutMs), 1);
  await rig.settle();
  assert.deepEqual(types(rig), [], 'the ring timeout sends nothing');
  assert.deepEqual(words(rig), ['Missed voice call']);
  assert.deepEqual(rig.notices().map((m) => [m.notice, m.text, m.at, m.outgoing]), [['Missed voice call', '', startedAt, false]]);
  assert.deepEqual(rig.activityLog.map(([, a]) => [a.at, a.unreadCount, a.mentioned]), [[startedAt, 0, false]], 'the chat row moved once; no unread rule invented');
  assert.match(rig.rows()[0].messageRef, /^[0-9a-f]{32}$/, 'a missed call opens its system row');
});

test('MSGR-15.15 AC1d a MISSED call by the PEER stopping first is one entry and one row; nothing is sent', async (t) => {
  const { rig } = await rigFor(t);
  rig.ring({ video: true });
  rig.hangup();
  await rig.settle();
  assert.deepEqual(types(rig), []);
  assert.deepEqual(words(rig), ['Missed video call']);
  assert.deepEqual(rig.notices().map((m) => m.notice), ['Missed video call']);
});

test('MSGR-15.15 AC1e a STALE offer is a missed call: no ring, no busy, no media leg, ONE entry and ONE row dated at the envelope', async (t) => {
  const { rig } = await rigFor(t);
  const sentAt = rig.f.clock.now - staleOfferMs - 1;
  rig.call.received(peerAci, rig.offer(), sentAt);
  await rig.settle();
  assert.deepEqual([rig.call.view().state, rig.f.legs.length, types(rig)], ['idle', 0, []]);
  assert.deepEqual(words(rig), ['Missed voice call']);
  assert.deepEqual(rig.notices().map((m) => [m.notice, m.at]), [['Missed voice call', sentAt]]);
  // Failure boundary: an offer from a sender no listed chat names records nothing (no entry, no row, no record written).
  const { rig: other } = await rigFor(t);
  other.call.received(unlistedAci, other.offer(), other.f.clock.now - staleOfferMs - 1);
  await other.settle();
  assert.deepEqual([other.rows().length, other.notices().length, other.store.get('inbox', 'call-history')], [0, 0, undefined]);
});

test('MSGR-15.15 AC1e a FUTURE-dated offer is recorded as missed NOW: the sender\'s clock never dates the entry, row, activity or expiry ahead', async (t) => {
  for (const ahead of [staleOfferMs + 1, Number.MAX_SAFE_INTEGER]) {
    const { rig } = await rigFor(t, { timers: { alice: 30 } });
    const now = rig.f.clock.now, sentAt = ahead === Number.MAX_SAFE_INTEGER ? ahead : now + ahead;
    rig.call.received(peerAci, rig.offer(), sentAt);
    await rig.settle();
    assert.deepEqual([rig.call.view().state, rig.f.legs.length, types(rig)], ['idle', 0, []], 'a future offer never rings');
    assert.deepEqual(words(rig), ['Missed voice call']);
    const [entry] = rig.store.get('inbox', 'call-history').entries;
    assert.deepEqual([entry.startedAt, entry.expiresAt], [now, now + 30_000], 'dated at this computer\'s now; the timer counts from it');
    assert.deepEqual(rig.notices().map((m) => [m.notice, m.at, m.expiresAt]), [['Missed voice call', now, now + 30_000]]);
    assert.deepEqual(rig.activityLog.map(([, a]) => a.at), [now], 'the chat row is not pinned to the top by a future date');
  }
});

test('MSGR-15.15 AC1f a DUPLICATED invite of a call already ended does not ring, busy or record again', async (t) => {
  const { rig } = await rigFor(t);
  rig.ring();
  rig.f.advance(offerTimeoutMs);
  await rig.settle();
  rig.call.received(peerAci, rig.offer(), rig.f.clock.now - 1_000); // the same callId, re-delivered under a new guid inside 60 s
  await rig.settle();
  assert.equal(rig.call.view().state, 'ended', 'no second ring');
  assert.deepEqual([types(rig), rig.rows().length, rig.notices().length], [[], 1, 1]);
});

test('MSGR-15.15 AC1g a duplicated invite while the call still rings is ignored; AC1h an invite of a recorded call sends no busy during another call', async (t) => {
  const { rig } = await rigFor(t);
  rig.ring(); rig.ring();
  assert.equal(rig.call.view().state, 'ringing');
  rig.call.end();
  await rig.settle();
  assert.equal(rig.rows().length, 1, 'one entry however many copies arrived');
  // A recorded callId re-delivered while ANOTHER call is live: no busy step for it.
  const { rig: live } = await rigFor(t);
  live.ring({ callId: secondCallId }, peerAci, staleOfferMs + 1);
  await live.settle();
  assert.equal(await live.call.place(bobRef), true);
  live.call.received(peerAci, live.offer({ callId: secondCallId }), live.f.clock.now);
  await live.settle();
  assert.deepEqual(types(live), ['offer'], 'only our own offer: no busy for a recorded call');
  assert.equal(live.rows().length, 1);
});

test('MSGR-15.15 AC1i a RESTART does not duplicate: the replayed offer finds its entry; a write interrupted before the commit completes on replay with one row', async (t) => {
  const { rig, dataDir, secretStore } = await rigFor(t);
  const old = rig.f.clock.now - staleOfferMs - 1;
  rig.call.received(peerAci, rig.offer(), old);
  await rig.settle();
  assert.deepEqual([rig.rows().length, rig.notices().length], [1, 1]);
  await rig.close();
  const again = await historyRig({ dataDir, secretStore });
  t.after(() => again.close());
  assert.equal(again.history.known(callId), true, 'known after a fresh service over the reopened store');
  again.call.received(peerAci, again.offer(), old); // the inbox replay re-delivers the stale offer
  await again.settle();
  assert.deepEqual([again.rows().length, again.notices().length, again.f.legs.length], [1, 1, 0]);
  // A commit that fails after the system row was written: nothing is committed, and the replay completes it without a second row.
  const { rig: crash } = await rigFor(t);
  const at = crash.f.clock.now - staleOfferMs - 1;
  crash.sw.failPut = (ns, id) => ns === 'inbox' && id === 'call-history';
  crash.call.received(peerAci, crash.offer({ callId: secondCallId }), at);
  await crash.settle();
  assert.deepEqual([crash.rows().length, crash.notices().length], [0, 1], 'the row is there, the commit is not');
  crash.call.received(peerAci, crash.offer({ callId: secondCallId }), at);
  await crash.settle();
  assert.deepEqual([crash.rows().length, crash.notices().length], [1, 1], 'completed once, no second system row');
});

test('MSGR-15.15 AC1j multi-device: the same offer delivered on the live socket AND by the inbox replay is ONE entry; AC1k / AC1l nothing syncs call history', async (t) => {
  const { rig } = await rigFor(t);
  const old = rig.f.clock.now - staleOfferMs - 1;
  rig.call.received(peerAci, rig.offer(), old);
  rig.call.received(peerAci, rig.offer(), old);
  await rig.settle();
  assert.deepEqual([rig.rows().length, rig.notices().length], [1, 1]);
  // Account sync is never a writer of call history: msgr-ios's closed linked-account-state inventory has no call-history event, and the phone's
  // history archive carries no call rows, so desktop invents neither (the cross-device convergence of the list is a named gap, contracts/msgr-15-15-desktop.yaml).
  const src = (name) => readFile(new URL(`../src/main/${name}`, import.meta.url), 'utf8');
  for (const name of ['call-history.ts', 'call-history-boundary.ts']) assert.doesNotMatch(await src(name), /account-sync|emit\(|history-import/, `${name} reaches no sync lane`);
  assert.doesNotMatch(await src('account-sync-codec.ts'), /call-?history|callHistory/i, 'no call-history account-state kind');
  assert.doesNotMatch(await src('history-import.ts'), /call-?history|callHistory/i, 'a phone history import carries no call rows');
  assert.equal(rig.f.sent.length, 0, 'recording a call sends nothing to any device');
});

test('MSGR-15.15 AC2d the history stays ENCRYPTED at rest, decodes through the store, and an off-schema record fails closed and is never overwritten', async (t) => {
  const { rig, dataDir } = await rigFor(t);
  rig.ring();
  rig.f.advance(offerTimeoutMs);
  await rig.settle();
  const stored = rig.opened.store.get('inbox', 'call-history');
  assert.equal(stored.format, 'msgr-call-history/1');
  assert.deepEqual([stored.entries.length, stored.seen.length], [1, 0]);
  assert.deepEqual(await scanForSecrets(dataDir, [callId, peerAci, 'Missed voice call', 'quartz-sdp-canary', 'msgr-call-history/1']), [], 'no plaintext on disk');
  // Off-schema: unavailable, and the next record() refuses instead of overwriting.
  const bad = { format: 'msgr-call-history/1', entries: 'nope', seen: [] };
  await rig.opened.store.put('inbox', 'call-history', bad);
  assert.equal(rig.history.view().state, 'unavailable');
  rig.call.received(peerAci, rig.offer({ callId: secondCallId }), rig.f.clock.now - staleOfferMs - 1);
  await rig.settle();
  assert.deepEqual(rig.opened.store.get('inbox', 'call-history'), bad, 'never overwritten');
  assert.deepEqual([rig.history.view().rows.length, rig.history.known(secondCallId), rig.notices().length], [0, false, 1], 'the refused call was not remembered and wrote no second system row');
});

test('MSGR-15.15 AC2e nothing logs a callId, aci, name or SDP during the whole flow', async (t) => {
  const seen = [], originals = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) { originals[level] = console[level]; console[level] = (...args) => { seen.push(args.map(String).join(' ')); }; }
  t.after(() => { for (const level of Object.keys(originals)) console[level] = originals[level]; });
  const { rig } = await rigFor(t);
  rig.ring({ video: true });
  rig.f.advance(offerTimeoutMs);
  rig.call.received(peerAci, rig.offer({ callId: secondCallId }), rig.f.clock.now - staleOfferMs - 1);
  await rig.settle();
  rig.history.view();
  for (const level of Object.keys(originals)) console[level] = originals[level];
  assert.deepEqual(seen.filter((line) => [callId, secondCallId, peerAci, bobAci, 'Alice', 'quartz-sdp-canary'].some((s) => line.includes(s))), []);
});
