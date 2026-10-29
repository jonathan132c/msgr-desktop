// MSGR-12.12-DESKTOP AC1/AC2: the encrypted local mailbox (src/main/outbox.ts) over the REAL encrypted device store
// (controlled secret-store fake). The sent marker, the guid dedup, parking and fail-closed reads are each proven against
// the bytes on disk by reopening the store, as a restart would.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDeviceStore } from '../dist/main/device-store.js';
import { createMailbox, draftsFormat, inboxFormat, mailboxNamespace, outboxFormat, outboxRecordId, parkReasons } from '../dist/main/outbox.js';
import { freshStore } from './fixtures/provisioning/flow.mjs';
import { batch, frame, guid, recipient } from './fixtures/delivery/harness.mjs';

const sent = () => ({ kind: 'sent' });
const envelope = (n) => JSON.parse(frame(guid(n), n));
async function fixture() {
  const s = await freshStore();
  let store = s.store;
  const sends = [];
  const recording = (answer = sent) => async (entry) => { sends.push(entry.id); return answer(entry); };
  return { s, sends, recording, mailbox: () => createMailbox(() => store),
    restart: async () => { store.close(); const opened = await openDeviceStore(s.dir, s.secret.store); assert.equal(opened.ok, true); store = opened.store; return createMailbox(() => store); },
    store: () => store, cleanup: async () => { store.close(); await s.cleanup(); } };
}

test('enqueue persists a pending entry oldest last, is idempotent on its id and refuses a malformed batch', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox();
    const first = await m.enqueue({ id: 'a', destinationAci: recipient.toUpperCase(), timestamp: 1, messages: batch(1) });
    assert.deepEqual(first, { id: 'a', destinationAci: recipient, timestamp: 1, messages: batch(1), state: 'pending', reason: null });
    assert.deepEqual(await m.enqueue({ id: 'a', destinationAci: recipient, timestamp: 9, messages: batch(9) }), first, 'same id: the queued entry, no second one');
    await m.enqueue({ id: 'b', destinationAci: recipient, timestamp: 2, messages: batch(2) });
    assert.deepEqual(m.outbox().map((e) => e.id), ['a', 'b']); assert.deepEqual(m.counts(), { pending: 2, parked: 0 });
    for (const bad of [{ destinationAci: 'nope', timestamp: 1, messages: batch(1) }, { destinationAci: recipient, timestamp: -1, messages: batch(1) },
      { destinationAci: recipient, timestamp: 1, messages: [] }, { destinationAci: recipient, timestamp: 1, messages: [...batch(1), ...batch(2)] },
      { destinationAci: recipient, timestamp: 1, messages: [{ ...batch(1)[0], content: 'plain text' }] },
      { destinationAci: recipient, timestamp: 1, messages: [{ ...batch(1)[0], type: 'text' }] }]) {
      await assert.rejects(m.enqueue(bad), /outbox entry refused/);
    }
    assert.equal(m.outbox().length, 2, 'nothing refused was written');
  } finally { await f.cleanup(); }
});
test('flush idempotence: the sent marker is persisted on 200, so a restart flushes nothing twice (RED against an in-memory-only marker)', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox();
    for (const id of ['a', 'b']) await m.enqueue({ id, destinationAci: recipient, timestamp: 1, messages: batch(1) });
    assert.deepEqual(await m.flush(f.recording()), { sent: 2, parked: 0, stopped: null, advice: null });
    const restarted = await f.restart();
    assert.deepEqual(restarted.outbox().map((e) => e.state), ['sent', 'sent'], 'the marker is on disk, not only in memory');
    assert.deepEqual(await restarted.flush(f.recording()), { sent: 0, parked: 0, stopped: null, advice: null });
    assert.deepEqual(f.sends, ['a', 'b'], 'each entry was PUT exactly once across the restart');
    assert.deepEqual(restarted.history().sent.map((e) => e.id), ['a', 'b'], 'sent entries stay as local history');
  } finally { await f.cleanup(); }
});
test('named ceiling: a stop between the server\'s 200 and the sent write leaves the entry pending (resent next time, never dropped)', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox();
    await m.enqueue({ id: 'a', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    let failNext = true;
    const store = f.store();
    const faulty = createMailbox(() => ({ get: (ns, id) => store.get(ns, id),
      put: async (ns, id, v) => { if (failNext && id === outboxRecordId) { failNext = false; throw new Error('power lost'); } await store.put(ns, id, v); } }));
    await assert.rejects(faulty.flush(f.recording()), /power lost/);
    const restarted = await f.restart();
    assert.deepEqual(restarted.outbox().map((e) => e.state), ['pending'], 'no sent marker landed: still pending, still visible');
    await restarted.flush(f.recording());
    assert.deepEqual(f.sends, ['a', 'a'], 'the documented resend (PUT /v1/messages carries no client dedup key)');
  } finally { await f.cleanup(); }
});
test('parking: each typed refusal is kept with its reason and skipped by later flushes; a retry stops the flush in order', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox();
    for (const id of ['a', 'b', 'c', 'd', 'e']) await m.enqueue({ id, destinationAci: recipient, timestamp: 1, messages: batch(1) });
    const answers = { a: { kind: 'mismatched-devices', missingDevices: [2], extraDevices: [] }, b: { kind: 'stale-devices', staleDevices: [1] },
      c: { kind: 'unknown-recipient' }, d: { kind: 'refused' }, e: { kind: 'retry' } };
    assert.deepEqual(await m.flush(f.recording((e) => answers[e.id])), { sent: 0, parked: 4, stopped: 'retry', advice: null });
    assert.deepEqual(m.outbox().map((e) => [e.id, e.state, e.reason]),
      [['a', 'parked', 'mismatched-devices'], ['b', 'parked', 'stale-devices'], ['c', 'parked', 'unknown-recipient'], ['d', 'parked', 'refused'], ['e', 'pending', null]]);
    assert.deepEqual([...parkReasons], ['mismatched-devices', 'stale-devices', 'unknown-recipient', 'refused']);
    await (await f.restart()).flush(f.recording());
    assert.deepEqual(f.sends, ['a', 'b', 'c', 'd', 'e', 'e'], 'only the pending entry is tried again');
  } finally { await f.cleanup(); }
});
test('dedup: the same server guid received twice is ONE stored message, on disk (RED against a store-every-frame inbox)', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox();
    assert.equal(await m.receive(envelope(1)), 'stored');
    assert.equal(await m.receive(envelope(1)), 'duplicate');
    assert.equal(await m.receive({ ...envelope(1), guid: guid(1).toUpperCase() }), 'duplicate', 'guids compare case-insensitively, as the server\'s');
    assert.equal(await m.receive(envelope(2)), 'stored');
    const restarted = await f.restart();
    assert.deepEqual(restarted.history().received.map((e) => e.guid), [guid(1), guid(2)]);
    assert.equal(await restarted.receive(envelope(2)), 'duplicate', 'the dedup survives a restart');
    await assert.rejects(m.receive({ ...envelope(3), extra: 1 }), /envelope refused/);
  } finally { await f.cleanup(); }
});
test('drafts persist encrypted per conversation, replace in place and clear when emptied', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox();
    await m.saveDraft('conv-1', 'first draft', 10); await m.saveDraft('conv-2', 'other', 11); await m.saveDraft('conv-1', 'edited draft', 12);
    assert.deepEqual(m.drafts(), [{ conversationId: 'conv-2', text: 'other', updatedAt: 11 }, { conversationId: 'conv-1', text: 'edited draft', updatedAt: 12 }]);
    await m.saveDraft('conv-2', '', 13);
    assert.deepEqual((await f.restart()).drafts().map((d) => d.conversationId), ['conv-1']);
    await assert.rejects(m.saveDraft('', 'x', 1), /draft refused/);
  } finally { await f.cleanup(); }
});
test('fail closed: an off-schema record refuses every read and is never overwritten by a write', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox();
    const bad = { format: outboxFormat, entries: [{ id: 'x', destinationAci: recipient, timestamp: 1, messages: batch(1), state: 'delivered', reason: null }] };
    await f.store().put(mailboxNamespace, outboxRecordId, bad);
    assert.throws(() => m.outbox(), /mailbox unreadable/); assert.throws(() => m.counts(), /mailbox unreadable/);
    await assert.rejects(m.enqueue({ id: 'a', destinationAci: recipient, timestamp: 1, messages: batch(1) }), /mailbox unreadable/);
    await assert.rejects(m.flush(f.recording()), /mailbox unreadable/);
    assert.deepEqual(f.store().get(mailboxNamespace, outboxRecordId), bad, 'left exactly as found'); assert.deepEqual(f.sends, []);
    await f.store().put(mailboxNamespace, 'inbox', { format: inboxFormat, envelopes: [{ ...envelope(1), content: 'not base64!' }] });
    assert.throws(() => m.history(), /mailbox unreadable/);
    await f.store().put(mailboxNamespace, 'drafts', { format: draftsFormat, drafts: 'x' });
    assert.throws(() => m.drafts(), /mailbox unreadable/);
  } finally { await f.cleanup(); }
});
test('a closed store (wipe in progress) refuses the mailbox instead of reading or writing anything', async () => {
  const m = createMailbox(() => null);
  assert.throws(() => m.outbox(), /device store closed/);
  await assert.rejects(m.receive(envelope(1)), /device store closed/);
});
