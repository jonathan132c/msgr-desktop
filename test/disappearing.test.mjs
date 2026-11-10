// MSGR-14.9-DESKTOP through the production path: the disappearing service composed as main.ts composes it (fixtures/disappearing/
// state.mjs over fixtures/messages/harness.mjs: real encrypted store, real libsignal phone and peers, the real receive path,
// search history, chat list and account sync). Time moves only through the controlled clock, and the sweep runs only through
// the scheduler's own interval callback (advance()) or the launch sweep (sweepNow on a reopened store). Running expiry, launch
// expiry and an explicit delete are SEPARATE tests; the existing search / quotes / reactions / attachments regressions stay theirs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { ALICE, HOUR, alice, composeDisappearing, disappearingFixture } from './fixtures/disappearing/state.mjs';
import { historyRecordId, indexRecordId, indexShards, manifestRecordId, maxBatch, messageRef, searchNamespace, segmentSize, shardOf } from '../dist/main/search.js';
import { sweepIntervalMs, systemRowText, timerLabel, timerPresets } from '../dist/main/disappearing.js';
import * as disappearingApi from '../dist/main/disappearing.js';
import { attachmentRecordId } from '../dist/main/attachments.js';
import { thumbRecordId } from '../dist/main/attachment-thumbs.js';
import { readAccountState, systemTimerId } from '../dist/main/account-sync-reducers.js';
import { readApplied } from '../dist/main/sync.js';

/** Every decrypted message-history record of the store, as one JSON text. */
function history(f) {
  const store = f.h.store(), manifest = store.get(searchNamespace, manifestRecordId) ?? { conversations: [] };
  return JSON.stringify(manifest.conversations.flatMap((c, n) => Array.from({ length: c.segments }, (_, s) => store.get(searchNamespace, historyRecordId(n, s)))));
}
/** Every decrypted search-index shard, as one JSON text. */
const index = (f) => JSON.stringify(Array.from({ length: indexShards }, (_, i) => f.h.store().get(searchNamespace, indexRecordId(i)) ?? null));
const texts = async (d) => (await d.f.transcript(ALICE)).map((r) => r.text);
const timerUpdates = (docs) => docs.filter((x) => x.kind === 'sentSync' && x.content.kind === 'timerUpdate');

// Allow the new failure regressions to load against freshly compiled baseline production sources for a behavioral red.
const cleanupNamespace = disappearingApi.cleanupNamespace ?? 'inbox', cleanupRecordId = disappearingApi.cleanupRecordId ?? 'disappearing-cleanup';
const cleanupFormat = disappearingApi.cleanupFormat ?? 'msgr-disappearing-cleanup/1', maxCleanupMessages = disappearingApi.maxCleanupMessages ?? 100_000;
const journal = (d) => d.f.h.store().get(cleanupNamespace, cleanupRecordId);
function slots(d, conversationId = 'conv-alice') {
  const store = d.f.h.store(), manifest = store.get(searchNamespace, manifestRecordId);
  const n = manifest.conversations.findIndex((c) => c.id === conversationId), c = manifest.conversations[n];
  return Array.from({ length: c.segments }, (_, s) => store.get(searchNamespace, historyRecordId(n, s)).messages).flat();
}
/** Only the disappearing service's store edge is faulted; all successful writes still use the real encrypted store. */
function cleanupFault() {
  const fault = { reject: () => false, attempts: [], failed: [] };
  fault.wrap = (store) => ({ get: (...args) => store.get(...args), async put(ns, id, value) {
    const write = { ns, id, value }; fault.attempts.push(write);
    if (fault.reject(write)) { fault.failed.push(write); throw new Error('injected cleanup write failure'); }
    await store.put(ns, id, value);
  } });
  return fault;
}
/** Observe the REAL search return, forwarding its pre-write callback unchanged. */
function observeSweeps(d) {
  const search = d.f.h.search, results = [];
  d.f.h.search = { ...search, async sweepExpired(...args) { const removed = await search.sweepExpired(...args); results.push(removed); return removed; } };
  return results;
}

for (const [step, recordId, firstRecords] of [
  ['pointer', attachmentRecordId, ['expired', 'expired']],
  ['thumbnail', thumbRecordId, [null, 'expired']],
]) test(`MSGR-11.133 recovery: ${step} write failure`, { timeout: 60_000 }, async () => {
  const fault = cleanupFault(), d = await disappearingFixture(undefined, fault.wrap);
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'quokka expires', { expireTimerSeconds: 60 }), d.textDoc(T0 + 1, 'live control'));
    const [gone, kept] = (await d.f.transcript(ALICE)).map((r) => r.messageRef), observed = observeSweeps(d);
    await d.attach(gone, 'expired'); await d.attach(kept, 'live');
    const before = { ...d.f.h.chats.activity('conv-alice'), mentioned: true };
    await d.f.h.chats.recordConversationActivity('conv-alice', before);
    fault.reject = ({ id }) => id === recordId(gone);
    d.f.h.clock.now += sweepIntervalMs;
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual(slots(d).find((m) => m.id === `${alice}:${T0}`), { id: `${alice}:${T0}` }, 'failure is AFTER tombstoning');
    assert.equal(index(d.f).includes('quokka'), false, 'postings already removed');
    assert.deepEqual(observed[0], [{ conversationId: 'conv-alice', messageRef: gone, incomingRank: 1 }]);
    assert.deepEqual(d.records(gone).map((r) => r?.marker ?? r), firstRecords, 'exact failing boundary');
    assert.deepEqual(journal(d), { format: cleanupFormat, messages: [gone] });
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), { ...before, unreadCount: 1 }, 'cleanup failure cannot skip unread');
    assert.deepEqual(d.records(kept).map((r) => r?.marker), ['live', 'live']);
    assert.deepEqual(await scanForSecrets(d.f.h.linked.s.dir, [gone, 'quokka expires']), [], 'journal and history stay encrypted');

    // A second failed production sweep sees NO newly expired messages. Another receive between retries must keep its badge.
    await d.fromAlice(d.textDoc(d.f.h.clock.now, 'arrived between retries'));
    const afterReceive = d.f.h.chats.activity('conv-alice');
    assert.equal(afterReceive.unreadCount, 2);
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual(observed[1], [], 'real search names newly tombstoned messages only');
    assert.equal(fault.failed.length, 2);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), afterReceive, 'no repeated subtraction');
    assert.deepEqual(journal(d).messages, [gone]);

    fault.reject = () => false;
    assert.ok(await d.advance(sweepIntervalMs) > 0, 'retry through the production interval callback');
    assert.ok(observed.slice(1).every((r) => r.length === 0));
    assert.deepEqual(d.records(gone), [null, null]);
    assert.deepEqual(journal(d), { format: cleanupFormat, messages: [] });
    assert.deepEqual(await texts(d), ['live control', 'arrived between retries']);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), afterReceive);
    assert.equal((await d.row(ALICE)).unreadCount, 2);
    const attempts = fault.attempts.length, writes = d.f.h.puts.length;
    assert.equal(await d.service.sweepNow(), 0);
    assert.deepEqual([fault.attempts.length, d.f.h.puts.length], [attempts, writes], 'completed sweep writes nothing');
  } finally { await d.cleanup(); }
});

test('MSGR-11.133 recovery: reopen with no newly expired messages', { timeout: 60_000 }, async () => {
  const fault = cleanupFault(), d = await disappearingFixture(undefined, fault.wrap);
  let reopened = null;
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'quokka interrupted', { expireTimerSeconds: 60 }), d.textDoc(T0 + 1, 'live after reopen'));
    const [gone, kept] = (await d.f.transcript(ALICE)).map((r) => r.messageRef);
    await d.attach(gone, 'expired'); await d.attach(kept, 'live');
    fault.reject = ({ id }) => id === thumbRecordId(gone);
    d.f.h.clock.now += sweepIntervalMs;
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual(d.records(gone).map((r) => r?.marker ?? r), [null, 'expired']);
    fault.reject = () => false;
    reopened = await d.relaunch();
    const observed = observeSweeps(reopened);
    assert.deepEqual(journal(reopened), { format: cleanupFormat, messages: [gone] }, 'reopened encrypted journal');
    assert.equal(await reopened.service.sweepNow(), 0, 'cleanup-only recovery does not count new tombstones');
    assert.deepEqual(observed, [[]]);
    assert.deepEqual(reopened.records(gone), [null, null]);
    assert.deepEqual(reopened.records(kept).map((r) => r?.marker), ['live', 'live']);
    assert.deepEqual(slots(reopened).find((m) => m.id === `${alice}:${T0}`), { id: `${alice}:${T0}` });
    assert.equal(index(reopened.f).includes('quokka'), false);
    assert.deepEqual(await texts(reopened), ['live after reopen']);
    assert.equal((await reopened.row(ALICE)).unreadCount, 1);
    assert.deepEqual(journal(reopened).messages, []);
  } finally { await (reopened ?? d).cleanup(); }
});

test('MSGR-11.133 recovery: journal acknowledgement failure', { timeout: 60_000 }, async () => {
  const fault = cleanupFault(), d = await disappearingFixture(undefined, fault.wrap);
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'quokka acknowledgement', { expireTimerSeconds: 60 }), d.textDoc(T0 + 1, 'kept'));
    const [gone, kept] = (await d.f.transcript(ALICE)).map((r) => r.messageRef), observed = observeSweeps(d);
    await d.attach(gone, 'expired'); await d.attach(kept, 'live');
    fault.reject = ({ id, value }) => id === cleanupRecordId && value.messages.length === 0;
    d.f.h.clock.now += sweepIntervalMs;
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual(d.records(gone), [null, null], 'both purges landed before acknowledgement failed');
    assert.deepEqual(slots(d).find((m) => m.id === `${alice}:${T0}`), { id: `${alice}:${T0}` });
    assert.equal(index(d.f).includes('quokka'), false);
    assert.deepEqual(journal(d).messages, [gone]);
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual(observed[1], []);
    assert.equal(fault.failed.length, 2);
    assert.equal((await d.row(ALICE)).unreadCount, 1, 'acknowledgement retries never subtract unread twice');
    fault.reject = () => false;
    const attempts = fault.attempts.length;
    assert.equal(await d.service.sweepNow(), 0);
    assert.deepEqual(fault.attempts.slice(attempts).map((w) => w.id), [cleanupRecordId], 'already-null records need no rewrite');
    assert.deepEqual(journal(d).messages, []);
    assert.deepEqual(d.records(kept).map((r) => r?.marker), ['live', 'live']);
    assert.deepEqual(await texts(d), ['kept']);
  } finally { await d.cleanup(); }
});

test('MSGR-11.133 recovery: journal persistence failure prevents tombstoning', { timeout: 60_000 }, async () => {
  const fault = cleanupFault(), d = await disappearingFixture(undefined, fault.wrap);
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'quokka not yet purged', { expireTimerSeconds: 60 }));
    const ref = (await d.f.transcript(ALICE))[0].messageRef;
    await d.attach(ref, 'waiting');
    const before = [history(d.f), index(d.f), d.f.h.chats.activity('conv-alice')], writes = d.f.h.puts.length;
    fault.reject = ({ id }) => id === cleanupRecordId;
    d.f.h.clock.now += sweepIntervalMs;
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual([history(d.f), index(d.f), d.f.h.chats.activity('conv-alice')], before);
    assert.equal(d.f.h.puts.length, writes, 'no destructive writer ran');
    assert.equal(journal(d), undefined);
    assert.deepEqual(d.records(ref).map((r) => r?.marker), ['waiting', 'waiting']);
    assert.deepEqual(await texts(d), [], 'read-time expiry still hides it');
    fault.reject = () => false;
    assert.equal(await d.service.sweepNow(), 1);
    assert.deepEqual(d.records(ref), [null, null]);
    assert.deepEqual(journal(d).messages, []);
  } finally { await d.cleanup(); }
});

test('MSGR-11.133 recovery: malformed cleanup state refuses without overwriting history or the journal', { timeout: 60_000 }, async () => {
  const fault = cleanupFault(), d = await disappearingFixture(undefined, fault.wrap);
  try {
    await d.fromAlice(d.textDoc(d.f.h.clock.now, 'quokka malformed journal', { expireTimerSeconds: 60 }));
    const ref = (await d.f.transcript(ALICE))[0].messageRef;
    await d.attach(ref, 'waiting');
    d.f.h.clock.now += sweepIntervalMs;
    const before = [history(d.f), index(d.f)], writes = d.f.h.puts.length;
    for (const bad of [null, {}, { format: 'msgr-disappearing-cleanup/2', messages: [ref] },
      { format: cleanupFormat, messages: ['not-a-ref'] }, { format: cleanupFormat, messages: [ref, ref] },
      { format: cleanupFormat, messages: [ref], content: 'refused' },
      { format: cleanupFormat, messages: Array.from({ length: maxCleanupMessages + 1 }, (_, i) => i.toString(16).padStart(32, '0')) }]) {
      await d.f.h.store().put(cleanupNamespace, cleanupRecordId, bad);
      const attempts = fault.attempts.length;
      await assert.rejects(d.service.sweepNow(), /timer refused/);
      assert.deepEqual(journal(d), bad, 'invalid recovery state is never overwritten');
      assert.equal(fault.attempts.length, attempts);
      assert.equal(d.f.h.puts.length, writes);
      assert.deepEqual([history(d.f), index(d.f)], before);
      assert.deepEqual(d.records(ref).map((r) => r?.marker), ['waiting', 'waiting']);
    }
  } finally { await d.cleanup(); }
});

test('MSGR-11.133 unread: outgoing and already-read expiry do not count, and cleanup retries preserve newer activity and mentions', { timeout: 60_000 }, async () => {
  const fault = cleanupFault(), d = await disappearingFixture(undefined, fault.wrap);
  try {
    const ref = await d.f.ref(ALICE);
    await d.call('chats.setTimer', { ref, seconds: 30 });
    d.f.h.clock.now++;
    const sent = await d.f.call('messages.send', { ref, text: 'outgoing expiry', quoteRef: '' });
    await d.f.settled('outgoing expiring send');
    assert.equal(sent.sent, true);
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0 - 100, 'read expiry', { expireTimerSeconds: 60 }),
      // The codec reads expireTimerSeconds 0 as absent (the chat's 30 s timer would apply), so the live control carries a day.
      d.textDoc(T0 + 1, 'unread expiry', { expireTimerSeconds: 60 }), d.textDoc(T0 + 2, 'live unread', { expireTimerSeconds: 86_400 }));
    const gone = messageRef('conv-alice', `${alice}:${T0 + 1}`);
    await d.attach(gone, 'unread');
    const before = { ...d.f.h.chats.activity('conv-alice'), unreadCount: 2, mentioned: true };
    await d.f.h.chats.recordConversationActivity('conv-alice', before);
    fault.reject = ({ id }) => id === attachmentRecordId(gone);
    d.f.h.clock.now += sweepIntervalMs;
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), { ...before, unreadCount: 1 });
    assert.deepEqual(slots(d).filter((m) => Object.keys(m).length === 1).map((m) => messageRef('conv-alice', m.id)).sort(),
      [sent.messageRef, messageRef('conv-alice', `${alice}:${T0 - 100}`), gone].sort());
    assert.deepEqual(await texts(d), [systemRowText(30), 'live unread']);
    assert.deepEqual((await d.row(ALICE)).mentioned, true);
    await d.fromAlice(d.textDoc(d.f.h.clock.now, 'new unread'));
    const next = d.f.h.chats.activity('conv-alice');
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), next);
    fault.reject = () => false;
    assert.equal(await d.service.sweepNow(), 0);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), next);
    assert.deepEqual([(await d.row(ALICE)).unreadCount, (await d.row(ALICE)).mentioned], [2, true]);
  } finally { await d.cleanup(); }
});

test('MSGR-11.133 recovery: retained refs merge with later expirations and clear the final unread mention once', { timeout: 60_000 }, async () => {
  const fault = cleanupFault(), d = await disappearingFixture(undefined, fault.wrap);
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'first expiry', { expireTimerSeconds: 60 }));
    const first = (await d.f.transcript(ALICE))[0].messageRef;
    await d.attach(first, 'first');
    fault.reject = ({ id }) => id === attachmentRecordId(first);
    d.f.h.clock.now += sweepIntervalMs;
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    await d.fromAlice(d.textDoc(d.f.h.clock.now, 'second expiry', { expireTimerSeconds: 30 }));
    const second = (await d.f.transcript(ALICE))[0].messageRef;
    await d.attach(second, 'second');
    const before = { ...d.f.h.chats.activity('conv-alice'), mentioned: true };
    await d.f.h.chats.recordConversationActivity('conv-alice', before);
    d.f.h.clock.now += 30_000;
    const observed = observeSweeps(d);
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual(observed[0], [{ conversationId: 'conv-alice', messageRef: second, incomingRank: 0 }]);
    assert.deepEqual(journal(d).messages, [first, second], 'retain old work BEFORE the new tombstone');
    assert.deepEqual(slots(d).map((m) => Object.keys(m)), [['id'], ['id']]);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), { ...before, unreadCount: 0, mentioned: false });
    assert.deepEqual([(await d.row(ALICE)).unreadCount, (await d.row(ALICE)).mentioned], [0, false]);
    fault.reject = () => false;
    assert.equal(await d.service.sweepNow(), 0);
    assert.deepEqual(observed[1], []);
    assert.deepEqual([d.records(first), d.records(second)], [[null, null], [null, null]]);
    assert.deepEqual(journal(d).messages, []);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), { ...before, unreadCount: 0, mentioned: false });
  } finally { await d.cleanup(); }
});

for (const room of [0, 1]) test(`MSGR-11.133 capacity: retained journal with ${room} free slots makes bounded progress`, { timeout: 60_000 }, async () => {
  const fault = cleanupFault(), d = await disappearingFixture(undefined, fault.wrap);
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'quokka first later expiry', { expireTimerSeconds: 60 }),
      d.textDoc(T0 + 1, 'quokka second later expiry', { expireTimerSeconds: 60 }), d.textDoc(T0 + 2, 'live control'));
    const [first, second, kept] = (await d.f.transcript(ALICE)).map((r) => r.messageRef);
    const pending = Array.from({ length: maxCleanupMessages - room }, (_, i) => i.toString(16).padStart(32, '0'));
    assert.ok(!pending.includes(first) && !pending.includes(second));
    const oldest = pending[0], last = pending.at(-1);
    await d.attach(oldest, 'old first'); await d.attach(last, 'old last');
    await d.attach(first, 'first'); await d.attach(second, 'second'); await d.attach(kept, 'live');
    await d.f.h.store().put(cleanupNamespace, cleanupRecordId, { format: cleanupFormat, messages: pending });
    const before = { ...d.f.h.chats.activity('conv-alice'), mentioned: true };
    await d.f.h.chats.recordConversationActivity('conv-alice', before);
    const observed = observeSweeps(d);
    fault.reject = ({ id }) => id === thumbRecordId(last);
    d.f.h.clock.now += sweepIntervalMs;
    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/, 'capacity must not prevent reaching retained cleanup');
    assert.deepEqual(observed[0].map((m) => m.messageRef), room === 0 ? [] : [first], 'admit only what fits');
    assert.deepEqual(journal(d).messages, room === 0 ? pending : [...pending, first], 'no eviction or oversized journal');
    assert.deepEqual(d.records(oldest), [null, null], 'retained cleanup ran before the controlled late failure');
    assert.deepEqual(d.records(last).map((r) => r?.marker ?? r), [null, 'old last']);
    const after = { ...before, unreadCount: before.unreadCount - room };
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), after);
    assert.deepEqual(slots(d).map((m) => Object.keys(m).length === 1), [room === 1, false, false]);
    assert.deepEqual(d.records(second).map((r) => r?.marker), ['second', 'second'], 'unselected history retains its cleanup refs');

    await assert.rejects(d.service.sweepNow(), /injected cleanup write failure/);
    assert.deepEqual(observed[1], [], 'a full journal reserves the sweep for retained work');
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), after, 'no repeated unread subtraction');
    fault.reject = () => false;
    assert.equal(await d.service.sweepNow(), 0, 'drains the full journal without admitting more tombstones');
    assert.deepEqual(observed[2], []);
    assert.deepEqual(journal(d).messages, []);
    assert.deepEqual(d.records(last), [null, null]);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), after);

    assert.equal(await d.service.sweepNow(), 2 - room, 'the next bounded sweep admits the remaining expirations');
    assert.deepEqual([d.records(first), d.records(second)], [[null, null], [null, null]]);
    assert.deepEqual(slots(d).map((m) => Object.keys(m).length === 1), [true, true, false]);
    assert.equal(index(d.f).includes('quokka'), false);
    assert.deepEqual(await texts(d), ['live control']);
    assert.deepEqual(d.records(kept).map((r) => r?.marker), ['live', 'live']);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), { ...before, unreadCount: 1 });
    assert.deepEqual([(await d.row(ALICE)).unreadCount, (await d.row(ALICE)).mentioned], [1, true]);
    assert.ok(fault.attempts.filter((w) => w.id === cleanupRecordId).every((w) => w.value.messages.length <= maxCleanupMessages));
    const attempts = fault.attempts.length, writes = d.f.h.puts.length;
    assert.equal(await d.service.sweepNow(), 0);
    assert.deepEqual([fault.attempts.length, d.f.h.puts.length], [attempts, writes]);
  } finally { await d.cleanup(); }
});

test('MSGR-11.133 capacity: 100001 simultaneous expirations finish across bounded production sweeps', { timeout: 180_000 }, async () => {
  const fault = cleanupFault(), d = await disappearingFixture(undefined, fault.wrap);
  try {
    const count = maxCleanupMessages + 1, T0 = d.f.h.clock.now;
    const batch = Array.from({ length: count }, (_, i) => ({ conversationId: 'conv-alice', id: `capacity-${i}`,
      at: T0 - count + i, outgoing: false, text: 'capacityquokka', expiresAt: T0 }));
    batch.push({ conversationId: 'conv-alice', id: 'capacity-live', at: T0, outgoing: false, text: 'capacityquokka live', expiresAt: null });
    for (let i = 0; i < batch.length; i += maxBatch) {
      const part = batch.slice(i, i + maxBatch);
      assert.equal(await d.f.h.search.recordMessageHistory(part), part.length, 'seed only through the production writer');
    }
    const before = { at: T0, unreadCount: batch.length, mentioned: true };
    await d.f.h.chats.recordConversationActivity('conv-alice', before);
    const refs = [0, maxCleanupMessages - 1, count - 1, count].map((i) => messageRef('conv-alice', batch[i].id));
    for (const ref of refs) await d.attach(ref, ref === refs[3] ? 'live' : 'expired');
    const observed = observeSweeps(d), store = d.f.h.store();
    const n = store.get(searchNamespace, manifestRecordId).conversations.findIndex((c) => c.id === 'conv-alice');
    const locator = (i) => `${batch[i].at.toString(36).padStart(11, '0')}.${n}.${Math.floor(i / segmentSize)}.${i % segmentSize}`;
    const postings = () => new Map(store.get(searchNamespace, indexRecordId(shardOf('capacityquokka'))).postings).get('capacityquokka');
    assert.equal(await d.service.sweepNow(), maxCleanupMessages, 'the first batch fits instead of refusing the entire expiration set');
    assert.equal(observed[0].length, maxCleanupMessages);
    assert.deepEqual([observed[0][0].incomingRank, observed[0].at(-1).incomingRank], [count, 2]);
    assert.deepEqual(slots(d), batch.map(({ conversationId: _id, ...m }, i) => i < maxCleanupMessages ? { id: m.id } : m));
    assert.equal(postings(), [locator(count - 1), locator(count)].join(' '), 'only deferred expiry and live postings remain');
    assert.deepEqual(refs.slice(0, 3).map((ref) => d.records(ref).map((r) => r?.marker ?? r)), [[null, null], [null, null], ['expired', 'expired']]);
    assert.deepEqual(journal(d).messages, []);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), { ...before, unreadCount: 2 });
    assert.deepEqual(await texts(d), ['capacityquokka live'], 'deferred expiry is hidden at read time');

    assert.equal(await d.service.sweepNow(), 1);
    assert.deepEqual(observed[1], [{ conversationId: 'conv-alice', messageRef: refs[2], incomingRank: 1 }]);
    assert.deepEqual(slots(d), batch.map(({ conversationId: _id, ...m }, i) => i < count ? { id: m.id } : m));
    assert.equal(postings(), locator(count));
    assert.deepEqual(refs.slice(0, 3).map((ref) => d.records(ref)), [[null, null], [null, null], [null, null]]);
    assert.deepEqual(d.records(refs[3]).map((r) => r?.marker), ['live', 'live']);
    assert.deepEqual(d.f.h.chats.activity('conv-alice'), { ...before, unreadCount: 1 });
    assert.deepEqual([(await d.row(ALICE)).unreadCount, (await d.row(ALICE)).mentioned], [1, true]);
    assert.deepEqual(fault.attempts.filter((w) => w.id === cleanupRecordId).map((w) => w.value.messages.length), [maxCleanupMessages, 0, 1, 0]);
    const attempts = fault.attempts.length, writes = d.f.h.puts.length;
    assert.equal(await d.service.sweepNow(), 0);
    assert.deepEqual([fault.attempts.length, d.f.h.puts.length], [attempts, writes], 'completed batches leave no retry writes');
  } finally { await d.cleanup(); }
});

test('AC1 while running: the scheduler\'s own tick removes an expired message from the history, the search index and the transcript', async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now, secret = 'quokka-expiring-running';
    await d.fromAlice(d.textDoc(T0, secret, { expireTimerSeconds: 60 }), d.textDoc(T0 + 1, 'kept words'));
    assert.deepEqual(await texts(d), [secret, 'kept words']);
    assert.ok(history(d.f).includes(secret) && index(d.f).includes('quokka'), 'stored and indexed before expiry');
    const ref = (await d.f.transcript(ALICE))[0].messageRef;
    const before = await d.f.call('messages.open', { chatRef: await d.f.ref(ALICE), messageRef: '' });
    assert.ok(await d.advance(sweepIntervalMs) >= 1, 'the per-minute interval fired its own callback');
    assert.deepEqual(await texts(d), ['kept words']);
    const after = await d.f.call('messages.open', { chatRef: await d.f.ref(ALICE), messageRef: '' });
    assert.notEqual(after.revision, before.revision, 'the transcript revision moved, so the renderer repaints');
    assert.equal(history(d.f).includes(secret), false, 'the history slot is a tombstone');
    assert.equal(index(d.f).includes('quokka'), false, 'its postings are gone');
    assert.equal((await d.f.call('search.run', { text: 'quokka', chatRef: '' })).count, 0);
    assert.deepEqual(await scanForSecrets(d.f.h.linked.s.dir, [secret]), [], 'nothing plaintext anywhere in the data directory');
    assert.equal(ref.length, 32);
  } finally { await d.cleanup(); }
});

test('AC1 boundary: a message one millisecond before its expiry survives the tick (positive control)', async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now;
    // Received at the scheduler's start, so its expiry (90 s) falls between the 60 s and the 120 s ticks.
    await d.fromAlice(d.textDoc(T0, 'still here', { expireTimerSeconds: 90 }));
    assert.equal(await d.advance(90_000 - 1), 1, 'the 60 s tick ran');
    assert.deepEqual(await texts(d), ['still here']);
    assert.ok(history(d.f).includes('still here'));
    await d.advance(1);
    assert.equal(history(d.f).includes('still here'), true, 'excluded at read time, but no tick was due yet');
    assert.deepEqual(await texts(d), []);
    await d.advance(sweepIntervalMs);
    assert.equal(history(d.f).includes('still here'), false, 'the next tick removed it');
  } finally { await d.cleanup(); }
});

test('MSGR-11.133 expiry basis: sender countdown starts on send and timer changes leave its expiry intact', { timeout: 60_000 }, async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE);
    await d.call('chats.setTimer', { ref, seconds: 30 });
    d.f.h.clock.now += 1000;
    const sentAt = d.f.h.clock.now;
    const sent = await d.f.call('messages.send', { ref, text: 'sender clock', quoteRef: '' });
    await d.f.settled('sender timer send');
    assert.equal(sent.sent, true);
    const stored = () => slots(d).find((m) => messageRef('conv-alice', m.id) === sent.messageRef);
    const original = stored();
    assert.deepEqual([original.at, original.expiresAt, original.outgoing], [sentAt, sentAt + 30_000, true]);
    await d.call('chats.setTimer', { ref, seconds: 300 });
    await d.f.settled('sender timer changed');
    assert.deepEqual(stored(), original, 'a longer timer never rewrites existing expiry');
    await d.advance(29_999);
    assert.ok((await texts(d)).includes('sender clock'), 'visible one millisecond before send-based expiry');
    await d.advance(1);
    assert.equal((await texts(d)).includes('sender clock'), false, 'hidden exactly at send-based expiry');
    assert.deepEqual(stored(), original, 'read-time expiry did not itself perform storage cleanup');
    assert.equal(await d.service.sweepNow(), 1);
    assert.deepEqual(stored(), { id: original.id });
  } finally { await d.cleanup(); }
});

test('MSGR-11.133 expiry basis: recipient countdown starts on receipt and reading never restarts it', { timeout: 60_000 }, async () => {
  const d = await disappearingFixture();
  try {
    const receivedAt = d.f.h.clock.now, messageAt = receivedAt - HOUR;
    await d.fromAlice(d.textDoc(messageAt, 'recipient clock', { expireTimerSeconds: 60 }));
    const stored = () => slots(d).find((m) => m.id === `${alice}:${messageAt}`);
    const original = stored();
    assert.deepEqual([original.at, original.expiresAt, original.outgoing], [messageAt, receivedAt + 60_000, false]);
    assert.deepEqual(await texts(d), ['recipient clock'], 'old sender timestamp cannot expire a just-received message');
    await d.advance(10_000);
    assert.deepEqual(await d.f.call('messages.read', { chatRef: await d.f.ref(ALICE) }), { schemaVersion: 1, done: true });
    await d.f.settled('recipient message read');
    assert.deepEqual(stored(), original, 'read changes no expiry field');
    await d.advance(49_999);
    assert.deepEqual(await texts(d), ['recipient clock']);
    await d.advance(1);
    assert.deepEqual(await texts(d), [], 'expires at receipt + timer, even though read later');
    assert.deepEqual(stored(), { id: original.id }, 'the 60-second scheduler also tombstoned it');
  } finally { await d.cleanup(); }
});

test('MSGR-11.133 explicit stop: advancing time filters expired reads without performing storage cleanup', { timeout: 60_000 }, async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'stopped scheduler', { expireTimerSeconds: 60 }));
    const ref = (await d.f.transcript(ALICE))[0].messageRef;
    await d.attach(ref, 'still stored');
    const before = [history(d.f), index(d.f), d.f.h.chats.activity('conv-alice')];
    d.service.stop(); d.service.stop();
    assert.equal(await d.advance(2 * HOUR), 0, 'explicit stop cancelled the interval');
    assert.deepEqual(await texts(d), [], 'read-time expiry is independent of the scheduler');
    assert.deepEqual([history(d.f), index(d.f), d.f.h.chats.activity('conv-alice')], before);
    assert.deepEqual(d.records(ref).map((r) => r?.marker), ['still stored', 'still stored']);
    assert.equal(journal(d), undefined, 'no cleanup was started');
    assert.equal(await d.service.sweepNow(), 1, 'an explicit sweep still works after scheduler stop');
    assert.deepEqual(d.records(ref), [null, null]);
  } finally { await d.cleanup(); }
});

test('AC1 attachments: the sweep nulls the expired message\'s sealed attachment pointer and thumbnail, never another message\'s', async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'photo caption', { expireTimerSeconds: 60 }), d.textDoc(T0 + 1, 'control'));
    const [gone, kept] = (await d.f.transcript(ALICE)).map((r) => r.messageRef);
    await d.attach(gone, 'gone'); await d.attach(kept, 'kept');
    await d.advance(sweepIntervalMs);
    assert.deepEqual(d.records(gone), [null, null], 'pointer (the only key to the ciphertext) and thumbnail tombstoned');
    assert.deepEqual(d.records(kept).map((r) => r?.marker), ['kept', 'kept'], 'the live message keeps both');
  } finally { await d.cleanup(); }
});

test('AC1 search entries: a re-delivered copy of an expired message is never stored or indexed again', async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now, doc = d.textDoc(T0, 'wombat once', { expireTimerSeconds: 60 });
    await d.fromAlice(doc);
    await d.advance(sweepIntervalMs);
    await d.fromAlice(doc);
    assert.equal(history(d.f).includes('wombat'), false);
    assert.equal(index(d.f).includes('wombat'), false);
    assert.deepEqual(await texts(d), []);
  } finally { await d.cleanup(); }
});

test('AC1 quotes: a reply quoting an expired original shows it unavailable and no answer carries its text', async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now, secret = 'canary-quoted-expired';
    await d.fromAlice(d.textDoc(T0, secret, { expireTimerSeconds: 60 }),
      d.textDoc(T0 + 1, 'about that', { quote: { timestamp: T0, authorAci: alice, text: secret } }));
    await d.advance(sweepIntervalMs);
    const rows = await d.f.transcript(ALICE);
    assert.deepEqual(rows.map((r) => [r.text, r.quoteState, r.quoteText]), [['about that', 'unavailable', '']]);
    assert.equal(d.f.responses.some((r) => r.includes(secret)), false, 'no IPC answer carried the original\'s text');
    assert.equal(history(d.f).includes(secret), false);
  } finally { await d.cleanup(); }
});

test('AC1 notifications: the chat\'s unread badge loses exactly the expired messages (the only notification surface desktop has)', async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'short-lived', { expireTimerSeconds: 60 }), d.textDoc(T0 + 1, 'long-lived', { expireTimerSeconds: 86400 }));
    assert.equal((await d.row(ALICE)).unreadCount, 2);
    await d.advance(sweepIntervalMs);
    assert.equal((await d.row(ALICE)).unreadCount, 1, 'the live unread message still counts (positive control)');
    await d.advance(86400_000);
    const row = await d.row(ALICE);
    assert.deepEqual([row.unreadCount, row.mentioned], [0, false], 'nothing unread is left');
  } finally { await d.cleanup(); }
});

test('AC1 BEFORE DISPLAY ON NEXT LAUNCH: the launch sweep purges a message that expired while closed before any transcript is opened', async () => {
  const d = await disappearingFixture();
  let d2 = null;
  try {
    const T0 = d.f.h.clock.now, secret = 'canary-expired-while-closed';
    await d.fromAlice(d.textDoc(T0, secret, { expireTimerSeconds: 60 }));
    const ref = (await d.f.transcript(ALICE))[0].messageRef;
    await d.attach(ref, 'launch');
    d.f.h.clock.now += 2 * HOUR;
    d2 = await d.relaunch();
    // main.ts awaits this before the link flow (so before the workspace or any transcript can be shown): see the source pin below.
    assert.equal(await d2.service.sweepNow(), 1);
    assert.equal(history(d2.f).includes(secret), false, 'the record is gone before anything was listed');
    assert.deepEqual(d2.records(ref), [null, null]);
    assert.equal((await d2.row(ALICE)).unreadCount, 0);
    assert.deepEqual(await texts(d2), []);
    assert.deepEqual(await scanForSecrets(d2.f.h.linked.s.dir, [secret]), []);
  } finally { await (d2 ?? d).cleanup(); }
});

test('AC1 main.ts: the launch sweep is awaited after the store opened and before the link flow is created; the interval is the module\'s scheduler', async () => {
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  const compose = main.slice(main.indexOf('export async function composeLink'), main.indexOf('// Unlinking (MSGR-12.9-DESKTOP)'));
  const opened = compose.indexOf('openStore = opened.store'), swept = compose.indexOf('await disappearing.sweepNow()'), flow = compose.indexOf('link = createLinkFlow(');
  assert.ok(opened > 0 && swept > opened && flow > swept, 'store open -> launch sweep -> link flow');
  assert.match(main, /disappearing\.start\(\(fn, ms\) => \{ const t = setInterval\(fn, ms\); t\.unref\(\);/);
  assert.equal(main.includes('pruneExpired'), false, 'no second, bare sweep');
});

test('AC2 changing the chat timer: applied here, ONE phone-decrypted timerUpdate, ONE system row; the same timer again sends nothing', async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE);
    assert.deepEqual(await d.call('chats.timer', { ref }), { schemaVersion: 1, found: true, seconds: 3600, label: '1 hour', settable: true, defaultSeconds: (await d.call('chats.timer', { ref: '' })).defaultSeconds,
      presets: timerPresets.join(' '), presetLabels: timerPresets.map(timerLabel).join('\n') });
    d.f.h.clock.now += 1000;
    const at = d.f.h.clock.now;
    // MSGR-11.109-DESKTOP: the answer carries the exact sentence the system row shows (disappearing.ts systemRowText).
    assert.deepEqual(await d.call('chats.setTimer', { ref, seconds: 300 }), { schemaVersion: 1, done: true, announcement: systemRowText(300) });
    await d.f.settled('timer synced');
    const docs = timerUpdates(await d.phoneGets());
    assert.deepEqual(docs, [{ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: at, content: { v: 1, kind: 'timerUpdate', timestamp: at, expireTimerSeconds: 300 } }]);
    assert.equal((await d.call('chats.timer', { ref })).seconds, 300);
    const rows = await d.f.transcript(ALICE);
    assert.deepEqual(rows.map((r) => [r.kind, r.text, r.quotable, r.editable, r.reactable]), [['system', systemRowText(300), false, false, false]]);
    assert.equal(systemRowText(300), 'Disappearing messages set to 5 minutes');
    assert.deepEqual(await d.call('chats.setTimer', { ref, seconds: 300 }), { schemaVersion: 1, done: true, announcement: systemRowText(300) });
    await d.f.settled('no-op');
    assert.deepEqual(timerUpdates(await d.phoneGets()), [], 'unchanged: nothing sent');
    assert.equal((await d.f.transcript(ALICE)).length, 1, 'and no second row');
  } finally { await d.cleanup(); }
});

test('AC2 the phone\'s echo of the same change, a replay and an OLDER change add no row and keep the converged timer; a relaunch agrees', async () => {
  const d = await disappearingFixture();
  let d2 = null;
  try {
    const ref = await d.f.ref(ALICE), at = d.f.h.clock.now + 5000;
    d.f.h.clock.now = at;
    await d.call('chats.setTimer', { ref, seconds: 30 });
    await d.f.settled('set');
    const [sent] = timerUpdates(await d.phoneGets());
    await d.f.h.phoneSends([sent]);
    await d.f.h.phoneSends([{ ...sent, timestamp: at - 2000, content: { ...sent.content, timestamp: at - 2000, expireTimerSeconds: 604800 } }]);
    assert.equal((await d.call('chats.timer', { ref })).seconds, 30, 'the older change lost (last writer wins)');
    const rows = await d.f.transcript(ALICE);
    assert.deepEqual(rows.map((r) => r.text), [systemRowText(30)]);
    assert.deepEqual(readAccountState(d.f.h.store()).versions[`timer:${alice}`], [at, '30']);
    // A newer phone change converges here with its own single row.
    await d.f.h.phoneSends([{ ...sent, timestamp: at + 1000, content: { ...sent.content, timestamp: at + 1000, expireTimerSeconds: 86400 } }]);
    assert.deepEqual((await d.f.transcript(ALICE)).map((r) => r.text), [systemRowText(30), systemRowText(86400)]);
    const before = JSON.stringify(await d.f.transcript(ALICE));
    d2 = await d.relaunch();
    assert.equal(JSON.stringify(await d2.f.transcript(ALICE)), before, 'byte-identical rows across a relaunch');
    assert.equal((await d2.call('chats.timer', { ref })).seconds, 86400);
    assert.ok(history(d2.f).includes(systemTimerId(at, 30)));
  } finally { await (d2 ?? d).cleanup(); }
});

test('AC2 no timer change extends or rewrites expired content: an existing message keeps the expiry it arrived with', async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now, ref = await d.f.ref(ALICE);
    await d.fromAlice(d.textDoc(T0, 'under the old timer', { expireTimerSeconds: 60 }));
    const before = history(d.f);
    await d.call('chats.setTimer', { ref, seconds: 2419200 });
    await d.f.settled('longer timer');
    assert.equal(history(d.f).replace(/,\{"id":"system-timer:[^}]*\}/, ''), before, 'the stored message (and its expiresAt) unchanged; only the system row was added');
    await d.advance(sweepIntervalMs);
    assert.deepEqual((await d.f.transcript(ALICE)).map((r) => r.kind), ['system'], 'it still expired on its own timer');
  } finally { await d.cleanup(); }
});

test('AC2 refusals: a non-preset, a forged or malformed ref refuse whole with nothing written or sent; a group is not settable here', async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE), group = await d.f.ref('Book club');
    const puts = d.f.h.puts.length, sends = d.f.h.requests.length;
    for (const payload of [{ ref, seconds: 61 }, { ref, seconds: -1 }, { ref, seconds: 1.5 }, { ref: 'x'.repeat(32), seconds: 30 }, { ref: '', seconds: 30 }]) {
      await assert.rejects(d.call('chats.setTimer', payload), /capability refused/, JSON.stringify(payload));
    }
    await assert.rejects(d.call('settings.setDefaultTimer', { seconds: 7 }), /capability refused/);
    assert.deepEqual(await d.call('chats.setTimer', { ref: 'f'.repeat(32), seconds: 30 }), { schemaVersion: 1, done: false, announcement: '' }, 'a well-formed ref no longer listed');
    assert.equal((await d.call('chats.timer', { ref: group })).settable, false);
    assert.deepEqual(await d.call('chats.setTimer', { ref: group, seconds: 30 }), { schemaVersion: 1, done: false, announcement: '' });
    await d.f.settled('refusals');
    assert.deepEqual([d.f.h.puts.length, d.f.h.requests.length], [puts, sends], 'nothing written, nothing sent');
  } finally { await d.cleanup(); }
});

test('AC2 the default timer: ONE phone-decrypted privacySync with the other three switches unchanged; a NEW chat inherits it, an existing chat keeps its own', async () => {
  const d = await disappearingFixture();
  try {
    const alices = await d.f.ref(ALICE), before = await d.call('chats.timer', { ref: '' });
    const target = before.defaultSeconds === 86400 ? 604800 : 86400, settings = readApplied(d.f.h.store()).settings;
    assert.ok(timerPresets.includes(target));
    d.f.h.clock.now += 1000;
    assert.deepEqual(await d.call('settings.setDefaultTimer', { seconds: target }), { schemaVersion: 1, done: true, announcement: `New chats: ${timerLabel(target)}` });
    await d.f.settled('default synced');
    const privacy = (await d.phoneGets()).filter((x) => x.kind === 'privacySync');
    assert.equal(privacy.length, 1);
    assert.deepEqual(privacy[0], { v: 1, kind: 'privacySync', timestamp: d.f.h.clock.now, readReceipts: settings.readReceipts, typingIndicators: settings.typingIndicators,
      linkPreviews: settings.linkPreviews, defaultTimerSeconds: target });
    assert.deepEqual(await d.call('chats.timer', { ref: '' }), { schemaVersion: 1, found: false, seconds: 0, label: timerLabel(target), settable: true, defaultSeconds: target,
      presets: timerPresets.join(' '), presetLabels: timerPresets.map(timerLabel).join('\n') });
    assert.equal((await d.call('chats.timer', { ref: alices })).seconds, 3600, 'the existing chat keeps its own timer');
    assert.deepEqual((await d.f.transcript(ALICE)).filter((r) => r.kind === 'system'), [], 'a default change writes no system row');
    // New message to a contact with no thread yet: the new chat inherits the default.
    const s = await d.f.call('chats.status'), rows = new Set();
    for (let i = 0; i < s.rows; i++) rows.add((await d.f.call('chats.list', { index: i })).ref);
    let started = null;
    for (let index = 0; index < s.contacts && started === null; index++) {
      const c = await d.f.call('chats.contact', { index }), r = await d.f.call('chats.start', { ref: c.ref });
      if (r.started && !rows.has(r.ref)) started = r.ref;
    }
    assert.ok(started, 'the vector offers a contact without a thread');
    assert.equal((await d.call('chats.timer', { ref: started })).seconds, target);
    // A later default change does not move the chat already started.
    d.f.h.clock.now += 1000;
    await d.call('settings.setDefaultTimer', { seconds: 0 });
    await d.f.settled('default off');
    assert.equal((await d.call('chats.timer', { ref: started })).seconds, target);
  } finally { await d.cleanup(); }
});

test('AC2 offline: a timer change is applied at once, retained, and sent exactly once on reconnect', async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE);
    d.f.h.disconnect();
    assert.deepEqual(await d.call('chats.setTimer', { ref, seconds: 28800 }), { schemaVersion: 1, done: true, announcement: systemRowText(28800) });
    await d.f.settled('offline change');
    assert.equal((await d.call('chats.timer', { ref })).seconds, 28800);
    assert.deepEqual(timerUpdates(await d.phoneGets()), []);
    await d.f.h.reconnect(); await d.f.settled('reconnected');
    assert.deepEqual(timerUpdates(await d.phoneGets()).map((x) => x.content.expireTimerSeconds), [28800]);
    await d.f.h.reconnect(); await d.f.settled('reconnected again');
    assert.deepEqual(timerUpdates(await d.phoneGets()), [], 'never twice');
  } finally { await d.cleanup(); }
});

test('the system row slot reopens under the fail-closed reader and an off-shape one is refused (never read as a message)', async () => {
  const d = await disappearingFixture();
  let d2 = null;
  try {
    await d.call('chats.setTimer', { ref: await d.f.ref(ALICE), seconds: 30 });
    await d.f.settled('row');
    d2 = await d.relaunch();
    assert.deepEqual((await d2.f.transcript(ALICE)).map((r) => r.kind), ['system']);
    const refused = await d2.f.h.search.recordMessageHistory([{ conversationId: 'conv-alice', id: 'x:1', at: 1, outgoing: false, text: 'words', expiresAt: null, system: 30 }]).then(() => 'stored', () => 'refused');
    assert.equal(refused, 'refused', 'a system row never carries text');
    assert.equal(composeDisappearing.length, 1);
  } finally { await (d2 ?? d).cleanup(); }
});
