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
import { createMessageSearch, historyRecordId, indexFormat, indexRecordId, manifestRecordId, maxResults, messageRef, searchNamespace, segmentSize, shardOf, tokenize } from '../dist/main/search.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { T, searchFixture, history, plaintextNeedles } from './fixtures/search/state.mjs';

const minute = 60_000;
const refOf = (conversationId, id) => ({ chatRef: chatRef(conversationId), messageRef: messageRef(conversationId, id) });
const found = (hits) => hits.map((h) => ({ chatRef: h.chatRef, messageRef: h.messageRef }));
const results = async (f, text, scope = '') => {
  const run = await f.call('search.run', { text, chatRef: scope });
  return Promise.all(Array.from({ length: run.count }, (_, index) => f.call('search.result', { index })));
};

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
    assert.deepEqual(Object.keys(open), ['schemaVersion', 'found', 'count', 'focus', 'revision']);
    assert.match(open.revision, /^\d+\.\d+$/, 'an opaque revision: the derive and the time-label day');
    assert.deepEqual({ ...open, revision: undefined }, { schemaVersion: 1, found: true, count: 3, focus: 0, revision: undefined });
    const rows = await Promise.all([0, 1, 2, 3].map((index) => f.call('messages.list', { index })));
    assert.deepEqual(rows.map((r) => [r.found, r.text, r.outgoing]), [[true, 'Can you bring the lantern to the cabin?', false],
      [true, 'Yes, the brass lantern is packed.', true], [true, 'Zephyr says hello from Montréal', false], [false, '', false]]);
    assert.equal(rows[0].messageRef, hit.messageRef);
    // No message asked for: the newest window, no focus; an unlisted chat: nothing.
    const newest = await f.call('messages.open', { chatRef: hit.chatRef, messageRef: '' });
    assert.deepEqual({ ...newest, revision: undefined }, { schemaVersion: 1, found: true, count: 3, focus: -1, revision: undefined });
    assert.equal(newest.revision, open.revision, 'the same derive on the same day: the same revision');
    // The time labels are relative to the local day: the next day is another revision (the derive itself is unchanged).
    f.clock.now = T + 86_400_000;
    assert.notEqual((await f.call('messages.open', { chatRef: hit.chatRef, messageRef: '' })).revision, open.revision, 'a new day is a new revision');
    assert.deepEqual(await f.call('messages.open', { chatRef: chatRef('conv-request'), messageRef: '' }), { schemaVersion: 1, found: false, count: 0, focus: -1, revision: '' });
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
    // The ports a search is composed from: only store, linked and now exist, and only they are read.
    const ports = new Proxy({ store: () => f.h.store(), linked: () => true, now: () => T }, { get: (t, k) => { touched.add(String(k)); return t[k]; } });
    const s = createMessageSearch(ports);
    await s.recordMessageHistory(history);
    s.query('lantern'); s.query('zephyr', { chatRef: chatRef('conv-jonas') }); s.transcript(chatRef('conv-mara'), messageRef('conv-mara', 'm1'));
    await s.deleteMessage('conv-mara', 'm1'); await s.pruneExpired();
    await f.seed(); await results(f, 'lantern'); await f.call('messages.open', { chatRef: chatRef('conv-mara'), messageRef: '' });
    assert.deepEqual(egress, []);
    assert.equal(f.h.requests.length, requests, 'no relay request');
    assert.equal(f.h.mailbox.outbox().length, outbox, 'nothing queued to send');
    assert.deepEqual([...touched].sort(), ['linked', 'now', 'store']);
    for (const file of ['src/main/search.ts', 'src/main/search-boundary.ts']) {
      const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
      assert.doesNotMatch(source, /https|fetch\(|socket|enqueue|node:(net|http|dns|tls)|from '\.\/(unlink-ports|delivery|delivery-ports|sync-ports|link-ports|outbox)\.js'/, file);
    }
  } finally { net.Socket.prototype.connect = connect; globalThis.fetch = fetch; await f.cleanup(); }
});
