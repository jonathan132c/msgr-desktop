// MSGR-11.120-DESKTOP: sent history leaves the single-file `session` namespace. Every outbox, draft, idle and chat-activity
// write re-seals that whole namespace, so retaining up to maxSentHistory sent entries of up to maxBatchMessages ciphertexts
// in session/outbox made each of those writes carry them. The sent entries now live in bounded per-record
// inbox/outbox-sent-NNNNNNNN segments; history(), outbox() and pending delivery keep their contracts. Everything here runs
// through the REAL createMailbox over the REAL encrypted device store (controlled secret-store fake), reopened as a restart.
// The first test is the signal: it imports only what the base exports, so it can be run red on the base
// (fixtures/delivery/prefix-red-msgr-11-120.mjs, retained as fixtures/delivery/retained/msgr-11-120-prefix-red.log).
import test from 'node:test';
import assert from 'node:assert/strict';
import { filesUnder, scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';
import { openDeviceStore } from '../dist/main/device-store.js';
import * as outbox from '../dist/main/outbox.js';
import { maxBatchMessages } from '../dist/main/delivery-codec.js';
import { freshStore } from './fixtures/provisioning/flow.mjs';
import { batch, recipient } from './fixtures/delivery/harness.mjs';

const { createMailbox, inboxNamespace, mailboxNamespace, maxSentHistory, outboxFormat, outboxRecordId } = outbox;
/** One entry's batch at the codec's maximum: maxBatchMessages ciphertexts, one per recipient device. */
const wide = (n) => Array.from({ length: maxBatchMessages }, (_, d) => batch(n, d + 1)[0]);
const entry = (id, state, n = 1) => ({ id, destinationAci: recipient, timestamp: n, messages: batch(n), state, reason: null });

async function fixture() {
  const s = await freshStore();
  let store = s.store;
  const sends = [];
  const recording = async (e) => { sends.push(e.id); return { kind: 'sent' }; };
  return { s, sends, recording, mailbox: () => createMailbox(() => store),
    restart: async () => { store.close(); const opened = await openDeviceStore(s.dir, s.secret.store); assert.equal(opened.ok, true); store = opened.store; return createMailbox(() => store); },
    store: () => store, cleanup: async () => { store.close(); await s.cleanup(); } };
}
/** The sealed single-file session namespace on disk (outbox, drafts, idle record, chat activity share it). */
const sessionFileBytes = async (dir) => {
  const files = (await filesUnder(dir)).filter((f) => f.path.endsWith('session.rec'));
  assert.equal(files.length, 1, 'one sealed session namespace file');
  return files[0].bytes.length;
};
const sentIds = (store) => store.ids(inboxNamespace).filter((id) => id.startsWith('outbox-sent-')).sort();
const recorder = (store, puts) => ({ ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id),
  put: (ns, id, v) => { puts.push(`${ns}/${id}`); return store.put(ns, id, v); } });

test('MSGR-11.120 signal: sent entries of maximal batches leave session/outbox, so a later draft write re-seals a flat session namespace while history() keeps the newest sent entries in order', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox(), total = maxSentHistory + 16, sizes = [];
    for (let n = 1; n <= total; n++) {
      await m.enqueue({ id: `s${n}`, destinationAci: recipient, timestamp: n, messages: wide(n) });
      assert.deepEqual(await m.flush(f.recording), { sent: 1, parked: 0, stopped: null, advice: null });
      await m.saveDraft('conv-1', 'the same draft', 1000 + n);
      sizes.push(await sessionFileBytes(f.s.dir));
    }
    assert.equal(sizes[total - 1], sizes[0], `the sealed session file after ${total} sent maximal batches is as large as after one (sizes ${sizes[0]} .. ${sizes[total - 1]})`);
    const record = f.store().get(mailboxNamespace, outboxRecordId);
    assert.deepEqual(record.entries.filter((e) => e.state === 'sent').map((e) => e.id), [], 'session/outbox retains no sent entry');
    const newest = Array.from({ length: maxSentHistory }, (_, i) => `s${total - maxSentHistory + i + 1}`);
    assert.deepEqual(m.history().sent.map((e) => e.id), newest, 'history() still holds exactly the newest sent entries, oldest first');
    const restarted = await f.restart();
    assert.deepEqual(restarted.history().sent.map((e) => [e.id, e.state, e.messages.length]), newest.map((id) => [id, 'sent', maxBatchMessages]),
      'the sent history survives a restart with every ciphertext');
    assert.deepEqual(restarted.drafts().map((d) => d.text), ['the same draft']);
    assert.deepEqual(await restarted.flush(f.recording), { sent: 0, parked: 0, stopped: null, advice: null }, 'nothing is sent twice');
    assert.equal(new Set(f.sends).size, total);
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 a draft write keeps the cached outbox view (no rebuild); an outbox write still replaces it', async () => {
  const f = await fixture();
  try {
    const m = f.mailbox();
    for (let n = 1; n <= 3; n++) await m.enqueue({ id: `s${n}`, destinationAci: recipient, timestamp: n, messages: batch(n) });
    await m.flush(f.recording);
    await m.enqueue({ id: 'p', destinationAci: recipient, timestamp: 4, messages: batch(4) });
    const all = m.outbox(), sent = m.history().sent;
    await m.saveDraft('conv-1', 'a draft', 10);
    assert.equal(m.outbox(), all, 'outbox() after a draft save is the same cached array (the view was not rebuilt)');
    assert.equal(m.history().sent, sent, 'history().sent after a draft save is the same cached array');
    assert.deepEqual(m.drafts().map((d) => d.text), ['a draft']);
    await m.enqueue({ id: 'q', destinationAci: recipient, timestamp: 5, messages: batch(5) });
    assert.notEqual(m.outbox(), all, 'positive control: an outbox write invalidates the view');
    assert.deepEqual(m.outbox().map((e) => e.id), ['s1', 's2', 's3', 'p', 'q']);
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 a sent transition writes the sent segment first, then session/outbox; segments stay bounded, evicted ones are null tombstones, and the per-record files are sealed', async () => {
  const f = await fixture();
  try {
    const puts = [], recorded = recorder(f.store(), puts), m = createMailbox(() => recorded), total = 2 * maxSentHistory + 3;
    await m.enqueue({ id: 'parked', destinationAci: recipient, timestamp: 0, messages: batch(0) });
    await m.flush(async () => ({ kind: 'refused' }));
    for (let n = 1; n <= total; n++) {
      await m.enqueue({ id: `s${n}`, destinationAci: recipient, timestamp: n, messages: batch(n) });
      puts.length = 0;
      await m.flush(f.recording);
      const outboxAt = puts.indexOf(`${mailboxNamespace}/${outboxRecordId}`);
      assert.equal(outboxAt, puts.length - 1, `send ${n}: session/outbox is the last write (${puts.join(', ')})`);
      assert.ok(puts.slice(0, outboxAt).every((p) => p.startsWith(`${inboxNamespace}/outbox-sent-`)) && outboxAt >= 1 && outboxAt <= 2,
        `send ${n}: one segment append, at most one eviction rewrite before it (${puts.join(', ')})`);
    }
    const store = f.store(), ids = sentIds(store);
    const live = ids.map((id) => store.get(inboxNamespace, id)).filter((v) => v !== null);
    assert.ok(live.every((v) => v.format === outbox.sentFormat && v.entries.length > 0 && v.entries.length <= outbox.sentSegmentEntries));
    assert.equal(live.reduce((n, v) => n + v.entries.length, 0), maxSentHistory, 'exactly maxSentHistory entries are retained');
    assert.ok(ids.slice(0, ids.length - live.length).every((id) => store.get(inboxNamespace, id) === null), 'evicted segments are null tombstones before the live ones');
    assert.deepEqual(ids, ids.map((_, i) => outbox.sentSegmentId(i)), 'contiguous segment ids from zero');
    assert.deepEqual(store.get(mailboxNamespace, outboxRecordId).entries.map((e) => [e.id, e.state]), [['parked', 'parked']], 'the parked entry stays, never dropped');
    assert.deepEqual(await scanForSecrets(f.s.dir, [batch(total)[0].content, 'outbox-sent', outbox.sentFormat]), [], 'no ciphertext, record id or format in plaintext');
    const restarted = await f.restart();
    assert.deepEqual(restarted.history().sent.map((e) => e.id), Array.from({ length: maxSentHistory }, (_, i) => `s${total - maxSentHistory + i + 1}`));
    assert.deepEqual(restarted.counts(), { pending: 0, parked: 1 });
    assert.deepEqual(restarted.outbox().map((e) => e.id), ['parked', ...restarted.history().sent.map((e) => e.id)], 'outbox() lists every entry oldest first');
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 migration: a legacy session/outbox holding sent entries reads as before, and the first save moves them to segments first, then rewrites session/outbox without them', async () => {
  const f = await fixture();
  try {
    const legacy = { format: outboxFormat, entries: [entry('a', 'sent', 1), entry('b', 'pending', 2), entry('c', 'sent', 3)] };
    await f.store().put(mailboxNamespace, outboxRecordId, legacy);
    const m = await f.restart();
    assert.deepEqual(m.history().sent.map((e) => e.id), ['a', 'c'], 'legacy sent entries are history before any migration');
    assert.deepEqual(m.outbox().map((e) => [e.id, e.state]), [['a', 'sent'], ['b', 'pending'], ['c', 'sent']]);
    assert.deepEqual(sentIds(f.store()), [], 'reading writes nothing');
    const puts = [], recorded = recorder(f.store(), puts), w = createMailbox(() => recorded);
    await w.enqueue({ id: 'd', destinationAci: recipient, timestamp: 4, messages: batch(4) });
    assert.deepEqual(puts, [`${inboxNamespace}/${outbox.sentSegmentId(0)}`, `${mailboxNamespace}/${outboxRecordId}`], 'segment first, then ONE session/outbox rewrite');
    assert.deepEqual(f.store().get(mailboxNamespace, outboxRecordId).entries.map((e) => e.id), ['b', 'd']);
    assert.deepEqual(f.store().get(inboxNamespace, outbox.sentSegmentId(0)).entries.map((e) => e.id), ['a', 'c']);
    const restarted = await f.restart();
    assert.deepEqual(restarted.history().sent.map((e) => e.id), ['a', 'c']);
    assert.deepEqual(await restarted.flush(f.recording), { sent: 2, parked: 0, stopped: null, advice: null });
    assert.deepEqual(f.sends, ['b', 'd'], 'only the pending entries are sent');
    assert.deepEqual((await f.restart()).history().sent.map((e) => e.id), ['a', 'c', 'b', 'd']);
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 crash ordering: a stop after the sent-segment append but before the session/outbox rewrite loses nothing and doubles no history row', async () => {
  const f = await fixture();
  try {
    await f.mailbox().enqueue({ id: 'a', destinationAci: recipient, timestamp: 1, messages: batch(1) });
    const store = f.store();
    let failNext = true;
    const faulty = createMailbox(() => ({ ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id),
      put: async (ns, id, v) => { if (failNext && ns === mailboxNamespace && id === outboxRecordId) { failNext = false; throw new Error('power lost'); } await store.put(ns, id, v); } }));
    await assert.rejects(faulty.flush(f.recording), /power lost/);
    assert.deepEqual(store.get(inboxNamespace, outbox.sentSegmentId(0)).entries.map((e) => e.id), ['a'], 'the sent marker landed in its segment');
    const restarted = await f.restart();
    assert.deepEqual(restarted.outbox().map((e) => [e.id, e.state]), [['a', 'pending']], 'still pending (the named idempotence ceiling), still visible');
    assert.deepEqual(restarted.history().sent, [], 'a pending entry is not history');
    assert.deepEqual(restarted.counts(), { pending: 1, parked: 0 });
    await restarted.flush(f.recording);
    assert.deepEqual(f.sends, ['a', 'a'], 'the documented resend');
    assert.deepEqual(restarted.history().sent.map((e) => e.id), ['a'], 'ONE history row');
    const again = await f.restart();
    assert.deepEqual(again.history().sent.map((e) => e.id), ['a']);
    assert.deepEqual(f.store().get(inboxNamespace, outbox.sentSegmentId(0)).entries.map((e) => e.id), ['a'], 'the segment holds it once');
    assert.deepEqual(f.store().get(mailboxNamespace, outboxRecordId).entries, []);
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 fail closed: an off-schema, gapped or out-of-order sent segment refuses the mailbox and is never overwritten', async () => {
  const sentRecord = (...entries) => ({ format: outbox.sentFormat, entries });
  const cases = [
    ['a pending entry in a sent segment', [[0, sentRecord(entry('x', 'pending'))]]],
    ['a foreign format', [[0, { format: 'msgr-outbox-sent/2', entries: [entry('x', 'sent')] }]]],
    ['an extra field', [[0, { ...sentRecord(entry('x', 'sent')), extra: 1 }]]],
    ['an empty segment', [[0, sentRecord()]]],
    ['an oversized segment', [[0, sentRecord(...Array.from({ length: outbox.sentSegmentEntries + 1 }, (_, i) => entry(`x${i}`, 'sent')))]]],
    ['a duplicate id', [[0, sentRecord(entry('x', 'sent'))], [1, sentRecord(entry('x', 'sent'))]]],
    ['a gap', [[1, sentRecord(entry('x', 'sent'))]]],
    ['a tombstone after a live segment', [[0, sentRecord(entry('x', 'sent'))], [1, null]]],
  ];
  for (const [name, records] of cases) {
    const f = await fixture();
    try {
      for (const [n, value] of records) await f.store().put(inboxNamespace, outbox.sentSegmentId(n), value);
      await f.store().put(mailboxNamespace, outboxRecordId, { format: outboxFormat, entries: [entry('p', 'pending')] });
      const m = await f.restart(), before = await snapshotTree(f.s.dir);
      assert.throws(() => m.history(), /mailbox unreadable/, name);
      assert.throws(() => m.outbox(), /mailbox unreadable/, name);
      await assert.rejects(m.enqueue({ id: 'q', destinationAci: recipient, timestamp: 1, messages: batch(1) }), /mailbox unreadable/, name);
      await assert.rejects(m.flush(f.recording), /mailbox unreadable/, name);
      assert.deepEqual(f.sends, [], `${name}: nothing is sent`);
      assert.deepEqual(await snapshotTree(f.s.dir), before, `${name}: every record left exactly as found`);
    } finally { await f.cleanup(); }
  }
});
