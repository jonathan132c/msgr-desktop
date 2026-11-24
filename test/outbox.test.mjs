// MSGR-12.12-DESKTOP AC1/AC2: the encrypted local mailbox (src/main/outbox.ts) over the REAL encrypted device store
// (controlled secret-store fake). The sent marker, the guid dedup, parking and fail-closed reads are each proven against
// the bytes on disk by reopening the store, as a restart would.
import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotTree } from './fixtures/fake-secret-store.mjs';
import { openDeviceStore } from '../dist/main/device-store.js';
import { createMailbox, draftsFormat, inboxFormat, inboxNamespace, inboxSegmentChars, inboxSegmentEnvelopes, inboxSegmentId, mailboxNamespace, outboxFormat,
  outboxRecordId, parkReasons } from '../dist/main/outbox.js';
import { decodeGroupSendAnswer, maxContentBytes } from '../dist/main/delivery-codec.js';
import { httpsSendMessages } from '../dist/main/delivery-ports.js';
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

// A valid sealed history with one absent index. The full preceding segment makes the middle gap a rollover target.
async function gappedFixture(missing) {
  const f = await fixture(), later = [envelope(inboxSegmentEnvelopes + 2)];
  try {
    await f.store().put(inboxNamespace, inboxSegmentId(missing + 1), { format: inboxFormat, envelopes: later });
    if (missing > 0) await f.store().put(inboxNamespace, inboxSegmentId(0), { format: inboxFormat,
      envelopes: Array.from({ length: inboxSegmentEnvelopes }, (_, i) => envelope(i + 1)) });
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

// MSGR-11.146-DESKTOP: only canonical 8-digit inboxSegmentId() ids are segments. A stray id that merely starts with
// segment- and digits is an unrelated record: it neither counts toward the contiguity bound nor is ever rewritten.
for (const stray of ['segment-1', 'segment-123456789']) {
  test(`MSGR-11.146 stray non-canonical ${stray} is an unrelated record, not a gap`, async () => {
    const f = await fixture(), canonical = [envelope(1), envelope(2)], opaque = { record: 'opaque' };
    try {
      await f.store().put(inboxNamespace, inboxSegmentId(0), { format: inboxFormat, envelopes: canonical });
      await f.store().put(inboxNamespace, stray, opaque);
      const before = await snapshotTree(f.s.dir), m = await f.restart();
      assert.deepEqual(m.history().received, canonical, 'the canonical run reads whole');
      assert.deepEqual(await snapshotTree(f.s.dir), before, 'reading writes nothing');
      assert.equal(await m.receive(envelope(3)), 'stored');
      assert.deepEqual(f.store().get(inboxNamespace, inboxSegmentId(0)).envelopes, [...canonical, envelope(3)], 'appended to the canonical tail');
      const reopened = await f.restart();
      assert.deepEqual(reopened.history().received, [...canonical, envelope(3)]);
      assert.deepEqual(f.store().get(inboxNamespace, stray), opaque, 'the stray record is preserved verbatim');
      assert.equal(f.store().get(inboxNamespace, inboxSegmentId(1)), undefined, 'no segment opened for the stray');
    } finally { await f.cleanup(); }
  });
}

test('MSGR-11.146 control: a canonical gap beside a stray id still refuses history and receive', async () => {
  const f = await fixture();
  try {
    await f.store().put(inboxNamespace, inboxSegmentId(1), { format: inboxFormat, envelopes: [envelope(1)] });
    await f.store().put(inboxNamespace, 'segment-1', { record: 'opaque' });
    const before = await snapshotTree(f.s.dir), m = await f.restart(), store = f.store(), puts = [];
    const observed = { ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id),
      put: (ns, id, value) => { puts.push({ ns, id }); return store.put(ns, id, value); } };
    assert.throws(() => m.history(), /mailbox unreadable/, 'a canonical gap stays fail-closed');
    await assert.rejects(createMailbox(() => observed).receive(envelope(2)), /mailbox unreadable/);
    assert.deepEqual(puts, [], 'receive must not reach persistence');
    assert.deepEqual(await snapshotTree(f.s.dir), before, 'no sealed record is overwritten');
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
    const faulty = createMailbox(() => ({ ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id),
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
    assert.deepEqual(reads, ['session/outbox'], 'no inbox record exists at first read; later receives use the cache');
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
test('sent history is bounded: a long run of sends keeps only the newest sent entries, so each session-namespace write stays flat; pending and parked are never dropped (RED against an outbox that keeps every sent entry)', async () => {
  const f = await fixture();
  try {
    const store = f.store(), sizes = [];
    const recorded = { ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id),
      put: (ns, id, v) => { if (ns === mailboxNamespace && id === outboxRecordId) sizes.push(v.entries.length); return store.put(ns, id, v); } };
    const m = createMailbox(() => recorded), cap = 64, total = 3 * cap;
    await m.enqueue({ id: 'parked', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    await m.flush(async () => ({ kind: 'refused' }));
    for (let n = 1; n <= total; n++) {
      await m.enqueue({ id: `s${n}`, destinationAci: recipient, timestamp: n, messages: batch(n) });
      await m.flush(f.recording());
    }
    await m.enqueue({ id: 'waiting', destinationAci: recipient, timestamp: total + 1, messages: batch(1) });
    assert.ok(Math.max(...sizes) <= cap + 2, `every outbox write holds at most ${cap} sent entries plus the unsent ones (largest: ${Math.max(...sizes)})`);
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
