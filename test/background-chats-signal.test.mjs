// MSGR-16.8-DESKTOP AC2: the chats service's `changed` signal itself (src/main/chats.ts ChatsPorts.changed), over a plain sealed-store fake with no
// background module involved, so it is red against the base for ITS OWN reason (no port: nothing is ever signalled), not for a missing import. The
// badge that listens to it, and each production writer behind it, are test/background-signal.test.mjs's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createChats } from '../dist/main/chats.js';

const memoryStore = () => { const records = new Map(); return { records, get: (ns, id) => records.get(`${ns}/${id}`), put: async (ns, id, value) => { records.set(`${ns}/${id}`, JSON.parse(JSON.stringify(value))); } }; };

test('MSGR-16.8 AC2 signal (iv, vi): recordConversationActivity, Delete (this device only) and a forgotten (disbanded) group each fire `changed` once AFTER their write; a failed write fires none; a throwing listener fails nothing', async () => {
  const store = memoryStore(), seen = [];
  const chats = createChats({ store: () => store, linked: () => true, drafts: () => [], now: () => 1_000, changed: () => seen.push(store.get('session', 'chat-activity')?.activity.map((a) => a.unreadCount) ?? null) });
  await chats.recordConversationActivity('conv-a', { at: 10, unreadCount: 3, mentioned: false });
  assert.deepEqual(seen, [[3]], 'one signal, after the activity record landed');
  await chats.recordConversationActivity('conv-a', { at: 11, unreadCount: 1, mentioned: false }); // a disappearing expiry lowers it this way
  assert.deepEqual(seen.at(-1), [1]);
  await chats.removeLocal('conv-a');
  assert.deepEqual(seen.at(-1), [], 'Delete (this device only): the entry is gone when the signal fires');
  await chats.recordConversationActivity('conv-g', { at: 12, unreadCount: 4, mentioned: false });
  await chats.forget('conv-g');
  assert.deepEqual([seen.length, seen.at(-1)], [5, []], 'a forgotten group: dropped, then signalled');
  const before = seen.length;
  await assert.rejects(chats.recordConversationActivity('conv-a', { at: 13, unreadCount: -1, mentioned: false }), /activity refused/);
  assert.equal(seen.length, before, 'a refused write signals nothing');
  const noisy = createChats({ store: () => store, linked: () => true, drafts: () => [], now: () => 1_000, changed: () => { throw new Error('badge broke'); } });
  await noisy.recordConversationActivity('conv-n', { at: 14, unreadCount: 2, mentioned: false });
  assert.equal(store.get('session', 'chat-activity').activity.some((a) => a.conversationId === 'conv-n'), true, 'a throwing listener never fails the write');
  const bare = createChats({ store: () => store, linked: () => true, drafts: () => [], now: () => 1_000 });
  await bare.recordConversationActivity('conv-b', { at: 15, unreadCount: 1, mentioned: false });
});
