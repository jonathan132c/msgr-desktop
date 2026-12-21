// MSGR-15.15-DESKTOP review (thread PRRT_kwDOVVY93c7HIM_g): the Calls column polls callHistory.status every second, and each poll runs
// call-history.ts view(). A missed call's messageRef asks search.ts whether its system row is live; that lookup derives (reads and decrypts)
// the chat's whole history. With missed calls in more chats than search.ts's 4-chat derive cache holds, every poll re-derived every chat and
// evicted the OPEN conversation's derive. PRODUCTION parts: call-history.ts createCallHistory, search.ts createMessageSearch and the real
// encrypted device store; the clock and the chat list are the fakes, and the search port is the real search wrapped to count lookups.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatRef } from '../dist/main/chats.js';
import { openDeviceStore } from '../dist/main/device-store.js';
import { createMessageSearch, messageRef } from '../dist/main/search.js';
import { fakeSecretStore } from './fixtures/fake-secret-store.mjs';
import { loadHistory } from './fixtures/calls/history.mjs';

const hex = (i, n) => String(i).repeat(n).slice(0, n);
const aci = (i) => `${hex(i, 8)}-${hex(i, 4)}-4${hex(i, 3)}-8${hex(i, 3)}-${hex(i, 12)}`;
const callIdOf = (i) => `${hex(i, 8)}-aaaa-4bbb-8ccc-${hex(i, 12)}`;

async function rig(t, { tokens = true } = {}) {
  const mod = await loadHistory();
  assert.ok(mod && typeof mod.createCallHistory === 'function', 'dist/main/call-history.js exports createCallHistory');
  const dir = await mkdtemp(join(tmpdir(), 'msgr-call-history-poll-'));
  const opened = await openDeviceStore(dir, fakeSecretStore().store);
  assert.equal(opened.ok, true);
  t.after(async () => { opened.store.close(); await rm(dir, { recursive: true, force: true }); });
  // The real (frozen) store behind a plain wrapper that counts history SEGMENT reads (a derive's cost: every segment of the chat, decrypted);
  // `tokens: false` leaves recordToken out (a store without record tokens), the fallback control.
  const reads = { segments: 0 }, real = opened.store;
  const store = {
    get: (ns, id) => { if (typeof id === 'string' && id.startsWith('search-history-')) reads.segments++; return real.get(ns, id); },
    put: (...args) => real.put(...args),
    ...(tokens ? { recordToken: (ns, id) => real.recordToken(ns, id) } : {}),
  };
  const clock = { now: 1_800_000_000_000 }, sw = { linked: true };
  const search = createMessageSearch({ store: () => store, linked: () => sw.linked, now: () => clock.now });
  // Six direct chats with a missed call each, and a seventh: the conversation open in the window.
  const members = Array.from({ length: 7 }, (_, i) => ({ row: { ref: chatRef(`conv-${i + 1}`), title: `Peer ${i + 1}`, kind: 'direct', pinned: false },
    aci: aci(i + 1), groupId: null, id: `conv-${i + 1}`, timerSeconds: 0 }));
  const chats = { members: () => members, activity: () => null, recordConversationActivity: async () => undefined };
  const counted = { lookups: 0 };
  // search is frozen, so the counting port is a plain copy whose lookups (holds, and holdsMany where it exists) count each call.
  const port = { ...search };
  for (const key of ['holds', 'holdsMany']) if (typeof search[key] === 'function') port[key] = (...args) => { counted.lookups++; return search[key](...args); };
  const history = mod.createCallHistory({ store: () => store, linked: () => sw.linked, now: () => clock.now, chats: () => chats, search: () => port });
  t.after(async () => { await history.settled(); history.release(); search.release?.(); });
  for (let i = 1; i <= 6; i++) history.record({ callId: callIdOf(i), peerAci: aci(i), direction: 'incoming', video: false, outcome: 'missed',
    startedAt: clock.now - i * 1000, connectedAt: null, endedAt: null });
  await history.settled();
  await search.recordMessageHistory([{ conversationId: 'conv-7', id: `${aci(7)}:1`, at: clock.now - 10_000, outgoing: false, text: 'hello', expiresAt: null }]);
  return { mod, opened, search, history, members, counted, reads, clock, sw };
}
const say = (i, n, at) => ({ conversationId: `conv-${i}`, id: `${aci(i)}:${at}`, at, outgoing: false, text: `message ${n}`, expiresAt: null });

test('MSGR-15.15 review: a 1 s poll does no history lookup once each missed row was checked, and never evicts the open chat\'s derive', async (t) => {
  const { search, history, members, counted } = await rig(t);
  const open = members[6].row.ref, token = search.liveToken(open);
  assert.equal(typeof token, 'symbol', 'the open conversation is derived');
  const expected = Array.from({ length: 6 }, (_, i) => messageRef(`conv-${i + 1}`, `system-call:${callIdOf(i + 1)}`));
  const perPoll = [];
  for (let poll = 0; poll < 3; poll++) {
    const before = counted.lookups, view = history.view();
    perPoll.push(counted.lookups - before);
    assert.equal(view.state, 'ready');
    assert.deepEqual(view.rows.map((r) => r.messageRef), expected, 'every missed row opens its live system row');
  }
  assert.ok(perPoll[0] >= 1 && perPoll[0] <= 6, 'the first poll checks each chat at most once');
  assert.deepEqual(perPoll.slice(1), [0, 0], 'later polls derive nothing');
  assert.equal(search.liveToken(open), token, 'the polls never evicted the open conversation\'s cached derive');
});

test('MSGR-15.15 review: a deleted system row reads messageRef \'\' on the next check and stays dead; release() forgets the memo', async (t) => {
  const { search, history, counted, clock } = await rig(t);
  history.view();
  assert.equal(await search.deleteMessage('conv-2', `system-call:${callIdOf(2)}`), true);
  const rows = history.view().rows;
  assert.equal(rows[1].messageRef, '', 'the deleted row no longer opens, on the very next check');
  assert.equal(rows.filter((r) => r.messageRef !== '').length, 5);
  let before = counted.lookups;
  history.view();
  assert.equal(counted.lookups - before, 0, 'no write since: nothing is looked up');
  // A write to the dead row's own chat moves only that chat's stamp: the dead row is never asked again, the live ones are untouched.
  await search.recordMessageHistory([{ conversationId: 'conv-2', id: `${aci(2)}:2`, at: clock.now - 5_000, outgoing: false, text: 'again', expiresAt: null }]);
  before = counted.lookups;
  assert.equal(history.view().rows[1].messageRef, '');
  assert.equal(counted.lookups - before, 0, 'the dead row\'s chat not asked, no other chat changed');
  history.release();
  const after = counted.lookups;
  history.view();
  assert.ok(counted.lookups > after, 'release() forgets the memo');
});

// MSGR-15.15 review round 3 (thread PRRT_kwDOVVY93c7HJs1A): the liveness memo was keyed on search.ts's GLOBAL write generation, which moves after
// every history write to ANY chat (a receipt ack, an incoming message elsewhere), so while messages arrived each poll re-derived (read every segment
// of) every chat with a live missed call. The memo is now keyed on each chat's own change stamp (search.ts chatStamp: the chat's manifest slot and
// its segments' record tokens), so traffic in other chats costs a poll no segment read at all.
test('MSGR-15.15 R3 a write to an UNRELATED chat (a new message, a receipt ack, a delete) makes the next poll read no history segment', async (t) => {
  const { search, history, counted, reads, clock } = await rig(t);
  history.view();
  for (const [step, write] of [
    ['a new message in the open chat', () => search.recordMessageHistory([say(7, 'new', clock.now - 4_000)])],
    ['a receipt acknowledgement', () => search.markSentBatch([{ conversationId: 'conv-7', id: `${aci(7)}:1` }])],
    ['a Delete for me in the open chat', () => search.deleteMessage('conv-7', `${aci(7)}:1`)],
  ]) {
    await write();
    const lookups = counted.lookups, segments = reads.segments, view = history.view();
    assert.equal(view.rows.filter((r) => r.messageRef !== '').length, 6, `${step}: every missed row still opens`);
    assert.equal(counted.lookups - lookups, 0, `${step}: no chat with a missed call is asked again`);
    assert.equal(reads.segments - segments, 0, `${step}: the poll reads no history segment`);
  }
});

test('MSGR-15.15 R3 controls: the chat\'s OWN change re-asks only it (a new message; a delete in an older segment)', async (t) => {
  const { search, history, counted, clock } = await rig(t);
  history.view();
  // A new message in conv-1 moves conv-1's stamp only: ONE lookup, and its row still opens.
  await search.recordMessageHistory([say(1, 'hi', clock.now - 500)]);
  let before = counted.lookups;
  assert.notEqual(history.view().rows[0].messageRef, '');
  assert.equal(counted.lookups - before, 1, 'only the written chat is asked again');
  // conv-3 grows a second segment (the system row stays in segment 0); deleting it rewrites only that OLDER segment.
  await search.recordMessageHistory(Array.from({ length: 300 }, (_, n) => say(3, n, clock.now - 100_000 + n)));
  history.view();
  assert.equal(await search.deleteMessage('conv-3', `system-call:${callIdOf(3)}`), true);
  before = counted.lookups;
  const rows = history.view().rows;
  assert.equal(rows[2].messageRef, '', 'the row deleted from the older segment no longer opens');
  assert.equal(rows.filter((r) => r.messageRef !== '').length, 5);
  assert.equal(counted.lookups - before, 1, 'only the chat whose segment moved is asked');
});

test('MSGR-15.15 R3 control: a store without record tokens re-asks each live row after any history write (the safe fallback)', async (t) => {
  const { search, history, counted, clock } = await rig(t, { tokens: false });
  history.view();
  let before = counted.lookups;
  history.view();
  assert.equal(counted.lookups - before, 0, 'no write: nothing is asked');
  await search.recordMessageHistory([say(7, 'new', clock.now - 4_000)]);
  before = counted.lookups;
  assert.equal(history.view().rows.filter((r) => r.messageRef !== '').length, 6);
  assert.equal(counted.lookups - before, 6, 'each live row\'s chat is asked again');
});
