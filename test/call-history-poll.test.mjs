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

async function rig(t) {
  const mod = await loadHistory();
  assert.ok(mod && typeof mod.createCallHistory === 'function', 'dist/main/call-history.js exports createCallHistory');
  const dir = await mkdtemp(join(tmpdir(), 'msgr-call-history-poll-'));
  const opened = await openDeviceStore(dir, fakeSecretStore().store);
  assert.equal(opened.ok, true);
  t.after(async () => { opened.store.close(); await rm(dir, { recursive: true, force: true }); });
  const clock = { now: 1_800_000_000_000 }, sw = { linked: true };
  const search = createMessageSearch({ store: () => opened.store, linked: () => sw.linked, now: () => clock.now });
  // Six direct chats with a missed call each, and a seventh: the conversation open in the window.
  const members = Array.from({ length: 7 }, (_, i) => ({ row: { ref: chatRef(`conv-${i + 1}`), title: `Peer ${i + 1}`, kind: 'direct', pinned: false },
    aci: aci(i + 1), groupId: null, id: `conv-${i + 1}`, timerSeconds: 0 }));
  const chats = { members: () => members, activity: () => null, recordConversationActivity: async () => undefined };
  const counted = { lookups: 0 };
  // search is frozen, so the counting port is a plain copy whose lookups (holds, and holdsMany where it exists) count each call.
  const port = { ...search };
  for (const key of ['holds', 'holdsMany']) if (typeof search[key] === 'function') port[key] = (...args) => { counted.lookups++; return search[key](...args); };
  const history = mod.createCallHistory({ store: () => opened.store, linked: () => sw.linked, now: () => clock.now, chats: () => chats, search: () => port });
  t.after(async () => { await history.settled(); history.release(); search.release?.(); });
  for (let i = 1; i <= 6; i++) history.record({ callId: callIdOf(i), peerAci: aci(i), direction: 'incoming', video: false, outcome: 'missed',
    startedAt: clock.now - i * 1000, connectedAt: null, endedAt: null });
  await history.settled();
  await search.recordMessageHistory([{ conversationId: 'conv-7', id: `${aci(7)}:1`, at: clock.now - 10_000, outgoing: false, text: 'hello', expiresAt: null }]);
  return { mod, opened, search, history, members, counted, clock, sw };
}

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
  // Another history write moves search's epoch: the live rows are re-checked (one lookup per chat), the dead one never again.
  await search.recordMessageHistory([{ conversationId: 'conv-7', id: `${aci(7)}:2`, at: clock.now - 5_000, outgoing: false, text: 'again', expiresAt: null }]);
  before = counted.lookups;
  assert.equal(history.view().rows[1].messageRef, '');
  assert.equal(counted.lookups - before, 5, 'five live chats re-checked, the dead row\'s chat not asked');
  history.release();
  const after = counted.lookups;
  history.view();
  assert.ok(counted.lookups > after, 'release() forgets the memo');
});
