// MSGR-13.3-DESKTOP on-device search through the production paths: search.ts over a REAL encrypted device store whose history
// and index are written only by the production writer (fixtures/search/state.mjs), read through search-boundary.ts and the
// production dispatcher. Controlled: the clock (timer expiry vs explicit delete are separate cases) and the network edge
// (every outbound primitive is instrumented). The UI (field -> results -> navigation) is search-ui.test.mjs.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { readFile } from 'node:fs/promises';
import { chatRef } from '../dist/main/chats.js';
import { maxSentHistory } from '../dist/main/outbox.js';
import { createMessageSearch, historyRecordId, indexFormat, indexRecordId, manifestRecordId, maxResults, messageRef, searchNamespace, segmentSize, shardOf, tokenize } from '../dist/main/search.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { T, searchFixture, history, plaintextNeedles } from './fixtures/search/state.mjs';

const minute = 60_000;
// These recovery fixtures seal and decrypt 64 real receipts plus multi-segment encrypted history. Bound the whole
// scenario separately from each service wait; the regression limits are exact history reads/writes, not elapsed time.
const recoveryTimeoutMs = 300_000, recoverySettleMs = 180_000;
const refOf = (conversationId, id) => ({ chatRef: chatRef(conversationId), messageRef: messageRef(conversationId, id) });
const found = (hits) => hits.map((h) => ({ chatRef: h.chatRef, messageRef: h.messageRef }));
const results = async (f, text, scope = '') => {
  const run = await f.call('search.run', { text, chatRef: scope });
  return Promise.all(Array.from({ length: run.count }, (_, index) => f.call('search.result', { index })));
};

test('MSGR-14.25 native send state persists until a relay ack, moves the revision, and never revives an expired or deleted message', async () => {
  const f = await searchFixture();
  try {
    const conversationId = 'conv-mara', ref = chatRef(conversationId), at = f.clock.now;
    const message = (id, extra = {}) => ({ conversationId, id, at, outgoing: true, text: 'local waiting text', expiresAt: null, sending: true, ...extra });
    await f.search.recordMessageHistory([message('waiting'), message('expires', { expiresAt: at + 10 }), message('deleted')]);
    assert.equal(f.search.transcript(ref, null).messages[0].sending, true);
    // Other changes cannot accidentally clear the pending state or produce an off-schema slot (sending is its final key).
    await f.search.editMessage(conversationId, 'waiting', 'edited while queued', at + 1, true);
    await f.search.reactToMessage(conversationId, 'waiting', '11111111-1111-4111-8111-111111111111', '👍', at + 2);
    const reopened = createMessageSearch({ store: () => f.h.store(), linked: () => true, now: () => f.clock.now });
    const pending = reopened.transcript(ref, null), row = pending.messages.find((m) => m.id === 'waiting');
    assert.deepEqual([row.sending, row.text], [true, 'edited while queued'], 'pending state is sealed with the message, not an in-memory correction-cache entry');
    assert.equal(await reopened.markSent(conversationId, 'waiting'), true);
    const sent = reopened.transcript(ref, null), after = sent.messages.find((m) => m.id === 'waiting');
    assert.notEqual(sent.revision, pending.revision, 'ack moves the revision even though text, count and receipts are unchanged');
    assert.deepEqual([after.messageRef, after.sending, after.text, after.edited, after.reactions], [row.messageRef, undefined, row.text, true, row.reactions]);
    assert.equal(await reopened.markSent(conversationId, 'waiting'), false, 'duplicate ack is a no-op');
    assert.equal(reopened.transcript(ref, null).revision, sent.revision);
    await reopened.deleteMessage(conversationId, 'deleted');
    f.clock.now += 10;
    assert.equal(await reopened.markSent(conversationId, 'expires'), false, 'an expired slot is not rewritten');
    assert.equal(await reopened.markSent(conversationId, 'deleted'), false, 'a tombstone is never revived');
    assert.equal(await reopened.markSent(conversationId, 'unknown'), false);
    assert.deepEqual(reopened.transcript(ref, null).messages.map((m) => m.id), ['waiting']);
    await assert.rejects(reopened.recordMessageHistory([message('incoming', { outgoing: false })]), /history refused/);
    await assert.rejects(reopened.recordMessageHistory([message('system', { system: 60, text: '' })]), /history refused/);
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 startup recovery scans multi-segment history once for 64 retained receipts, including when mixed with an acknowledged text', { timeout: recoveryTimeoutMs }, async () => {
  const f = await messagesFixture({ aliceDevices: 1, settleMs: recoverySettleMs });
  try {
    const store = f.h.store(), member = f.h.chats.members().find((m) => m.aci === alice), own = f.h.ctx.aci, at = f.h.clock.now;
    const conversations = [member.id, 'unrelated-recovery-history'], size = segmentSize * 2 + 1;
    await f.h.search.recordMessageHistory(conversations.flatMap((conversationId) => Array.from({ length: size }, (_, i) => ({
      conversationId, id: `${own}:${at - size + i}`, at: at - size + i, outgoing: true,
      text: 'archived recovery row', expiresAt: null, sending: true,
    }))));
    for (let i = 0; i < maxSentHistory; i++) assert.equal(await f.messages.sendReceipt(alice, 'delivery', [at - size + i]), true);
    await f.settled('64 receipt sends acknowledged before startup recovery');
    const docs = (await f.reads(f.device(alice))).map((d) => JSON.parse(d.text));
    assert.equal(docs.length, maxSentHistory, 'real libsignal receipt sends fill the retained outbox');
    assert.ok(docs.every((d) => d.kind === 'receipt'));
    const entries = f.h.mailbox.history().sent;
    assert.equal(entries.length, maxSentHistory);
    assert.ok(entries.every((e) => e.state === 'sent' && e.id.startsWith('message-')));

    const reads = [], writes = [], spy = {
      get(ns, id) { reads.push(id); return store.get(ns, id); },
      async put(ns, id, value) { writes.push(id); await store.put(ns, id, value); },
    };
    const coldSearch = () => createMessageSearch({ store: () => spy, linked: () => true, now: () => f.h.clock.now });
    const manifest = store.get(searchNamespace, manifestRecordId), n = manifest.conversations.findIndex((c) => c.id === member.id);
    const expected = Array.from({ length: manifest.conversations[n].segments }, (_, s) => historyRecordId(n, s));
    const boundedReads = () => {
      assert.deepEqual(reads.filter((id) => id.startsWith('search-history-')).sort(), [...expected].sort(),
        'one read per affected segment, independent of retained receipt count; no unrelated history read');
      assert.equal(reads.filter((id) => id === manifestRecordId).length, 1, 'one manifest read for the entire recovery batch');
    };
    const before = expected.map((id) => store.get(searchNamespace, id));
    f.h.search = coldSearch(); // No live correction cache or history derive supplies the startup targets.
    await f.messages.start(); await f.settled('receipt-only startup recovery settled');
    boundedReads();
    assert.deepEqual(writes, [], 'receipt acknowledgements never clear unrelated pending text markers');
    assert.deepEqual(expected.map((id) => store.get(searchNamespace, id)), before);

    // Reproduce the crash window: the relay's sent entry lands, but the consumer has not cleared the text marker yet.
    f.h.search = { ...f.h.search, markSent: async () => false };
    const answer = await f.call('messages.send', { ref: member.row.ref, text: 'acknowledged before recovery', quoteRef: '' });
    assert.equal(answer.sent, true);
    await f.settled('text acknowledgement persisted before marker recovery');
    assert.equal(f.h.search.quotable(member.row.ref, answer.messageRef).sending, true);
    reads.length = 0; writes.length = 0; f.h.search = coldSearch();
    await f.messages.start(); await f.settled('mixed text and receipt startup recovery settled');
    boundedReads();
    assert.deepEqual(writes, [expected.at(-1)], 'only the acknowledged text segment is sealed, once');
    assert.equal(f.h.search.quotable(member.row.ref, answer.messageRef).sending, undefined, 'the durable relay ack clears its text marker');
    assert.equal(store.get(searchNamespace, expected[0]).messages[0].sending, true, 'a text with no relay ack remains pending');
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 batched ack recovery validates all targets before writes and preserves deleted, expired and unacknowledged texts', async () => {
  const f = await searchFixture();
  try {
    const store = f.h.store(), writes = [], at = f.clock.now;
    let rejectNextWrite = false;
    const row = (conversationId, id, extra = {}) => ({ conversationId, id, at, outgoing: true, text: 'pending recovery text', expiresAt: null, sending: true, ...extra });
    await f.search.recordMessageHistory([row('conv-mara', 'same'), row('conv-mara', 'next'), row('conv-mara', 'expired', { expiresAt: at }),
      row('conv-mara', 'deleted'), row('conv-mara', 'unacknowledged'), row('conv-priya', 'same')]);
    await f.search.deleteMessage('conv-mara', 'deleted');
    const spy = { get: (...args) => store.get(...args),
      put: async (ns, id, value) => {
        if (rejectNextWrite) { rejectNextWrite = false; throw new Error('injected acknowledgement write failure'); }
        writes.push(id); await store.put(ns, id, value);
      } };
    let current = spy;
    const search = createMessageSearch({ store: () => current, linked: () => true, now: () => f.clock.now });
    const targets = [row('conv-mara', 'same'), row('conv-mara', 'same'), row('conv-mara', 'next'), row('conv-mara', 'expired'),
      row('conv-mara', 'deleted'), row('conv-mara', 'absent-receipt'), row('conv-priya', 'same')].map(({ conversationId, id }) => ({ conversationId, id }));
    const ids = [historyRecordId(0, 0), historyRecordId(1, 0)], before = ids.map((id) => store.get(searchNamespace, id));
    assert.equal(await search.markSentBatch([{ conversationId: 'conv-mara', id: 'absent-receipt' }]), 0, 'cache the complete pending-text locations before the failed batch');
    const bad = { ...before[1], conversationId: 'wrong-chat' };
    await store.put(searchNamespace, ids[1], bad);
    await assert.rejects(search.markSentBatch(targets), /search state refused/);
    assert.deepEqual(writes, [], 'a corrupt later target prevents earlier marker writes');
    assert.deepEqual(store.get(searchNamespace, ids[0]), before[0]);
    assert.deepEqual(store.get(searchNamespace, ids[1]), bad, 'corrupt history is never overwritten');
    await store.put(searchNamespace, ids[1], before[1]);
    await assert.rejects(search.markSentBatch([{ conversationId: 'conv-mara', id: '' }]), /search state refused/);
    assert.equal(await search.markSentBatch([]), 0);
    assert.deepEqual(writes, []);
    assert.equal(await search.markSentBatch(targets), 3, 'duplicate targets count once and equal ids in different chats remain distinct');
    assert.deepEqual(writes, ids, 'each changed segment is written once');
    const mara = store.get(searchNamespace, ids[0]).messages;
    assert.deepEqual(mara.map((m) => [m.id, m.sending]), [['same', undefined], ['next', undefined], ['expired', true], ['deleted', undefined], ['unacknowledged', true]]);
    assert.deepEqual(mara[3], { id: 'deleted' }, 'the tombstone stays a tombstone');
    writes.length = 0;
    assert.equal(await search.markSentBatch(targets), 0);
    assert.deepEqual(writes, [], 'replaying the batch performs no writes');
    await search.recordMessageHistory([row('conv-mara', 'new-after-recovery')]);
    await search.markSent('conv-mara', 'absent-receipt');
    rejectNextWrite = true;
    await assert.rejects(search.markSent('conv-mara', 'new-after-recovery'), /injected acknowledgement write failure/);
    assert.equal(await search.markSent('conv-mara', 'new-after-recovery'), true, 'a failed seal drops cached removals so its acknowledgement can be retried');
    assert.equal(search.quotable(chatRef('conv-mara'), messageRef('conv-mara', 'new-after-recovery')).sending, undefined);
    await search.recordMessageHistory([row('conv-mara', 'later-text')]);
    assert.equal(await search.markSent('conv-mara', 'later-text'), true, 'a history write invalidates cached absence before a later text acknowledgement');
    await f.search.recordMessageHistory([row('conv-mara', 'reopened-text')]);
    current = { ...spy };
    assert.equal(await search.markSent('conv-mara', 'reopened-text'), true, 'a replacement store drops locations from the previous store');
  } finally { await f.cleanup(); }
});

test('MSGR-11.161 N2 another chat\'s history writes keep a complete scan\'s pending-text locations; a same-chat write or an expiry sweep still forces the rescan', async () => {
  const f = await searchFixture();
  try {
    const store = f.h.store(), reads = [], at = f.clock.now;
    const spy = { get(ns, id) { reads.push(id); return store.get(ns, id); }, put: (ns, id, value) => store.put(ns, id, value) };
    const search = createMessageSearch({ store: () => spy, linked: () => true, now: () => f.clock.now });
    const row = (conversationId, id) => ({ conversationId, id, at, outgoing: true, text: 'pending scope text', expiresAt: null, sending: true });
    await search.recordMessageHistory([...Array.from({ length: segmentSize * 2 + 1 }, (_, i) => row('conv-mara', `mara-${i}`)), row('conv-priya', 'priya-0')]);
    const manifest = store.get(searchNamespace, manifestRecordId), n = manifest.conversations.findIndex((c) => c.id === 'conv-mara');
    const mara = Array.from({ length: manifest.conversations[n].segments }, (_, s) => historyRecordId(n, s));
    const historyReads = () => reads.filter((id) => id.startsWith('search-history-')).sort();
    const absentReceipt = async () => { reads.length = 0; assert.equal(await search.markSentBatch([{ conversationId: 'conv-mara', id: 'absent-receipt' }]), 0); };
    await absentReceipt();
    assert.deepEqual(historyReads(), [...mara].sort(), 'the first absent receipt target scans the whole chat once');
    // Received / edited / reacted / deleted messages of ANOTHER chat between post-restart receipt acks.
    await search.recordMessageHistory([{ ...row('conv-priya', 'priya-in'), outgoing: false, sending: undefined }]);
    await search.editMessage('conv-priya', 'priya-0', 'edited elsewhere', at + 1, true);
    await search.reactToMessage('conv-priya', 'priya-0', '11111111-1111-4111-8111-111111111111', '👍', at + 2);
    await search.deleteMessage('conv-priya', 'priya-in');
    await absentReceipt();
    assert.deepEqual(historyReads(), [], 'no history segment re-read: the cached locations of conv-mara survive writes to conv-priya');
    reads.length = 0;
    assert.equal(await search.markSent('conv-mara', `mara-${segmentSize * 2}`), true);
    assert.deepEqual(historyReads(), [mara.at(-1)], 'a cached pending text still re-reads and validates its own segment before clearing it');
    // Positive control: a write to the SAME chat may add a pending text the cache does not know, so it forces the rescan.
    await search.recordMessageHistory([row('conv-mara', 'mara-new')]);
    await absentReceipt();
    assert.deepEqual(historyReads(), [...mara].sort(), 'a same-chat write forces the complete rescan');
    assert.equal(await search.markSent('conv-mara', 'mara-new'), true, 'and the new pending text is found and acknowledged');
    // An unscoped writer (the expiry sweep spans every chat) still clears every chat's locations.
    await search.sweepExpired();
    await absentReceipt();
    assert.deepEqual(historyReads().filter((id) => mara.includes(id)), [...mara].sort(), 'an expiry sweep forces the rescan');
  } finally { await f.cleanup(); }
});

test('MSGR-14.25 pending receipts acknowledged after restart share one history scan and still settle a queued text', { timeout: recoveryTimeoutMs }, async () => {
  const f = await messagesFixture({ aliceDevices: 1, settleMs: recoverySettleMs });
  let g = f;
  try {
    const member = f.h.chats.members().find((m) => m.aci === alice), own = f.h.ctx.aci, at = f.h.clock.now, size = segmentSize * 2 + 1;
    await f.h.search.recordMessageHistory([member.id, 'unrelated-reconnect-history'].flatMap((conversationId) => Array.from({ length: size }, (_, i) => ({
      conversationId, id: `${own}:${at - size + i}`, at: at - size + i, outgoing: true,
      text: 'archived reconnect row', expiresAt: null, sending: true,
    }))));
    // Install the real peer session before going offline, so receipts are sealed and durably queued rather than unsealed.
    assert.equal(await f.messages.sendReceipt(alice, 'delivery', [at - 1]), true);
    await f.settled('peer session installed before disconnect');
    assert.deepEqual((await f.reads(f.device(alice))).map((d) => JSON.parse(d.text)),
      [{ v: 1, kind: 'receipt', type: 'delivery', timestamps: [at - 1] }], 'consume the warm-up batch before the relay request log restarts');
    f.h.disconnect();
    for (let i = 0; i < maxSentHistory / 2; i++) assert.equal(await f.messages.sendReceipt(alice, 'delivery', [at - size + i]), true);
    const answer = await f.call('messages.send', { ref: member.row.ref, text: 'text queued among receipts', quoteRef: '' });
    assert.equal(answer.sent, true);
    for (let i = maxSentHistory / 2; i < maxSentHistory; i++) assert.equal(await f.messages.sendReceipt(alice, 'delivery', [at - size + i]), true);
    await f.settled('offline receipt backlog and text persisted');
    const queued = f.h.mailbox.outbox().filter((e) => e.destinationAci === alice && e.state === 'pending');
    assert.equal(queued.length, maxSentHistory + 1);
    assert.equal(f.h.search.quotable(member.row.ref, answer.messageRef).sending, true, 'a queued text remains pending before any relay acknowledgement');

    const reads = [], writes = [], restart = f.h.relaunch;
    // Instrument the newly opened store before the production fixture composes a fresh message consumer (no kind cache).
    f.h.relaunch = async (options) => {
      const h = await restart(options), store = h.store(), spy = {
        get(ns, id) { reads.push(id); return store.get(ns, id); },
        async put(ns, id, value) { writes.push(id); await store.put(ns, id, value); },
      };
      h.search = createMessageSearch({ store: () => spy, linked: () => true, now: () => h.clock.now });
      return h;
    };
    g = await f.relaunch(); // start -> reconnect -> every relay answer and message-lane job settled, bounded by the fixture.
    const store = g.h.store(), manifest = store.get(searchNamespace, manifestRecordId), n = manifest.conversations.findIndex((c) => c.id === member.id);
    const expected = Array.from({ length: manifest.conversations[n].segments }, (_, s) => historyRecordId(n, s));
    assert.deepEqual(reads.filter((id) => id.startsWith('search-history-')).sort(), [...expected, expected.at(-1)].sort(),
      'one full scan shared by startup and all restarted receipt callbacks; only the queued text re-reads its own segment');
    assert.deepEqual(writes, [expected.at(-1)], 'only the relay-acknowledged text is sealed, once');
    assert.equal(store.get(searchNamespace, expected[0]).messages[0].sending, true, 'receipt targets never clear unrelated pending text markers');
    assert.equal(g.h.search.quotable(member.row.ref, answer.messageRef).sending, undefined, 'the queued text settles through its real relay acknowledgement');
    assert.equal(g.h.mailbox.outbox().filter((e) => e.destinationAci === alice && e.state === 'pending').length, 0);
    assert.deepEqual(g.puts(alice).map((p) => p.status), Array(maxSentHistory + 1).fill(200), 'every pending entry is acknowledged after restart');
    const docs = (await g.reads(g.device(alice))).map((d) => JSON.parse(d.text));
    assert.equal(docs.filter((d) => d.kind === 'receipt').length, maxSentHistory, 'real libsignal receipts survive the restart');
    assert.equal(docs.filter((d) => d.kind === 'text' && d.body === 'text queued among receipts').length, 1);
    assert.deepEqual(await g.reads(g.device(alice)), [], 'each restarted relay batch is read exactly once');
  } finally { await g.cleanup(); }
});

test('MSGR-11.110 N1 indexed live lookups avoid linear ref scans and window replacement; tokens change on writes, expiry, store replacement and unlink', async () => {
  const f = await searchFixture();
  try {
    let raw = f.h.store(), linked = true, reads = 0;
    const wrap = (s) => ({ get: (ns, id) => { reads++; return s.get(ns, id); }, put: (ns, id, value) => s.put(ns, id, value),
      recordToken: (ns, id) => s.recordToken(ns, id) });
    let store = wrap(raw);
    const s = createMessageSearch({ store: () => store, linked: () => linked, now: () => f.clock.now });
    const chat = chatRef('conv-mara'), ref = messageRef('conv-mara', 'long-0'), expiry = f.clock.now + 100;
    await s.recordMessageHistory(Array.from({ length: 1024 }, (_, i) => ({ conversationId: 'conv-mara', id: `long-${i}`, at: T - 60_000 + i,
      outgoing: false, text: `lookup ${i}`, expiresAt: i === 0 ? expiry : null })));
    const window = s.transcript(chat, null), token = s.liveToken(chat), baseline = reads, indexOf = Array.prototype.indexOf;
    let scans = 0;
    Array.prototype.indexOf = function (value, from) { if (this.length >= 1024 && value === ref) scans++; return indexOf.call(this, value, from); };
    try {
      for (let i = 0; i < 20; i++) { assert.equal(s.quotable(chat, ref).text, 'lookup 0'); assert.equal(s.liveToken(chat), token); }
    } finally { Array.prototype.indexOf = indexOf; }
    assert.equal(scans, 0, 'no history-length linear ref search per lookup');
    assert.equal(reads, baseline, 'no history clones on warmed live reads');
    assert.equal(s.transcript(chat, null), window, 'quotable/liveToken never construct or replace the transcript window');
    await s.editMessage('conv-mara', 'long-0', 'current text', T + 1, false);
    assert.notEqual(s.liveToken(chat), token); assert.equal(s.quotable(chat, ref).text, 'current text');
    const edited = s.liveToken(chat);
    f.clock.now = expiry - 1; assert.equal(s.liveToken(chat), edited); assert.equal(s.quotable(chat, ref).text, 'current text');
    f.clock.now = expiry; assert.notEqual(s.liveToken(chat), edited); assert.equal(s.quotable(chat, ref), null);
    const beforeStore = s.liveToken(chat);
    // A fresh facade over the same committed records is still another store identity.
    store = wrap(raw); assert.notEqual(s.liveToken(chat), beforeStore);
    const beforeUnlink = s.liveToken(chat);
    linked = false; assert.equal(s.liveToken(chat), null); assert.equal(s.quotable(chat, ref), null);
    linked = true; assert.notEqual(s.liveToken(chat), beforeUnlink);
    raw.close(); assert.equal(s.liveToken(chat), null); assert.equal(s.quotable(chat, messageRef('conv-mara', 'long-1')), null);
  } finally { await f.cleanup(); }
});

test('AC1 chat-list search finds the seeded matches newest first, across chats, only in chats the list shows', async () => {
  const f = await searchFixture();
  try {
    assert.equal(await f.seed(), history.length, 'every seeded message was new');
    // The service sees the request's history too; newest first.
    assert.deepEqual(found(f.search.query('lantern')), [refOf('conv-request', 'r1'), refOf('conv-priya', 'p2'), refOf('conv-mara', 'm2'), refOf('conv-mara', 'm1')]);
    // Through the capability, only listed chats (the message request is never listed) and every ref resolves to a listed row.
    const shown = await results(f, 'lantern');
    assert.deepEqual(shown.map((r) => [r.title, r.snippet, r.timeLabel]), [['Priya Lal', 'Thursday works, bring the lantern', '07:15'],
      ['Mara Okafor', 'Yes, the brass lantern is packed.', 'Tue'], ['Mara Okafor', 'Can you bring the lantern to the cabin?', 'Tue']]);
    const rows = new Set(f.chats.rows().map((r) => r.ref));
    assert.ok(shown.every((r) => rows.has(r.chatRef)), 'every result navigates to a live chat row');
  } finally { await f.cleanup(); }
});

test('AC1 matching: folded and prefix terms match, every term must match, a miss returns nothing', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    assert.deepEqual(found(f.search.query('MONTRE')), [refOf('conv-mara', 'm3')], 'case and diacritics fold; a 2+ code-point term is a prefix');
    assert.deepEqual(found(f.search.query('lant')), found(f.search.query('lantern')));
    assert.deepEqual(found(f.search.query('brass lantern')), [refOf('conv-mara', 'm2')], 'AND over terms');
    assert.deepEqual(f.search.query('l'), [], 'a one-letter term matches only a one-letter word');
    assert.deepEqual(f.search.query('nonexistentword'), []);
    assert.deepEqual(f.search.query('  ,.!  '), [], 'no term, no result');
    assert.deepEqual((await f.call('search.run', { text: 'nonexistentword', chatRef: '' })).count, 0);
    assert.deepEqual(tokenize('Zéphyr, ZEPHYR zephyr!'), ['zephyr']);
  } finally { await f.cleanup(); }
});

test('AC1 in-chat search returns only that chat\'s matches; an unknown or foreign chat ref returns none', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    assert.deepEqual(found(f.search.query('lantern', { chatRef: chatRef('conv-mara') })), [refOf('conv-mara', 'm2'), refOf('conv-mara', 'm1')]);
    assert.deepEqual(found(f.search.query('zephyr', { chatRef: chatRef('conv-jonas') })), [refOf('conv-jonas', 'j1')]);
    assert.deepEqual(f.search.query('lantern', { chatRef: chatRef('conv-jonas') }), []);
    assert.deepEqual(f.search.query('lantern', { chatRef: 'f'.repeat(32) }), []);
    assert.deepEqual(f.search.query('lantern', { chatRef: 'conv-mara' }), [], 'a conversation id is not a ref');
    const shown = await results(f, 'lantern', chatRef('conv-mara'));
    assert.deepEqual(shown.map((r) => r.messageRef), [messageRef('conv-mara', 'm2'), messageRef('conv-mara', 'm1')]);
    assert.equal((await f.call('search.run', { text: 'lantern', chatRef: chatRef('conv-request') })).count, 0, 'an unlisted chat is not searchable');
  } finally { await f.cleanup(); }
});

test('AC1 a result opens its chat transcript around the found message (focus = that message)', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const [hit] = await results(f, 'cabin');
    const open = await f.call('messages.open', { chatRef: hit.chatRef, messageRef: hit.messageRef });
    assert.deepEqual(Object.keys(open), ['schemaVersion', 'found', 'count', 'focus', 'revision', 'sequence']);
    assert.match(open.revision, /^\d+\.\d+$/, 'an opaque revision: the derive and the time-label day');
    assert.deepEqual({ ...open, revision: undefined }, { schemaVersion: 1, found: true, count: 3, focus: 0, revision: undefined, sequence: 3 });
    const rows = await Promise.all([0, 1, 2, 3].map((index) => f.call('messages.list', { index })));
    assert.deepEqual(rows.map((r) => [r.found, r.text, r.outgoing]), [[true, 'Can you bring the lantern to the cabin?', false],
      [true, 'Yes, the brass lantern is packed.', true], [true, 'Zephyr says hello from Montréal', false], [false, '', false]]);
    assert.equal(rows[0].messageRef, hit.messageRef);
    // No message asked for: the newest window, no focus; an unlisted chat: nothing.
    const newest = await f.call('messages.open', { chatRef: hit.chatRef, messageRef: '' });
    assert.deepEqual({ ...newest, revision: undefined }, { schemaVersion: 1, found: true, count: 3, focus: -1, revision: undefined, sequence: 3 });
    assert.equal(newest.revision, open.revision, 'the same derive on the same day: the same revision');
    // The time labels are relative to the local day: the next day is another revision (the derive itself is unchanged).
    f.clock.now = T + 86_400_000;
    assert.notEqual((await f.call('messages.open', { chatRef: hit.chatRef, messageRef: '' })).revision, open.revision, 'a new day is a new revision');
    assert.deepEqual(await f.call('messages.open', { chatRef: chatRef('conv-request'), messageRef: '' }), { schemaVersion: 1, found: false, count: 0, focus: -1, revision: '', sequence: 0 });
  } finally { await f.cleanup(); }
});

test('AC2 disappearing messages: excluded once the timer passes (no write needed), then pruned from history and index', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const shard = indexRecordId(shardOf('quokka')), segment = historyRecordId(2, 0);
    assert.deepEqual(found(f.search.query('quokka')), [refOf('conv-jonas', 'j2')], 'found before its timer passes');
    const before = { shard: f.h.store().get(searchNamespace, shard), segment: f.h.store().get(searchNamespace, segment) };
    f.clock.now = T + 10 * minute;
    assert.deepEqual(f.search.query('quokka'), [], 'gone the moment expiresAt is reached');
    assert.equal((await f.search.transcript(chatRef('conv-jonas'), null)).messages.length, 1, 'and from the transcript');
    assert.deepEqual({ shard: f.h.store().get(searchNamespace, shard), segment: f.h.store().get(searchNamespace, segment) }, before,
      'exclusion is by time alone: no delete or other write happened');
    assert.equal(await f.search.pruneExpired(), 1);
    const pruned = f.h.store().get(searchNamespace, segment).messages;
    assert.deepEqual(pruned[1], { id: 'j2' }, 'the text is removed (tombstone)');
    assert.equal(f.h.store().get(searchNamespace, shard).postings.some(([token]) => token === 'quokka'), false, 'and its postings');
    assert.equal(await f.search.pruneExpired(), 0, 'idempotent');
    assert.deepEqual(found(f.search.query('zephyr', { chatRef: chatRef('conv-jonas') })), [refOf('conv-jonas', 'j1')], 'the chat\'s other message stays');
  } finally { await f.cleanup(); }
});

test('MSGR-11.133 batching: shared shard written once', { timeout: 60_000 }, async () => {
  const f = await searchFixture();
  try {
    const store = f.h.store(), reads = [], writes = [];
    const spy = { get(ns, id) { reads.push(id); return store.get(ns, id); }, async put(ns, id, value) { await store.put(ns, id, value); writes.push(id); } };
    f.search = createMessageSearch({ store: () => spy, linked: () => true, now: () => f.clock.now });
    const conversations = ['conv-mara', 'conv-priya'];
    const batch = conversations.flatMap((conversationId) => Array.from({ length: segmentSize + 2 }, (_, i) => ({
      conversationId, id: `shared-id-${i}`, at: T - (segmentSize + 3 - i) * 1000, outgoing: i % 3 === 1,
      text: i === 2 ? '' : [0, 1, segmentSize].includes(i) ? 'quokka quartz' : 'quokka quiet',
      expiresAt: [0, 1, segmentSize].includes(i) ? T : null, ...(i === 2 ? { system: 30 } : {}),
    })));
    batch.push({ conversationId: 'conv-jonas', id: 'unaffected', at: T - 1, outgoing: false, text: 'quokka quill', expiresAt: null });
    await f.search.recordMessageHistory(batch);
    const manifest = store.get(searchNamespace, manifestRecordId), unchanged = store.get(searchNamespace, historyRecordId(2, 0));
    const expectedRemoved = [], expectedPostings = new Map(), liveLocators = [];
    // Independently derive exact surviving locators and incoming ranks from the seeded inputs (ids repeat across chats).
    for (const [n, c] of manifest.conversations.entries()) {
      const messages = batch.filter((m) => m.conversationId === c.id);
      const incoming = messages.filter((m) => !m.outgoing && m.system === undefined).sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
      for (const [i, m] of messages.entries()) {
        if (m.expiresAt !== null && m.expiresAt <= T) {
          expectedRemoved.push({ conversationId: c.id, messageRef: messageRef(c.id, m.id), incomingRank: m.outgoing ? null : incoming.indexOf(m) });
          continue;
        }
        const loc = `${m.at.toString(36).padStart(11, '0')}.${n}.${Math.floor(i / segmentSize)}.${i % segmentSize}`;
        for (const token of tokenize(m.text)) {
          const list = expectedPostings.get(token) ?? []; list.push(loc); expectedPostings.set(token, list);
        }
        if (m.text) liveLocators.push({ loc, ref: refOf(c.id, m.id) });
      }
    }
    const affectedHistories = conversations.flatMap((_id, n) => [historyRecordId(n, 0), historyRecordId(n, 1)]);
    const shard = indexRecordId(shardOf('quokka'));
    assert.ok(['quartz', 'quiet', 'quill'].every((token) => shardOf(token) === shardOf('quokka')), 'shared prefixes share ONE shard');
    reads.length = 0; writes.length = 0;
    let retained = null;
    const removed = await f.search.sweepExpired(async (messages) => {
      assert.deepEqual(writes, [], 'callback is before the first destructive write');
      assert.equal(reads.filter((id) => id === shard).length, 1, 'affected shard already validated');
      retained = messages;
    });
    // Capture counts before query/transcript assertions add reads of their own.
    assert.equal(reads.filter((id) => id === shard).length, 1, 'one read per affected index shard');
    assert.deepEqual(writes, [...affectedHistories, shard], 'each affected segment and shared shard written ONCE');
    assert.deepEqual(removed, expectedRemoved, 'conversation-specific opaque refs and pre-sweep incoming ranks');
    assert.deepEqual(retained, expectedRemoved);
    assert.equal(removed.length, 6);
    assert.notEqual(messageRef(conversations[0], 'shared-id-0'), messageRef(conversations[1], 'shared-id-0'));
    assert.deepEqual(store.get(searchNamespace, manifestRecordId), manifest, 'manifest was not rewritten');
    assert.deepEqual(store.get(searchNamespace, historyRecordId(2, 0)), unchanged, 'unaffected history untouched');
    for (const [n, c] of manifest.conversations.entries()) {
      const expected = batch.filter((m) => m.conversationId === c.id).map(({ conversationId: _id, ...m }) =>
        m.expiresAt !== null && m.expiresAt <= T ? { id: m.id } : m);
      for (let s = 0; s < c.segments; s++) {
        assert.deepEqual(store.get(searchNamespace, historyRecordId(n, s)).messages, expected.slice(s * segmentSize, (s + 1) * segmentSize), 'exact tombstones and surviving slots');
      }
    }
    assert.deepEqual(store.get(searchNamespace, shard), { format: indexFormat, postings: [...expectedPostings].map(([token, locs]) => [token, locs.join(' ')]) });
    const expectedHits = liveLocators.sort((a, b) => a.loc < b.loc ? 1 : a.loc > b.loc ? -1 : 0).slice(0, maxResults).map((m) => m.ref);
    assert.deepEqual(found(f.search.query('quokka')), expectedHits);
    assert.deepEqual(f.search.query('quartz'), [], 'expired-only postings removed');
    assert.equal((await results(f, 'quokka')).length, maxResults, 'same history and results through production dispatcher');
    writes.length = 0;
    assert.deepEqual(await f.search.sweepExpired(async () => { assert.fail('no callback for a no-op sweep'); }), []);
    assert.deepEqual(writes, [], 'a second sweep rewrites nothing');
    assert.equal(await f.search.recordMessageHistory(batch), 0, 'replayed ids cannot revive the tombstones');
  } finally { await f.cleanup(); }
});

test('MSGR-11.133 batching: corrupt affected shard refuses every conversation before writes', { timeout: 60_000 }, async () => {
  const f = await searchFixture();
  try {
    const store = f.h.store(), writes = [], spy = { get: (...args) => store.get(...args), async put(ns, id, value) { writes.push(id); await store.put(ns, id, value); } };
    const search = createMessageSearch({ store: () => spy, linked: () => true, now: () => T });
    assert.notEqual(shardOf('alpha'), shardOf('quokka'));
    await search.recordMessageHistory([
      { conversationId: 'conv-mara', id: 'same-id', at: T - 2, outgoing: false, text: 'alpha', expiresAt: T },
      { conversationId: 'conv-priya', id: 'same-id', at: T - 1, outgoing: false, text: 'quokka', expiresAt: T },
    ]);
    const histories = [historyRecordId(0, 0), historyRecordId(1, 0)].map((id) => store.get(searchNamespace, id));
    const bad = { format: indexFormat, postings: [['quokka', 'not-a-locator']] }, shard = indexRecordId(shardOf('quokka'));
    await store.put(searchNamespace, shard, bad);
    writes.length = 0;
    await assert.rejects(search.sweepExpired(async () => { assert.fail('journal callback must follow validation'); }), /search state refused/);
    assert.deepEqual(writes, [], 'a later conversation cannot fail after an earlier one wrote');
    assert.deepEqual([historyRecordId(0, 0), historyRecordId(1, 0)].map((id) => store.get(searchNamespace, id)), histories);
    assert.deepEqual(store.get(searchNamespace, shard), bad, 'corrupt shard never overwritten');
  } finally { await f.cleanup(); }
});

test('MSGR-11.133 capacity: bounded sweeps retain exact refs, ranks and shared-shard batching', { timeout: 60_000 }, async () => {
  const f = await searchFixture();
  try {
    const store = f.h.store(), reads = [], writes = [];
    const spy = { get(ns, id) { reads.push(id); return store.get(ns, id); }, async put(ns, id, value) { writes.push(id); await store.put(ns, id, value); } };
    const search = createMessageSearch({ store: () => spy, linked: () => true, now: () => T });
    const batch = [
      { conversationId: 'conv-mara', id: 'same', at: T - 4, outgoing: false, text: 'quokka', expiresAt: T },
      { conversationId: 'conv-mara', id: 'own', at: T - 3, outgoing: true, text: 'quokka', expiresAt: T },
      { conversationId: 'conv-mara', id: 'live', at: T - 1, outgoing: false, text: 'quokka', expiresAt: null },
      { conversationId: 'conv-priya', id: 'same', at: T - 4, outgoing: false, text: 'quokka', expiresAt: T },
      { conversationId: 'conv-priya', id: 'next', at: T - 3, outgoing: false, text: 'quokka', expiresAt: T },
      { conversationId: 'conv-priya', id: 'live', at: T - 1, outgoing: false, text: 'quokka', expiresAt: null },
      { conversationId: 'conv-priya', id: 'system', at: T, outgoing: false, text: '', expiresAt: null, system: 30 },
      { conversationId: 'conv-jonas', id: 'same', at: T - 2, outgoing: false, text: 'quokka', expiresAt: T },
    ];
    await search.recordMessageHistory(batch);
    const manifest = store.get(searchNamespace, manifestRecordId), shard = indexRecordId(shardOf('quokka'));
    const expectedHistory = (n, removed) => batch.filter((m) => m.conversationId === manifest.conversations[n].id)
      .map(({ conversationId: _id, ...m }) => removed.has(messageRef(manifest.conversations[n].id, m.id)) ? { id: m.id } : m);
    const expectedPostings = (removed) => manifest.conversations.flatMap((c, n) => batch.filter((m) => m.conversationId === c.id)
      .flatMap((m, i) => m.text && !removed.has(messageRef(c.id, m.id))
        ? [`${m.at.toString(36).padStart(11, '0')}.${n}.${Math.floor(i / segmentSize)}.${i % segmentSize}`] : [])).join(' ');
    reads.length = 0; writes.length = 0;
    for (const limit of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1']) {
      await assert.rejects(search.sweepExpired(undefined, limit), /search state refused/);
    }
    assert.deepEqual(await search.sweepExpired(async () => { assert.fail('a full journal admits no tombstones'); }, 0), []);
    assert.deepEqual([reads, writes], [[], []], 'invalid or zero capacity does no history scan or reindex preparation');
    let retained = null;
    const first = await search.sweepExpired(async (messages) => {
      assert.deepEqual(writes, [], 'journal retention still precedes destructive writes');
      assert.equal(reads.filter((id) => id === shard).length, 1, 'shared shard validated once before retention');
      retained = messages;
    }, 3);
    assert.deepEqual(first, [
      { conversationId: 'conv-mara', messageRef: messageRef('conv-mara', 'same'), incomingRank: 1 },
      { conversationId: 'conv-mara', messageRef: messageRef('conv-mara', 'own'), incomingRank: null },
      { conversationId: 'conv-priya', messageRef: messageRef('conv-priya', 'same'), incomingRank: 2 },
    ]);
    assert.deepEqual(retained, first, 'retained refs exactly match the bounded tombstones');
    assert.deepEqual(writes, [historyRecordId(0, 0), historyRecordId(1, 0), shard]);
    assert.equal(reads.includes(historyRecordId(2, 0)), false, 'capacity stops preparation before the next conversation');
    const removed = new Set(first.map((m) => m.messageRef));
    for (let n = 0; n < manifest.conversations.length; n++) assert.deepEqual(store.get(searchNamespace, historyRecordId(n, 0)).messages, expectedHistory(n, removed));
    assert.equal(new Map(store.get(searchNamespace, shard).postings).get('quokka'), expectedPostings(removed));
    assert.deepEqual(found(search.query('quokka')), [refOf('conv-priya', 'live'), refOf('conv-mara', 'live')], 'deferred expired postings never surface');

    reads.length = 0; writes.length = 0;
    const second = await search.sweepExpired(undefined, 2);
    assert.deepEqual(second, [
      { conversationId: 'conv-priya', messageRef: messageRef('conv-priya', 'next'), incomingRank: 1 },
      { conversationId: 'conv-jonas', messageRef: messageRef('conv-jonas', 'same'), incomingRank: 0 },
    ], 'later batches rank the remaining incoming messages correctly');
    assert.deepEqual(writes, [historyRecordId(1, 0), historyRecordId(2, 0), shard]);
    assert.equal(reads.filter((id) => id === shard).length, 1);
    for (const m of second) removed.add(m.messageRef);
    for (let n = 0; n < manifest.conversations.length; n++) assert.deepEqual(store.get(searchNamespace, historyRecordId(n, 0)).messages, expectedHistory(n, removed));
    assert.equal(new Map(store.get(searchNamespace, shard).postings).get('quokka'), expectedPostings(removed));
    assert.deepEqual(store.get(searchNamespace, manifestRecordId), manifest);
    writes.length = 0;
    assert.deepEqual(await search.sweepExpired(undefined, 3), []);
    assert.deepEqual(writes, []);
    assert.equal(await search.recordMessageHistory(batch), 0, 'replay cannot revive either bounded batch');
  } finally { await f.cleanup(); }
});

test('MSGR-13.10 an unchanged chat re-derives its transcript without re-reading its history; every write, timer and store change is seen', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    // The renderer re-derives the open chat's newest window every second: with nothing changed, that must not cost a read
    // (decrypt + clone), sort or ref digest of the whole history again. Counted on the real store, through a spy.
    const reads = [], spy = (s) => ({ get: (ns, id) => { reads.push(id); return s.get(ns, id); }, put: (...a) => s.put(...a) });
    let store = spy(f.h.store());
    const s = createMessageSearch({ store: () => store, linked: () => true, now: () => f.clock.now });
    const texts = (ref) => s.transcript(chatRef(ref), null).messages.map((m) => m.text);
    const revision = (ref) => s.transcript(chatRef(ref), null).revision;
    const first = texts('conv-jonas'), r1 = revision('conv-jonas');
    assert.ok(reads.includes(historyRecordId(2, 0)), 'the first derive reads the history');
    assert.ok(reads.includes(manifestRecordId), 'and the manifest');
    reads.length = 0;
    assert.deepEqual(texts('conv-jonas'), first);
    assert.deepEqual(reads, [], 'an unchanged re-derive reads nothing: not the manifest, not the history');
    assert.equal(revision('conv-jonas'), r1, 'and keeps its revision');
    await s.recordMessageHistory([{ conversationId: 'conv-jonas', id: 'j3', at: T - minute, outgoing: true, text: 'On my way', expiresAt: null }]);
    assert.deepEqual(texts('conv-jonas'), [...first, 'On my way'], 'a write is seen at once');
    assert.notEqual(revision('conv-jonas'), r1, 'under a new revision');
    // A write to ANOTHER chat re-reads (the generation moved) but changes nothing shown: the revision is kept.
    const r2 = revision('conv-jonas');
    await s.recordMessageHistory([{ conversationId: 'conv-priya', id: 'p3', at: T - minute, outgoing: false, text: 'Elsewhere', expiresAt: null }]);
    assert.equal(revision('conv-jonas'), r2, 'an unrelated write keeps the revision');
    f.clock.now = T + 10 * minute;
    assert.deepEqual(texts('conv-jonas'), ['Missed the zephyr meeting, sorry', 'On my way'], 'a passed timer is seen with no write');
    await s.deleteMessage('conv-jonas', 'j1');
    assert.deepEqual(texts('conv-jonas'), ['On my way'], 'a delete is seen at once');
    const h2 = await f.h.restart();
    try {
      store = spy(h2.store()); reads.length = 0;
      assert.deepEqual(texts('conv-jonas'), ['On my way']);
      assert.ok(reads.includes(historyRecordId(2, 0)), 'another store (a restart) is read afresh');
    } finally { await h2.cleanup(); }
  } finally { await f.cleanup(); }
});

test('MSGR-11.163 N3 a chat evicted from the 4-chat derive cache by reading four others keeps its unchanged revision; a real change still moves it', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const s = createMessageSearch({ store: () => f.h.store(), linked: () => true, now: () => f.clock.now });
    const fifth = { conversationId: 'conv-fifth', id: 'f1', at: T - minute, outgoing: false, text: 'A fifth chat', expiresAt: null };
    await s.recordMessageHistory([fifth]);
    const revision = (id) => s.transcript(chatRef(id), null).revision;
    // As toasts.js's arrival scan does: read four OTHER chats while one stays open (the LRU holds four).
    const readOthers = () => { for (const id of ['conv-priya', 'conv-jonas', 'conv-request', 'conv-fifth']) revision(id); };
    const r1 = revision('conv-mara');
    readOthers();
    assert.equal(revision('conv-mara'), r1, 'evicted, then re-derived unchanged: the revision is kept (no full row refetch)');
    await s.recordMessageHistory([{ ...fifth, id: 'f2', text: 'Unrelated' }]);
    readOthers();
    assert.equal(revision('conv-mara'), r1, 'an unrelated write keeps it across the eviction too');
    await s.recordMessageHistory([{ conversationId: 'conv-mara', id: 'm9', at: T - minute, outgoing: true, text: 'Queued here', expiresAt: null, sending: true }]);
    readOthers();
    const r2 = revision('conv-mara');
    assert.notEqual(r2, r1, 'a real change to the evicted chat moves its revision');
    assert.equal(await s.markSent('conv-mara', 'm9'), true);
    readOthers();
    assert.notEqual(revision('conv-mara'), r2, 'and so does the relay ack (the sending marker is part of what it shows)');
  } finally { await f.cleanup(); }
});

test('AC2 deleted messages: an explicit delete removes the message and its postings; a re-delivery stays deleted', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    assert.deepEqual(found(f.search.query('zephyr')), [refOf('conv-jonas', 'j1'), refOf('conv-mara', 'm3')]);
    assert.equal(await f.search.deleteMessage('conv-mara', 'm3'), true);
    assert.deepEqual(found(f.search.query('zephyr')), [refOf('conv-jonas', 'j1')], 'no longer appears');
    assert.deepEqual(f.search.query('montreal'), []);
    assert.deepEqual(f.h.store().get(searchNamespace, historyRecordId(0, 0)).messages[2], { id: 'm3' });
    const postings = new Map(f.h.store().get(searchNamespace, indexRecordId(shardOf('zephyr'))).postings);
    assert.equal(postings.get('zephyr').split(' ').length, 1, 'only the other chat\'s posting is left');
    assert.equal(await f.search.recordMessageHistory([history[2]]), 0, 'a re-delivered deleted id is not stored again');
    assert.deepEqual(f.search.query('zephyr', { chatRef: chatRef('conv-mara') }), []);
    assert.equal(await f.search.deleteMessage('conv-mara', 'm3'), false, 'already deleted');
    assert.equal(await f.search.deleteMessage('conv-none', 'x'), false);
    assert.equal((await f.search.transcript(chatRef('conv-mara'), messageRef('conv-mara', 'm3'))).focus, -1, 'navigating to it finds nothing');
  } finally { await f.cleanup(); }
});

test('AC1 off-schema history, index or manifest records fail closed: no results, writes refused, never overwritten', async () => {
  for (const [name, id, bad] of [['index', indexRecordId(shardOf('lantern')), { format: 'msgr-search-index/1', postings: [['lantern', 'not a locator']] }],
    ['history', historyRecordId(0, 0), { format: 'msgr-message-history/1', conversationId: 'conv-other', messages: [] }],
    ['manifest', manifestRecordId, { format: 'msgr-search-manifest/2', conversations: [] }]]) {
    const f = await searchFixture();
    try {
      await f.seed();
      await f.h.store().put(searchNamespace, id, bad);
      assert.deepEqual(f.search.query('lantern'), [], name);
      assert.equal((await f.call('search.run', { text: 'lantern', chatRef: '' })).count, 0, name);
      await assert.rejects(f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'm9', at: T, outgoing: false, text: 'lantern again', expiresAt: null }]), name);
      if (name !== 'index') assert.equal(f.search.transcript(chatRef('conv-mara'), null), null, name);
      assert.deepEqual(f.h.store().get(searchNamespace, id), bad, `${name}: never overwritten`);
    } finally { await f.cleanup(); }
  }
});

test('AC1 a closed store or an unlinked computer searches nothing; malformed writes are refused', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    f.link.linked = false;
    assert.deepEqual(f.search.query('lantern'), []);
    assert.equal(f.search.transcript(chatRef('conv-mara'), null), null);
    f.link.linked = true;
    const closed = createMessageSearch({ store: () => null, linked: () => true, now: () => T });
    assert.deepEqual(closed.query('lantern'), []);
    await assert.rejects(closed.recordMessageHistory([history[0]]), /device store closed/);
    for (const bad of [[], [{ ...history[0], text: 'x'.repeat(4097) }], [{ ...history[0], at: -1 }], [{ ...history[0], expiresAt: 'soon' }], [{ ...history[0], id: '' }]]) {
      await assert.rejects(f.search.recordMessageHistory(bad), /history refused/);
    }
    assert.deepEqual(f.search.query('x'.repeat(257)), [], 'an over-long query answers nothing');
  } finally { await f.cleanup(); }
});

test('AC1 indexes and history are encrypted at rest: no seeded word in any byte under the store, and they survive a restart', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    // Canary: the index record holds the word in memory (the scan would see it if it were written in plaintext).
    assert.ok(new Map(f.h.store().get(searchNamespace, indexRecordId(shardOf('lantern'))).postings).has('lantern'));
    assert.deepEqual(await scanForSecrets(f.dir, plaintextNeedles), []);
    const h2 = await f.h.restart();
    try {
      const reopened = createMessageSearch({ store: () => h2.store(), linked: () => true, now: () => T });
      assert.deepEqual(found(reopened.query('cabin')), [refOf('conv-mara', 'm1')], 'restored only by decrypting the sealed records');
    } finally { await h2.cleanup(); }
  } finally { await f.cleanup(); }
});

test('AC1 no query leaves the device: no socket, fetch or relay request while seeding, indexing, searching and navigating', async () => {
  const f = await searchFixture();
  const egress = [], connect = net.Socket.prototype.connect, fetch = globalThis.fetch;
  const touched = new Set();
  try {
    net.Socket.prototype.connect = function (...args) { egress.push('socket'); return connect.apply(this, args); };
    globalThis.fetch = (...args) => { egress.push('fetch'); return fetch(...args); };
    const requests = f.h.requests.length, outbox = f.h.mailbox.outbox().length;
    // Only store, linked, now and the optional local change notification are read; no network port exists.
    const ports = new Proxy({ store: () => f.h.store(), linked: () => true, now: () => T }, { get: (t, k) => { touched.add(String(k)); return t[k]; } });
    const s = createMessageSearch(ports);
    await s.recordMessageHistory(history);
    s.query('lantern'); s.query('zephyr', { chatRef: chatRef('conv-jonas') }); s.transcript(chatRef('conv-mara'), messageRef('conv-mara', 'm1'));
    await s.deleteMessage('conv-mara', 'm1'); await s.pruneExpired();
    await f.seed(); await results(f, 'lantern'); await f.call('messages.open', { chatRef: chatRef('conv-mara'), messageRef: '' });
    assert.deepEqual(egress, []);
    assert.equal(f.h.requests.length, requests, 'no relay request');
    assert.equal(f.h.mailbox.outbox().length, outbox, 'nothing queued to send');
    assert.deepEqual([...touched].sort(), ['changed', 'linked', 'now', 'store']);
    for (const file of ['src/main/search.ts', 'src/main/search-boundary.ts']) {
      const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
      assert.doesNotMatch(source, /https|fetch\(|socket|enqueue|node:(net|http|dns|tls)|from '\.\/(unlink-ports|delivery|delivery-ports|sync-ports|link-ports|outbox)\.js'/, file);
    }
  } finally { net.Socket.prototype.connect = connect; globalThis.fetch = fetch; await f.cleanup(); }
});
