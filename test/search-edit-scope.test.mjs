// MSGR-11.85-DESKTOP (review nit 1 of MSGR-14.6-DESKTOP): search.ts editMessage() over a REAL encrypted device store written only
// by the production writer (fixtures/search/state.mjs). A peer (or the phone) naming a message that does not exist must not make
// every edit re-read and decrypt the whole chat. The regression limit is exact history reads, not elapsed time.
// Arrival order is not time order: the chat's NEWEST segments hold an imported batch of month-old messages and its recent
// messages sit in the oldest segment, so an age bound on the newest-first walk would stop before a legitimate target.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatRef } from '../dist/main/chats.js';
import { createMessageSearch, historyRecordId, manifestRecordId, messageRef, searchNamespace, segmentSize } from '../dist/main/search.js';
import { searchFixture } from './fixtures/search/state.mjs';

async function editScope(f) {
  const store = f.h.store(), reads = [], at = f.clock.now, conversationId = 'conv-edit-scope';
  const spy = { get(ns, id) { reads.push(id); return store.get(ns, id); }, put: (ns, id, value) => store.put(ns, id, value), recordToken: (ns, id) => store.recordToken(ns, id) };
  const search = createMessageSearch({ store: () => spy, linked: () => true, now: () => f.clock.now });
  const row = (i, when) => ({ conversationId, id: `scope-${i}`, at: when, outgoing: false, text: `edit scope ${i}`, expiresAt: null });
  await search.recordMessageHistory(Array.from({ length: segmentSize }, (_, i) => row(i, at - 1000 + i)));
  for (let b = 0; b < 2; b++) await search.recordMessageHistory(Array.from({ length: segmentSize }, (_, i) => row(segmentSize * (b + 1) + i, at - 30 * 86_400_000 + i)));
  const manifest = store.get(searchNamespace, manifestRecordId), n = manifest.conversations.findIndex((c) => c.id === conversationId);
  const segments = Array.from({ length: manifest.conversations[n].segments }, (_, s) => historyRecordId(n, s));
  assert.equal(segments.length, 3, 'three history segments');
  const historyReads = () => reads.filter((id) => id.startsWith('search-history-')).sort();
  const edit = async (id, text) => { reads.length = 0; const done = await search.editMessage(conversationId, id, text, at, false); return { done, reads: historyReads() }; };
  return { search, segments, edit, row, at, conversationId, n, store, historyReads, reads };
}

test('MSGR-11.85 N4 the remembered ids survive another chat\'s message and two chats alternating; a refused target found by the first walk still fills them', async () => {
  const f = await searchFixture();
  try {
    const s = await editScope(f), other = 'conv-edit-other';
    const editIn = async (conversationId, id) => { s.reads.length = 0; const done = await s.search.editMessage(conversationId, id, 'forged', s.at, false); return { done, reads: s.historyReads() }; };
    assert.deepEqual(await s.edit('forged-1', 'forged'), { done: false, reads: [...s.segments].sort() });
    // Another chat's message rewrites the manifest, never this chat's ids.
    await s.search.recordMessageHistory([{ ...s.row('elsewhere', s.at), conversationId: other }]);
    assert.deepEqual(await s.edit('forged-2', 'forged'), { done: false, reads: [] }, 'another chat\'s message keeps this chat\'s remembered ids');
    const manifest = s.store.get(searchNamespace, manifestRecordId), o = manifest.conversations.findIndex((c) => c.id === other);
    assert.deepEqual(await editIn(other, 'forged-3'), { done: false, reads: [historyRecordId(o, 0)] }, 'the other chat scans once');
    assert.deepEqual(await s.edit('forged-4', 'forged'), { done: false, reads: [] }, 'alternating chats: the first one is still remembered');
    assert.deepEqual(await editIn(other, 'forged-5'), { done: false, reads: [] }, 'and so is the second');
    // A target that exists but is refused (here tombstoned, in the newest segment) completes the first walk, so it is remembered.
    const last = `scope-${segmentSize * 3 - 1}`;
    await s.search.deleteMessage(s.conversationId, last);
    s.search.release();
    assert.deepEqual(await s.edit(last, 'edited after delete'), { done: false, reads: [...s.segments].sort() }, 'the refused target\'s walk completes once');
    assert.deepEqual(await s.edit('forged-6', 'forged'), { done: false, reads: [] }, 'then a forged id reads nothing');
    assert.deepEqual(await s.edit(last, 'edited after delete'), { done: false, reads: [s.segments[2]] }, 'the refused id reads only its own segment');
  } finally { await f.cleanup(); }
});

test('MSGR-11.85 N1 a forged edit target id costs one complete scan, then no history read while the chat\'s ids cannot change; a known id reads only its own segment', async () => {
  const f = await searchFixture();
  try {
    const s = await editScope(f);
    assert.deepEqual(await s.edit('forged-1', 'forged'), { done: false, reads: [...s.segments].sort() }, 'the first unknown id scans the whole chat once');
    assert.deepEqual(await s.edit('forged-2', 'forged'), { done: false, reads: [] }, 'a second forged id reads no history segment');
    assert.deepEqual(await s.edit('scope-0', 'edited in the oldest segment'), { done: true, reads: [s.segments[0]] }, 'a known id reads only its own segment');
    assert.deepEqual(await s.edit('forged-3', 'forged'), { done: false, reads: [] }, 'an in-place edit moves no id: still nothing read');
    assert.deepEqual(await s.edit(`scope-${segmentSize * 3 - 1}`, 'edited in the newest segment'), { done: true, reads: [s.segments[2]] });
    assert.deepEqual(await s.edit('forged-4', 'forged'), { done: false, reads: [] }, 'an edit of the last segment keeps the remembered ids too');
    // A message appended after the scan may be a target: the last segment changed, so the chat is scanned again.
    await s.search.recordMessageHistory([s.row('late', s.at)]);
    const grown = [...s.segments, historyRecordId(s.n, 3)].sort();
    assert.deepEqual(await s.edit('forged-5', 'forged'), { done: false, reads: grown }, 'an append forces the complete rescan');
    assert.deepEqual(await s.edit('forged-6', 'forged'), { done: false, reads: [] });
    s.search.release();
    assert.deepEqual(await s.edit('forged-7', 'forged'), { done: false, reads: grown }, 'release() forgets the remembered ids');
  } finally { await f.cleanup(); }
});

test('MSGR-11.85 N1 control: forged ids change nothing, a recent target behind newer segments of older messages is still edited, an appended one too, a deleted one never', async () => {
  const f = await searchFixture();
  try {
    const s = await editScope(f);
    for (const id of ['forged-1', 'forged-2']) assert.equal((await s.edit(id, 'forged')).done, false);
    assert.equal((await s.edit('scope-0', 'edited behind the import')).done, true, 'the recent target in the oldest segment is found');
    assert.equal(s.search.quotable(chatRef(s.conversationId), messageRef(s.conversationId, 'scope-0')).text, 'edited behind the import');
    await s.search.recordMessageHistory([s.row('late', s.at)]);
    assert.equal((await s.edit('forged-3', 'forged')).done, false);
    assert.equal((await s.edit('scope-late', 'edited after an append')).done, true, 'a message appended after a miss is found');
    await s.search.deleteMessage(s.conversationId, 'scope-1');
    assert.equal((await s.edit('scope-1', 'edited after delete')).done, false, 'a tombstoned target is never edited');
    assert.equal((await s.edit('scope-1', 'edited after delete')).done, false, 'nor on a remembered lookup');
  } finally { await f.cleanup(); }
});
