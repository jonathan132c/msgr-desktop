// MSGR-12.12-DESKTOP AC1/AC2: the encrypted local mailbox (src/main/outbox.ts) over the REAL encrypted device store
// (controlled secret-store fake). The sent marker, the guid dedup, parking and fail-closed reads are each proven against
// the bytes on disk by reopening the store, as a restart would.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { openDeviceStore } from '../dist/main/device-store.js';
import { createMailbox, draftsFormat, inboxFormat, inboxNamespace, inboxSegmentChars, inboxSegmentEnvelopes, inboxSegmentId, mailboxNamespace, outboxFormat,
  outboxRecordId, parkReasons } from '../dist/main/outbox.js';
import { decodeGroupSendAnswer, maxContentBytes } from '../dist/main/delivery-codec.js';
import { httpsSendMessages } from '../dist/main/delivery-ports.js';
import { freshStore } from './fixtures/provisioning/flow.mjs';
import { filesUnder, scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';
import * as storage from '../dist/main/outbox.js';
import { createIdleExpiry, idleUseNamespace, idleUseRecordId } from '../dist/main/idle-expiry.js';
import { within } from './fixtures/unlink/harness.mjs';
import { batch, frame, guid, recipient } from './fixtures/delivery/harness.mjs';

const sent = () => ({ kind: 'sent' });
// The production send port is async (flush chains .catch on its result); a bare `sent` used as the port is wrapped.
const sendSent = async () => sent();
async function flushWithoutSends(mailbox) {
  const attempts = [];
  // The production flush turns a throwing send port into 'retry', so an assertion thrown INSIDE that port can be
  // swallowed. Observe the attempted sends and assert after the operation resolves instead.
  const result = await mailbox.flush(async (entry) => { attempts.push(entry.id); return sent(); });
  assert.deepEqual(attempts, [], 'no entry reached the send port');
  assert.deepEqual(result, { sent: 0, parked: 0, stopped: null, advice: null });
}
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

// A valid sealed history with one absent index. The full preceding segment makes the middle gap a rollover target.
async function gappedFixture(missing) {
  const f = await fixture(), later = [envelope(inboxSegmentEnvelopes + 2)];
  try {
    await f.store().put(inboxNamespace, inboxSegmentId(missing + 1), { format: inboxFormat, envelopes: later });
    if (missing > 0) await f.store().put(inboxNamespace, inboxSegmentId(0), { format: inboxFormat,
      envelopes: Array.from({ length: inboxSegmentEnvelopes }, (_, i) => envelope(i + 1)) });
    // MSGR-11.120: the outbox preparation barrier runs before any mailbox mutation (main.ts awaits it at open), so it
    // is completed here; the refusal under test must then come from the inbox reader alone, writing nothing.
    await storage.prepareMailboxStore(f.store());
    return { ...f, later, before: await snapshotTree(f.s.dir), reopened: await f.restart() };
  } catch (error) { await f.cleanup(); throw error; }
}

for (const [position, missing] of [['initial', 0], ['middle', 1]]) {
  test(`MSGR-11.119 missing ${position} segment refuses history`, async () => {
    const f = await gappedFixture(missing);
    try {
      assert.throws(() => f.reopened.history(), /mailbox unreadable/, 'a gap cannot publish empty or partial history');
      assert.throws(() => f.reopened.history(), /mailbox unreadable/, 'a refused read never caches partial history');
      assert.deepEqual(await snapshotTree(f.s.dir), f.before, 'all surviving ciphertext stays byte-for-byte unchanged');
      const restarted = await f.restart();
      assert.deepEqual(f.store().get(inboxNamespace, inboxSegmentId(missing + 1)).envelopes, f.later);
      assert.throws(() => restarted.history(), /mailbox unreadable/, 'refusal survives another reopen');
      assert.deepEqual(await snapshotTree(f.s.dir), f.before);
    } finally { await f.cleanup(); }
  });
  test(`MSGR-11.119 missing ${position} segment refuses receive`, async () => {
    const f = await gappedFixture(missing);
    try {
      const store = f.store(), puts = [];
      const observed = { ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id),
        put: (ns, id, value) => { puts.push({ ns, id }); return store.put(ns, id, value); } };
      const m = createMailbox(() => observed);
      for (const e of [envelope(inboxSegmentEnvelopes + 3), envelope(inboxSegmentEnvelopes + 4), f.later[0]]) {
        await assert.rejects(m.receive(e), /mailbox unreadable/, 'new and later-history guids both refuse before any write');
      }
      assert.deepEqual(puts, [], 'receive must not reach persistence');
      assert.equal(store.get(inboxNamespace, inboxSegmentId(missing)), undefined, 'no replacement segment is created');
      assert.deepEqual(await snapshotTree(f.s.dir), f.before, 'no surviving sealed segment is overwritten');
      const restarted = await f.restart();
      assert.deepEqual(f.store().get(inboxNamespace, inboxSegmentId(missing + 1)).envelopes, f.later);
      assert.equal(f.store().get(inboxNamespace, inboxSegmentId(missing)), undefined);
      await assert.rejects(restarted.receive(envelope(inboxSegmentEnvelopes + 5)), /mailbox unreadable/);
      assert.deepEqual(await snapshotTree(f.s.dir), f.before, 'unchanged ciphertext survives another reopen');
    } finally { await f.cleanup(); }
  });
}

test('MSGR-11.119 unrelated inbox records preserve empty mailbox behavior', async () => {
  const f = await fixture();
  try {
    await f.store().put(inboxNamespace, 'peer-session/fixture.1', { record: 'opaque' });
    await f.store().put(inboxNamespace, 'history-import', { state: 'fresh' });
    const m = await f.restart();
    assert.deepEqual(m.history(), { received: [], sent: [] });
    assert.equal(await m.receive(envelope(1)), 'stored');
    assert.equal(await m.receive(envelope(1)), 'duplicate');
    assert.deepEqual((await f.restart()).history().received, [envelope(1)]);
    assert.deepEqual(f.store().get(inboxNamespace, 'peer-session/fixture.1'), { record: 'opaque' });
    assert.deepEqual(f.store().get(inboxNamespace, 'history-import'), { state: 'fresh' });
  } finally { await f.cleanup(); }
});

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
test('MSGR-14.1 group entries: per-item destinationAci + trailing group flag survive a restart, flush to PUT /v1/groups/<id>/messages, and malformed ones are refused', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox(), group = '44444444-4444-4444-8444-444444444444', other = '22222222-2222-4222-8222-222222222222';
    const items = [{ destinationAci: recipient, ...batch(1)[0] }, { destinationAci: other, ...batch(1)[0] }];
    const entry = await m.enqueue({ id: 'g', destinationAci: group, timestamp: 5, messages: items, group: true });
    assert.deepEqual(entry, { id: 'g', destinationAci: group, timestamp: 5, messages: items, state: 'pending', reason: null, group: true });
    for (const bad of [{ messages: [items[0], items[0]] }, { messages: [{ ...items[0], destinationAci: 'nope' }] }, { messages: batch(1) }]) {
      await assert.rejects(m.enqueue({ destinationAci: group, timestamp: 5, group: true, ...bad }), /outbox entry refused/);
    }
    const reopened = await f.restart();
    assert.deepEqual(reopened.outbox(), [entry], 'the group flag and per-item acis are read back');
    const requests = [];
    const send = httpsSendMessages(async (method, path, _auth, body) => { requests.push({ method, path, body: JSON.parse(body) });
      return { status: 409, body: new Uint8Array(Buffer.from(JSON.stringify({ error: { code: 'MISMATCHED_DEVICES', message: 'm', requestId: 'r' },
        missingDevices: [{ aci: other.toUpperCase(), deviceId: 2 }], extraDevices: [] }))) }; });
    const answers = [];
    await reopened.flush(async (e) => { const a = await send({ username: 'u', password: 'p' }, e); answers.push(a); return a; });
    assert.deepEqual(requests.map((r) => [r.method, r.path, r.body.messages.map((x) => [x.destinationAci, x.destinationDeviceId])]),
      [['PUT', `/v1/groups/${group}/messages`, [[recipient, 1], [other, 1]]]]);
    assert.deepEqual(answers, [{ kind: 'mismatched-devices', missingDevices: [], extraDevices: [], missingAddresses: [{ aci: other, deviceId: 2 }], extraAddresses: [] }]);
    assert.deepEqual(reopened.outbox().map((e) => [e.state, e.reason]), [['parked', 'mismatched-devices']]);
    assert.deepEqual([403, 404].map((s) => decodeGroupSendAnswer(s, '{}').kind), ['refused', 'unknown-recipient']);
    assert.equal(decodeGroupSendAnswer(409, JSON.stringify({ error: {}, missingDevices: [1], extraDevices: [] })).kind, 'retry', 'a 1:1-shaped 409 body is off-schema here');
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
    const adapter = { ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id),
      put: async (ns, id, v) => { if (failNext && v?.entry?.state === 'sent') { failNext = false; throw new Error('power lost'); } await store.put(ns, id, v); } };
    const faulty = createMailbox(() => adapter);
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
    // Isolate inbox corruption from the outbox preparation barrier: its own parser must be the refusing path.
    await legacy(f.store(), []);
    await f.store().put(inboxNamespace, inboxSegmentId(0), { format: inboxFormat, envelopes: [{ ...envelope(1), content: 'not base64!' }] });
    assert.throws(() => m.history(), /mailbox unreadable/);
    await assert.rejects(m.receive(envelope(2)), /mailbox unreadable/, 'a receive never appends past an unreadable segment');
    const fresh = await f.restart();
    await f.store().put(inboxNamespace, inboxSegmentId(0), { format: inboxFormat, envelopes: [] });
    await assert.rejects(fresh.receive(envelope(2)), /mailbox unreadable/, 'an empty segment is off-schema');
    await f.store().put(mailboxNamespace, 'drafts', { format: draftsFormat, drafts: 'x' });
    assert.throws(() => m.drafts(), /mailbox unreadable/);
  } finally { await f.cleanup(); }
});
test('each record is read and validated once per opened store: polled counts(), a flush and a received backlog never re-read history (RED against a read-every-call mailbox)', async () => {
  const f = await fixture();
  try {
    const store = f.store(), reads = [], enumerations = [];
    const counted = { ids: (ns) => { enumerations.push(ns); return store.ids(ns); },
      get: (ns, id) => { reads.push(`${ns}/${id}`); return store.get(ns, id); }, put: (ns, id, v) => store.put(ns, id, v) };
    const m = createMailbox(() => counted);
    for (const id of ['a', 'b', 'c']) await m.enqueue({ id, destinationAci: recipient, timestamp: 1, messages: batch(1) });
    for (let i = 0; i < 20; i++) assert.deepEqual(m.counts(), { pending: 3, parked: 0 });
    assert.deepEqual(await m.flush(f.recording()), { sent: 3, parked: 0, stopped: null, advice: null });
    for (let n = 1; n <= 20; n++) assert.equal(await m.receive(envelope(n)), 'stored');
    assert.equal(await m.receive({ ...envelope(7), guid: guid(7).toUpperCase() }), 'duplicate', 'the in-memory guid index still dedups');
    assert.equal(m.history().received.length, 20); assert.deepEqual(m.counts(), { pending: 0, parked: 0 });
    assert.equal(reads.filter((id) => id === 'session/outbox').length, 1, 'legacy is validated once');
    assert.equal(reads.filter((id) => id === `inbox/${storage.outboxIndexId}`).length, 1, 'the index is validated once');
    assert.equal(reads.filter((id) => id === `inbox/${inboxSegmentId(0)}`).length, 0, 'no inbox segment exists at first read; later receives use the cache');
    assert.ok(reads.every((id) => reads.filter((read) => read === id).length === 1), 'no polling or flushing re-reads a record');
    assert.deepEqual(enumerations, [inboxNamespace], 'the authenticated IDs are enumerated once, not on each receive');
    assert.throws(() => { m.outbox()[0].state = 'pending'; }, TypeError, 'cached entries are frozen: a caller cannot alter them');
    const restarted = await f.restart();
    assert.deepEqual(restarted.outbox().map((e) => e.state), ['sent', 'sent', 'sent'], 'what the cache holds is what landed on disk');
    assert.deepEqual(restarted.history().received.map((e) => e.guid), Array.from({ length: 20 }, (_, i) => guid(i + 1)));
    const reread = f.mailbox(); assert.equal(reread.history().received.length, 20);
    await f.restart(); assert.equal(reread.history().received.length, 20, 'a replaced store (restart/relink) is read afresh');
  } finally { await f.cleanup(); }
});
test('per-frame write cost is bounded: a received envelope re-seals only its inbox segment, never the session namespace or lifetime history (RED against a whole-inbox session record)', async () => {
  const f = await fixture();
  try {
    const store = f.store(), puts = [];
    const recorded = { ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id),
      put: (ns, id, v) => { puts.push({ ns, id, envelopes: Array.isArray(v?.envelopes) ? v.envelopes.length : null }); return store.put(ns, id, v); } };
    const m = createMailbox(() => recorded);
    await m.saveDraft('conv-1', 'draft', 1);
    const total = 3 * inboxSegmentEnvelopes + 5;
    for (let n = 1; n <= total; n++) assert.equal(await m.receive(envelope(n)), 'stored');
    const frames = puts.filter((p) => p.envelopes !== null);
    assert.equal(frames.length, total, 'one write per stored envelope');
    assert.deepEqual(frames.filter((p) => p.ns === mailboxNamespace), [], 'no received frame re-seals the session namespace (outbox, drafts, idle record)');
    assert.ok(Math.max(...frames.map((p) => p.envelopes)) <= inboxSegmentEnvelopes, 'each frame writes one bounded segment, not the lifetime inbox');
    assert.deepEqual([...new Set(frames.map((p) => p.id))], [0, 1, 2, 3].map(inboxSegmentId), 'segments fill in order');
    assert.equal(store.get(mailboxNamespace, 'inbox'), undefined, 'the session namespace holds no inbox');
    const restarted = await f.restart();
    assert.deepEqual(restarted.history().received.map((e) => e.guid), Array.from({ length: total }, (_, i) => guid(i + 1)), 'every segment is read back in order');
    assert.equal(await restarted.receive(envelope(1)), 'duplicate', 'the dedup spans every segment across a restart');
    assert.equal(await restarted.receive(envelope(total + 1)), 'stored');
    assert.deepEqual(restarted.drafts().map((d) => d.text), ['draft']);
  } finally { await f.cleanup(); }
});
test('sent history is bounded: a long run of sends keeps only the newest sent entries; pending and parked are never dropped', async () => {
  const f = await fixture();
  try {
    const store = f.store(), sizes = [];
    const recorded = { ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id),
      put: (ns, id, v) => { if (ns === inboxNamespace && id === storage.outboxIndexId) sizes.push(v.slots.length); return store.put(ns, id, v); } };
    const m = createMailbox(() => recorded), cap = 64, total = 3 * cap;
    await m.enqueue({ id: 'parked', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    await m.flush(async () => ({ kind: 'refused' }));
    for (let n = 1; n <= total; n++) {
      await m.enqueue({ id: `s${n}`, destinationAci: recipient, timestamp: n, messages: batch(n) });
      await m.flush(f.recording());
    }
    await m.enqueue({ id: 'waiting', destinationAci: recipient, timestamp: total + 1, messages: batch(1) });
    assert.ok(sizes.length > total && Math.max(...sizes) <= cap + 2, 'the index holds bounded sent references plus every unsent entry');
    assert.equal((await import('../dist/main/outbox.js')).maxSentHistory, cap);
    const restarted = await f.restart();
    assert.deepEqual(restarted.history().sent.map((e) => e.id), Array.from({ length: cap }, (_, i) => `s${total - cap + i + 1}`), 'the newest sent entries are kept, in order');
    assert.deepEqual(restarted.outbox().filter((e) => e.state !== 'sent').map((e) => [e.id, e.state, e.reason]), [['parked', 'parked', 'refused'], ['waiting', 'pending', null]],
      'a parked and a pending entry are never dropped');
    assert.equal(new Set(f.sends).size, f.sends.length, 'no entry was ever PUT twice');
    assert.deepEqual(await restarted.flush(f.recording()), { sent: 1, parked: 0, stopped: null, advice: null }, 'only the pending entry goes');
  } finally { await f.cleanup(); }
});
test('an inbound envelope larger than the server\'s MAX_CONTENT_BYTES is refused before it is stored', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox();
    const sized = (bytes) => ({ ...envelope(1), content: Buffer.alloc(bytes, 7).toString('base64') });
    await assert.rejects(m.receive(sized(maxContentBytes + 1)), /envelope refused/);
    assert.equal(m.history().received.length, 0);
    assert.equal(await m.receive(sized(maxContentBytes)), 'stored', 'exactly the cap is accepted');
    // Large envelopes roll segments by content size too, so one frame's write stays bounded in bytes as well as count.
    for (const n of [2, 3]) assert.equal(await m.receive({ ...sized(maxContentBytes), guid: guid(n) }), 'stored');
    const chars = (id) => (f.store().get(inboxNamespace, id)?.envelopes ?? []).reduce((sum, e) => sum + e.content.length, 0);
    assert.ok(chars(inboxSegmentId(0)) <= inboxSegmentChars && chars(inboxSegmentId(1)) > 0, 'the third cap-sized envelope opened a new segment');
    assert.equal(m.history().received.length, 3);
  } finally { await f.cleanup(); }
});
test('a closed store (wipe in progress) refuses the mailbox instead of reading or writing anything', async () => {
  const m = createMailbox(() => null);
  assert.throws(() => m.outbox(), /device store closed/);
  await assert.rejects(m.receive(envelope(1)), /device store closed/);
});

const fullBatch = (n, count = 50) => Array.from({ length: count }, (_, i) => ({ ...batch(n, i + 1)[0],
  content: Buffer.alloc(256, (n + i) % 256).toString('base64') }));
const legacyEntry = (id, state = 'sent', n = 1) => ({ id, destinationAci: recipient, timestamp: n, messages: fullBatch(n), state,
  reason: state === 'parked' ? 'refused' : null });
const legacy = (s, entries) => s.put(mailboxNamespace, outboxRecordId, { format: outboxFormat, entries });
const changedFiles = (before, after) => Object.keys(after).filter((path) => before[path] !== after[path]);
const rewrittenBytes = (before, after) => changedFiles(before, after).reduce((n, path) => n + after[path].length / 2, 0);
const sessionBytes = (snapshot) => snapshot['/device-store/session.rec'].length / 2;

for (const count of [1, 50]) test(`MSGR-11.120 RED outbox write isolation: ${count}-item batches across three retention windows`, async (t) => {
  const f = await fixture();
  try {
    let measuredSnapshot = null;
    const writes = [], s = f.store(), adapter = { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id),
      put: async (ns, id, value) => {
        await s.put(ns, id, value);
        // Count EVERY landed ciphertext write, including a manifest rewritten twice in one enqueue/flush.
        // Snapshots only around the public call would miss the reservation and retention commits.
        let bytes = null;
        if (measuredSnapshot) {
          const next = await snapshotTree(f.s.dir);
          assert.equal(changedFiles(measuredSnapshot, next).length, 1, 'one put writes exactly one ciphertext file');
          bytes = rewrittenBytes(measuredSnapshot, next); measuredSnapshot = next;
        }
        writes.push({ ns, id, bytes });
      } };
    const m = createMailbox(() => adapter), cap = 64, total = 3 * cap + 3, samples = new Set([cap, cap + 1, 2 * cap + 1, 3 * cap + 1]);
    for (let n = 1; n <= total; n++) {
      const before = samples.has(n) ? await snapshotTree(f.s.dir) : null;
      const previous = before ? s.get(inboxNamespace, 'outbox-index') : null;
      measuredSnapshot = before;
      writes.length = 0;
      await m.enqueue({ id: `full-${n}`, destinationAci: recipient, timestamp: n, messages: fullBatch(n, count) });
      const queued = before ? await snapshotTree(f.s.dir) : null;
      const active = before ? s.get(inboxNamespace, 'outbox-index')?.slots.at(-1) : null;
      await m.flush(sendSent);
      if (before) {
        const after = await snapshotTree(f.s.dir), bytes = writes.reduce((sum, write) => sum + write.bytes, 0);
        const payload = JSON.stringify(fullBatch(n, count)).length;
        t.diagnostic(`batch=${count}, send=${n}, landed writes=${writes.length}, rewritten ciphertext bytes=${bytes}, active batch chars=${payload}`);
        assert.ok(bytes >= rewrittenBytes(before, queued) + rewrittenBytes(queued, after), 'intermediate rewrites are included in the measured cost');
        assert.ok(bytes < 4 * payload + 12000, 'writes contain the active batch and bounded metadata, never the retained batches');
        assert.ok(changedFiles(before, queued).length <= 2 && changedFiles(queued, after).length <= 3, 'unrelated ciphertext files stay byte-identical');
        assert.equal(after['/device-store/session.rec'], before['/device-store/session.rec'], 'outbox writes never rewrite drafts/idle');
        const allowed = new Set(['outbox-index', `outbox-slot-${active}`, ...(n > cap ? [`outbox-slot-${previous.slots[0]}`] : [])]);
        assert.ok(writes.every(({ ns, id }) => ns === inboxNamespace && allowed.has(id)), 'only the active, index and explicitly evicted slot may be written');
      }
    }
    const index = s.get(inboxNamespace, storage.outboxIndexId);
    assert.ok(index.nextSlot <= cap + 1, 'slots and tombstones are reused; lifetime sends do not create lifetime files');
    const inboxFiles = (await filesUnder(f.s.dir)).filter(({ path }) => path.includes('/inbox/') && path.endsWith('.rec'));
    assert.equal(inboxFiles.length, index.nextSlot + 1, 'exactly the allocated slots and one index on disk');
    const expected = m.history();
    const reopened = await f.restart();
    assert.deepEqual(reopened.history(), expected, 'complete frozen batches survive an offline restart');
    assert.deepEqual(reopened.history().sent.map((e) => e.id), Array.from({ length: cap }, (_, i) => `full-${total - cap + i + 1}`));
    assert.ok(reopened.history().sent.every((e) => e.messages.length === count && Object.isFrozen(e.messages[0])));
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 RED draft write isolation: saturated legacy history compacts without sending, then draft replace/clear writes stay small', async (t) => {
  const f = await fixture();
  try {
    const entries = Array.from({ length: 70 }, (_, n) => legacyEntry(`legacy-${n}`, 'sent', n));
    await legacy(f.store(), entries);
    const m = f.mailbox();
    await m.saveDraft('conv', 'before', 1); // Direct callers prepare too; no enqueue/flush is needed for migration.
    const before = await snapshotTree(f.s.dir);
    for (const [text, timestamp] of [['second', 2], ['third!', 3], ['', 4]]) {
      const previous = await snapshotTree(f.s.dir);
      await m.saveDraft('conv', text, timestamp);
      const next = await snapshotTree(f.s.dir), bytes = rewrittenBytes(previous, next);
      t.diagnostic(`draft=${timestamp}, rewritten ciphertext bytes=${bytes}`);
      assert.ok(bytes < 4096, 'draft writes exclude every retained sent payload');
      assert.deepEqual(changedFiles(previous, next), ['/device-store/session.rec']);
    }
    assert.deepEqual(m.history().sent, entries.slice(-64));
    assert.deepEqual(m.drafts(), []);
    assert.ok(sessionBytes(before) < 4096);
    const reopened = await f.restart();
    assert.deepEqual(reopened.history().sent, entries.slice(-64)); assert.deepEqual(reopened.drafts(), []);
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 RED idle write isolation: prepared saturated history never participates in renewal/high-water session writes', async (t) => {
  const f = await fixture();
  try {
    const entries = Array.from({ length: 70 }, (_, n) => legacyEntry(`idle-${n}`, 'sent', n));
    await legacy(f.store(), entries);
    // main.ts's barrier, before publishing the store to idle's ports. Conditional only to make the pre-fix proof behavioral.
    if (storage.prepareMailboxStore) await storage.prepareMailboxStore(f.store());
    let wall = 1800000000000, mono = 0;
    const ports = { linked: () => true, read: () => f.store().get(idleUseNamespace, idleUseRecordId),
      write: (r) => f.store().put(idleUseNamespace, idleUseRecordId, r), now: () => wall, monotonic: () => mono,
      expire: async () => { assert.fail('a renewal is not an expiry'); } };
    const idle = createIdleExpiry(ports);
    await idle.recordUse();
    for (let n = 0; n < 3; n++) {
      const before = await snapshotTree(f.s.dir);
      wall += 1000; mono += 1000;
      await idle.recordUse(); wall += 1000; mono += 1000; await idle.check();
      const after = await snapshotTree(f.s.dir);
      t.diagnostic(`idle=${n}, session ciphertext bytes=${sessionBytes(after)}`);
      assert.ok(sessionBytes(after) < 4096, 'idle persistence is independent of retained full batches');
      assert.deepEqual(changedFiles(before, after), ['/device-store/session.rec']);
      assert.equal(ports.read().lastUseAt, wall - 1000); assert.equal(ports.read().highWater, wall);
    }
    const reopened = await f.restart();
    assert.deepEqual(reopened.history().sent, entries.slice(-64));
    assert.deepEqual(createIdleExpiry(ports).status(), { state: 'ok', daysLeft: 45 });
  } finally { await f.cleanup(); }
});

function migrationEntries() {
  const entries = Array.from({ length: 70 }, (_, n) => legacyEntry(`migrated-${n}`, 'sent', 70 - n));
  // Retention follows insertion order, not timestamps. All unsent entries, including the full group batch, survive.
  const group = { ...legacyEntry('group-history'), messages: fullBatch(3).map((m) => ({ destinationAci: recipient, ...m })), group: true };
  entries.splice(1, 0, legacyEntry('parked', 'parked'));
  entries.splice(4, 0, legacyEntry('pending', 'pending'));
  entries.push(group);
  return entries;
}
const retainedEntries = (entries) => {
  const kept = new Set(entries.filter((e) => e.state === 'sent').slice(-64).map((e) => e.id));
  return entries.filter((e) => e.state !== 'sent' || kept.has(e.id));
};
for (const [boundary, match] of [
  ['first copy', (_ns, id) => id === 'outbox-slot-0'],
  ['last copy', (_ns, id) => id === 'outbox-slot-65'],
  ['index authority commit', (_ns, id, v) => id === 'outbox-index' && v.retireLegacy],
  ['legacy retirement', (ns, id) => ns === mailboxNamespace && id === outboxRecordId],
  ['retirement completion', (_ns, id, v) => id === 'outbox-index' && !v.retireLegacy],
]) for (const side of ['before', 'after']) test(`MSGR-11.120 migration interruption ${side} ${boundary}: complete history and sent markers survive`, async () => {
  const f = await fixture();
  try {
    const entries = migrationEntries(), expected = retainedEntries(entries), s = f.store();
    await legacy(s, entries);
    let armed = true;
    const adapter = { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id), put: async (ns, id, value) => {
      const fail = armed && match(ns, id, value); if (fail) armed = false;
      if (fail && side === 'before') throw new Error('controlled interruption');
      await s.put(ns, id, value);
      if (fail && side === 'after') throw new Error('controlled interruption');
    } };
    await assert.rejects(storage.prepareMailboxStore(adapter), /controlled interruption/);
    // Both the same-process retry and a process restart must recover from a possibly landed authority switch.
    assert.deepEqual(createMailbox(() => adapter).outbox(), expected);
    const m = await f.restart();
    await storage.prepareMailboxStore(f.store());
    assert.deepEqual(m.outbox(), expected);
    assert.deepEqual(f.store().get(mailboxNamespace, outboxRecordId), { format: outboxFormat, entries: [] });
    const before = await snapshotTree(f.s.dir);
    await storage.prepareMailboxStore(f.store());
    const known = expected.find((e) => e.state === 'sent');
    assert.deepEqual(await m.enqueue(known), known, 'retained sent id stays idempotent');
    assert.deepEqual(await snapshotTree(f.s.dir), before, 'preparation and known-id enqueue write nothing once complete');
    const sends = [];
    await m.flush(async (e) => { sends.push(e); return sent(); });
    assert.deepEqual(sends.map((e) => e.id), ['pending'], 'no acknowledged or parked entry becomes pending after migration');
    assert.ok(m.history().sent.every((e) => e.messages.length === 50));
  } finally { await f.cleanup(); }
});

for (const [boundary, match] of [
  ['retention index commit', (_ns, id, v) => id === 'outbox-index' && v.free.length > 0],
  ['evicted slot clearing', (_ns, id, v) => id.startsWith('outbox-slot-') && v.entry === null],
]) for (const side of ['before', 'after']) for (const recovery of ['retry', 'restart']) test(`MSGR-11.120 durable sent marker followed by failure ${side} ${boundary}: ${recovery} never resends`, async () => {
  const f = await fixture();
  try {
    const entries = Array.from({ length: 64 }, (_, n) => legacyEntry(`kept-${n}`)), s = f.store();
    entries.push(legacyEntry('last-pending', 'pending'));
    await legacy(s, entries); await storage.prepareMailboxStore(s);
    let armed = true;
    const adapter = { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id), put: async (ns, id, v) => {
      const fail = armed && match(ns, id, v); if (fail) armed = false;
      if (fail && side === 'before') throw new Error('maintenance failed');
      await s.put(ns, id, v); if (fail && side === 'after') throw new Error('maintenance failed');
    } };
    const m = createMailbox(() => adapter), sends = [];
    await assert.rejects(m.flush(async (e) => { sends.push(e.id); return sent(); }), /maintenance failed/);
    assert.equal(m.outbox().find((e) => e.id === 'last-pending').state, 'sent', 'the successful marker is authoritative even when maintenance failed');
    // Reopen BEFORE any maintenance retry in the restart case: otherwise the in-process flush repairs the interrupted
    // disk state and the reopen proves only an already-clean store.
    const recovered = recovery === 'restart' ? await f.restart() : m;
    assert.equal(recovered.outbox().find((e) => e.id === 'last-pending').state, 'sent');
    await recovered.flush(async (e) => { sends.push(e.id); return sent(); });
    assert.deepEqual(sends, ['last-pending']);
    const reopened = await f.restart(); await storage.prepareMailboxStore(f.store());
    assert.deepEqual(reopened.history().sent.map((e) => e.id), [...entries.slice(1, -1).map((e) => e.id), 'last-pending']);
    await flushWithoutSends(reopened);
    assert.equal(f.store().get(inboxNamespace, storage.outboxSlotId(0)).entry, null, 'interrupted clearing resumes');
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 failed slot cleanup blocks enqueue publication until cleanup resumes, then reuses the retired slot', async () => {
  const f = await fixture();
  try {
    const s = f.store(), entries = Array.from({ length: 64 }, (_, n) => legacyEntry(`cleanup-${n}`));
    entries.push(legacyEntry('acknowledged', 'pending'));
    await legacy(s, entries); await storage.prepareMailboxStore(s);
    const adapter = { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id), put: async (ns, id, value) => {
      if (id.startsWith('outbox-slot-') && value.entry === null) throw new Error('cleanup unavailable');
      await s.put(ns, id, value);
    } };
    const m = createMailbox(() => adapter), sends = [];
    await assert.rejects(m.flush(async (e) => { sends.push(e.id); return sent(); }), /cleanup unavailable/);
    const index = s.get(inboxNamespace, storage.outboxIndexId);
    assert.deepEqual(index.free, [0], 'the retired payload is unreferenced and its cleanup remains tracked');
    assert.equal(m.outbox().find((e) => e.id === 'acknowledged').state, 'sent');
    const input = legacyEntry('next-send', 'pending'), interrupted = await snapshotTree(f.s.dir);
    await assert.rejects(m.enqueue(input), /cleanup unavailable/);
    assert.deepEqual(await snapshotTree(f.s.dir), interrupted, 'failed cleanup cannot allocate or publish another payload');
    assert.equal(m.outbox().some((e) => e.id === input.id), false);

    const restarted = await f.restart();
    assert.deepEqual(await restarted.enqueue(input), input, 'a mutation resumes cleanup after reopening');
    const reused = f.store().get(inboxNamespace, storage.outboxIndexId);
    assert.equal(reused.nextSlot, index.nextSlot, 'recovery reuses a slot instead of growing the allocation');
    assert.equal(reused.slots.at(-1), 0); assert.deepEqual(reused.free, []);
    assert.deepEqual(f.store().get(inboxNamespace, storage.outboxSlotId(0)).entry, input);
    await restarted.flush(async (e) => { sends.push(e.id); return sent(); });
    assert.deepEqual(sends, ['acknowledged', 'next-send'], 'the landed sent marker is never delivered again');
  } finally { await f.cleanup(); }
});

for (const [boundary, match] of [
  ['slot reservation', (id, v) => id === storage.outboxIndexId && v.slots.length === 0 && v.free.length === 1],
  ['payload write', (id, v) => id === storage.outboxSlotId(0) && v.entry?.state === 'pending'],
  ['index publication', (id, v) => id === storage.outboxIndexId && v.slots.length === 1],
]) for (const side of ['before', 'after']) for (const recovery of ['retry', 'restart']) test(`MSGR-11.120 failed enqueue publication ${side} ${boundary}: ${recovery} on the same id leaves no orphan slots`, async () => {
  const f = await fixture();
  try {
    const s = f.store(); await storage.prepareMailboxStore(s);
    let armed = true;
    const adapter = { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id), put: async (ns, id, v) => {
      const fail = armed && match(id, v); if (fail) armed = false;
      if (fail && side === 'before') throw new Error('publication failed');
      await s.put(ns, id, v); if (fail && side === 'after') throw new Error('publication failed');
    } };
    const m = createMailbox(() => adapter), input = legacyEntry('retry-id', 'pending');
    await assert.rejects(m.enqueue(input), /publication failed/);
    const published = boundary === 'index publication' && side === 'after';
    assert.equal(m.outbox().length, published ? 1 : 0, 'cache reflects only the landed index');
    const recovered = recovery === 'restart' ? await f.restart() : m;
    assert.deepEqual(await recovered.enqueue(input), input);
    const beforeKnown = await snapshotTree(f.s.dir);
    assert.deepEqual(await recovered.enqueue(input), input, 'a retained id is idempotent after recovery');
    assert.deepEqual(await snapshotTree(f.s.dir), beforeKnown, 'the idempotent retry writes nothing');
    const restarted = await f.restart();
    assert.deepEqual(restarted.outbox(), [input]);
    const index = f.store().get(inboxNamespace, storage.outboxIndexId);
    assert.equal(index.nextSlot, 1); assert.deepEqual(index.free, []);
    const files = (await filesUnder(f.s.dir)).filter(({ path }) => path.includes('/inbox/') && path.endsWith('.rec'));
    assert.equal(files.length, 2, 'only the published payload and index remain, with no untracked slot');
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 failed state write leaves the cache unchanged; a landed but rejected marker is reloaded as sent', async () => {
  const f = await fixture();
  try {
    const s = f.store(), input = legacyEntry('cache-id', 'pending');
    const m = f.mailbox(); await m.enqueue(input);
    let side = 'before';
    const adapter = { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id), put: async (ns, id, v) => {
      if (v?.entry?.state === 'sent' && side === 'before') throw new Error('marker failed');
      await s.put(ns, id, v); if (v?.entry?.state === 'sent' && side === 'after') throw new Error('marker failed');
    } };
    const faulty = createMailbox(() => adapter), before = faulty.outbox();
    await assert.rejects(faulty.flush(sendSent), /marker failed/);
    assert.deepEqual(faulty.outbox(), before);
    side = 'after'; await assert.rejects(faulty.flush(sendSent), /marker failed/);
    assert.equal(faulty.outbox()[0].state, 'sent');
    side = null; await flushWithoutSends(faulty);
  } finally { await f.cleanup(); }
});

const indexRecord = (slots, free = [], nextSlot = slots.length + free.length) => ({ format: 'msgr-outbox-index/1', slots, free, nextSlot, retireLegacy: false });
for (const [name, seed] of [
  ['malformed legacy, including an entry retention would drop', (s) => legacy(s, [{ ...legacyEntry('bad'), messages: [] }, ...Array.from({ length: 64 }, (_, n) => legacyEntry(`good-${n}`))])],
  ['duplicate legacy ids', (s) => legacy(s, [legacyEntry('same'), legacyEntry('same')])],
  ['malformed index', (s) => s.put(inboxNamespace, 'outbox-index', indexRecord([0, 0]))],
  ['index with an impossible allocation range', (s) => s.put(inboxNamespace, 'outbox-index', indexRecord([], [], Number.MAX_SAFE_INTEGER))],
  ['missing referenced entry', (s) => s.put(inboxNamespace, 'outbox-index', indexRecord([0]))],
  ['cleared referenced entry', async (s) => { await s.put(inboxNamespace, 'outbox-slot-0', { format: 'msgr-outbox-slot/1', entry: null }); await s.put(inboxNamespace, 'outbox-index', indexRecord([0])); }],
  ['duplicate indexed entry ids', async (s) => {
    for (const slot of [0, 1]) await s.put(inboxNamespace, storage.outboxSlotId(slot), { format: storage.outboxSlotFormat, entry: legacyEntry('same') });
    await s.put(inboxNamespace, storage.outboxIndexId, indexRecord([0, 1]));
  }],
  ['malformed referenced entry', async (s) => { await s.put(inboxNamespace, 'outbox-slot-0', { format: 'msgr-outbox-slot/1', entry: { ...legacyEntry('bad'), state: 'delivered' } }); await s.put(inboxNamespace, 'outbox-index', indexRecord([0])); }],
  ['malformed cleanup entry', async (s) => { await s.put(inboxNamespace, 'outbox-slot-0', { content: 'off-schema' }); await s.put(inboxNamespace, 'outbox-index', indexRecord([], [0])); }],
  ['conflicting migration copy', async (s) => { await legacy(s, [legacyEntry('expected')]); await s.put(inboxNamespace, 'outbox-slot-0', { format: 'msgr-outbox-slot/1', entry: legacyEntry('other') }); }],
]) test(`MSGR-11.120 fail closed: ${name} remains untouched and publishes no partial history`, async () => {
  const f = await fixture();
  try {
    await seed(f.store()); const before = await snapshotTree(f.s.dir), m = f.mailbox();
    assert.throws(() => m.outbox(), /mailbox unreadable/); assert.throws(() => m.history(), /mailbox unreadable/);
    await assert.rejects(storage.prepareMailboxStore(f.store()), /mailbox unreadable/);
    await assert.rejects(m.saveDraft('conv', 'no mutation', 1), /mailbox unreadable/);
    await assert.rejects(m.enqueue(legacyEntry('new', 'pending')), /mailbox unreadable/);
    assert.deepEqual(await snapshotTree(f.s.dir), before);
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 committed index is authoritative: stale legacy entries are never merged back, including before retirement completes', async () => {
  const f = await fixture();
  try {
    const s = f.store(), acknowledged = legacyEntry('acknowledged'), pending = legacyEntry('pending', 'pending');
    // Reproduce an authority commit with legacy retirement still outstanding. The old namespace is deliberately stale:
    // merging it would revive a sent entry as pending and resurrect an entry that the index does not retain.
    await legacy(s, [{ ...acknowledged, state: 'pending' }, legacyEntry('retired')]);
    for (const [slot, entry] of [acknowledged, pending].entries()) {
      await s.put(inboxNamespace, storage.outboxSlotId(slot), { format: storage.outboxSlotFormat, entry });
    }
    await s.put(inboxNamespace, storage.outboxIndexId, { ...indexRecord([0, 1]), retireLegacy: true });
    const m = await f.restart();
    assert.deepEqual(m.outbox(), [acknowledged, pending], 'only complete indexed entries are published');
    await storage.prepareMailboxStore(f.store());
    assert.deepEqual(f.store().get(mailboxNamespace, outboxRecordId), { format: outboxFormat, entries: [] });
    const sends = [];
    await m.flush(async (entry) => { sends.push(entry.id); return sent(); });
    assert.deepEqual(sends, ['pending'], 'stale pending state and retired legacy entries never reach delivery');
    const expected = m.history();
    // Once retirement completed, even an unreadable legacy record is irrelevant and must remain untouched.
    await f.store().put(mailboxNamespace, outboxRecordId, { format: 'obsolete' });
    const reopened = await f.restart(), before = await snapshotTree(f.s.dir);
    await storage.prepareMailboxStore(f.store());
    assert.deepEqual(reopened.history(), expected);
    await flushWithoutSends(reopened);
    assert.deepEqual(await snapshotTree(f.s.dir), before, 'no fallback or repair-by-overwrite of retired legacy data');
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 concurrent preparation and mailbox mutations share one migration queue for the opened store', async () => {
  const f = await fixture();
  let release;
  const operations = [];
  try {
    const s = f.store(), entries = [legacyEntry('sent'), legacyEntry('waiting', 'pending')], writes = [];
    await legacy(s, entries);
    let enter;
    const entered = new Promise((resolve) => { enter = resolve; }), held = new Promise((resolve) => { release = resolve; });
    const adapter = { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id), put: async (ns, id, value) => {
      if (id === storage.outboxSlotId(0)) { enter(); await held; }
      await s.put(ns, id, value); writes.push({ ns, id });
    } };
    operations.push(storage.prepareMailboxStore(adapter));
    await within(entered, 'shared migration first copy entered');
    const first = createMailbox(() => adapter), second = createMailbox(() => adapter);
    const input = legacyEntry('new', 'pending', 0);
    operations.push(first.enqueue(input), second.saveDraft('conv', 'queued draft', 1), storage.prepareMailboxStore(adapter));
    release(); await within(Promise.all(operations), 'shared preparation and mailbox mutations completed');
    assert.deepEqual(first.outbox(), [...entries, input]);
    assert.deepEqual(second.outbox(), first.outbox(), 'facades share the committed cache');
    assert.deepEqual(second.drafts(), [{ conversationId: 'conv', text: 'queued draft', updatedAt: 1 }]);
    for (const slot of [0, 1]) assert.equal(writes.filter(({ id }) => id === storage.outboxSlotId(slot)).length, 1, 'each legacy payload copied once');
    assert.equal(writes.filter(({ ns, id }) => ns === mailboxNamespace && id === outboxRecordId).length, 1, 'legacy retired once');
    const restarted = await f.restart();
    assert.deepEqual(restarted.outbox(), [...entries, input]);
    const sends = [];
    await restarted.flush(async (entry) => { sends.push(entry.id); return sent(); });
    assert.deepEqual(sends, ['waiting', 'new'], 'concurrent preparation preserves pending insertion order');
  } finally {
    release?.(); await within(Promise.allSettled(operations), 'shared migration operations settled before cleanup');
    await f.cleanup();
  }
});

test('MSGR-11.120 preparation and enqueue/flush preserve store identity across relink and concurrent writes', async () => {
  const f = await fixture(), other = await freshStore();
  let release, answer, first, draft, queued;
  try {
    const s = f.store(); await legacy(s, [legacyEntry('old-sent')]);
    let enter; const entered = new Promise((r) => { enter = r; }), held = new Promise((r) => { release = r; });
    const adapter = { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id), put: async (ns, id, v) => {
      if (id === 'outbox-slot-0') { enter(); await held; } await s.put(ns, id, v);
    } };
    let current = adapter;
    const m = createMailbox(() => current); draft = m.saveDraft('old', 'must not reach relink', 1);
    const refused = assert.rejects(draft, /device store changed/);
    await within(entered, 'migration copy entered');
    queued = m.enqueue(legacyEntry('old-queued', 'pending'));
    const queuedRefused = assert.rejects(queued, /device store changed/);
    current = other.store; release(); await refused; await queuedRefused;
    assert.deepEqual(m.outbox(), [], 'no stale cache appears on the replacement store');
    assert.equal(other.store.get(mailboxNamespace, 'drafts'), undefined);
    assert.equal(s.get(inboxNamespace, storage.outboxIndexId), undefined, 'old migration did not publish after replacement');
    await m.enqueue(legacyEntry('new-a', 'pending'));
    let sendEntered; const sentGate = new Promise((r) => { answer = r; }), sending = new Promise((r) => { sendEntered = r; });
    first = m.flush(async () => { sendEntered(); return sentGate; });
    assert.equal(m.flush(sendSent), first, 'concurrent flush joins the same operation');
    await within(sending, 'first pending send entered');
    await m.enqueue(legacyEntry('new-b', 'pending')); answer(sent()); await within(first, 'flush marker landed');
    assert.deepEqual(m.outbox().map((e) => [e.id, e.state]), [['new-a', 'sent'], ['new-b', 'pending']], 'an enqueue while network awaits cannot be overwritten by the marker');
    await m.flush(sendSent);
    current = adapter; await storage.prepareMailboxStore(adapter);
    assert.deepEqual(m.history().sent.map((e) => e.id), ['old-sent'], 'returning to a store reloads its own authority');
  } finally {
    release?.(); answer?.(sent());
    await within(Promise.allSettled([draft, first, queued]), 'held mailbox operations settled before cleanup');
    await other.cleanup(); await f.cleanup();
  }
});

test('MSGR-11.120 complete entry records retain AES-GCM authentication, HMAC binding and ciphertext-only storage', async () => {
  for (const mode of ['tamper', 'rebind']) {
    const f = await fixture();
    try {
      const input = legacyEntry('private-entry-canary', 'pending'); await f.mailbox().enqueue(input);
      assert.deepEqual(await scanForSecrets(f.s.dir, [input.id, input.messages[0].content, recipient, ...f.s.secret.spy.wrappedKeys]), []);
      const files = (await filesUnder(f.s.dir)).filter(({ path }) => path.includes('/inbox/') && path.endsWith('.rec'));
      assert.equal(files.length, 2);
      if (mode === 'tamper') { const bytes = Buffer.from(files[0].bytes); bytes[bytes.length - 1] ^= 1; await writeFile(files[0].path, bytes); }
      else await writeFile(files[0].path, files[1].bytes);
      f.store().close(); const before = await snapshotTree(f.s.dir), opened = await openDeviceStore(f.s.dir, f.s.secret.store);
      assert.deepEqual([opened.ok, opened.reason], [false, 'store-unreadable']);
      assert.deepEqual(await snapshotTree(f.s.dir), before);
    } finally { await f.cleanup(); }
  }
});

test('MSGR-11.120 relink during a sent-marker write cannot publish old entries into the replacement cache', async () => {
  const f = await fixture(), other = await freshStore();
  let release, flushing;
  try {
    const s = f.store(); await f.mailbox().enqueue(legacyEntry('old-pending', 'pending'));
    let enter; const entered = new Promise((r) => { enter = r; }), held = new Promise((r) => { release = r; });
    const adapter = { ids: (ns) => s.ids(ns), get: (ns, id) => s.get(ns, id), put: async (ns, id, v) => {
      if (v?.entry?.state === 'sent') { enter(); await held; } await s.put(ns, id, v);
    } };
    let current = adapter;
    const m = createMailbox(() => current);
    flushing = m.flush(sendSent); const refused = assert.rejects(flushing, /device store changed/);
    await within(entered, 'old store sent-marker write entered');
    current = other.store;
    assert.deepEqual(m.history().sent, [], 'prime the replacement cache before the old write lands');
    release(); await refused;
    assert.deepEqual(m.outbox(), [], 'no old entries or markers appear on the new link');
    assert.equal(other.store.get(inboxNamespace, storage.outboxIndexId), undefined, 'the old operation did not mutate the replacement store');
    current = adapter;
    assert.equal(m.outbox()[0].state, 'sent', 'the landed old-store marker stays authoritative');
    await flushWithoutSends(m);
  } finally {
    release?.(); await within(Promise.allSettled([flushing]), 'sent-marker write settled before cleanup');
    await other.cleanup(); await f.cleanup();
  }
});

test('MSGR-11.120 compiled startup awaits preparation before publishing the store, sweeping or creating consumers; failure closes and refuses', async () => {
  const main = await readFile(new URL('../dist/main/main.js', import.meta.url), 'utf8');
  const start = main.indexOf('async function composeLink'), barrier = main.indexOf('await prepareMailboxStore(opened.store)', start);
  assert.ok(start >= 0 && barrier > start);
  for (const use of ['openStore = opened.store', 'await disappearing.sweepNow()', 'link = createLinkFlow(', 'void initialSync.start()', 'void prekeys.kick()']) {
    assert.ok(main.indexOf(use, start) > barrier, use);
  }
  assert.match(main.slice(barrier, main.indexOf('openStore = opened.store', barrier)), /catch\s*\{[\s\S]*opened.store.close\(\)[\s\S]*deviceStoreOpen = null[\s\S]*openStore = null[\s\S]*staticLinkFlow\('failed', 'store'\)/);
});
