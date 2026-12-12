// MSGR-13.3-DESKTOP capabilities through the production dispatcher (security.ts dispatchCapability) over search-boundary.ts,
// search.ts and chats.ts on state written only by production writers (fixtures/search/state.mjs): the registry entries,
// refusals of malformed / over-long / foreign-sender requests, the exact response schemas, snapshot semantics and that only
// opaque refs, titles, snippets, time labels, per-chat sequences and the outgoing flag cross IPC (no conversation id, message id, aci,
// hash or timestamp; MSGR-11.163-DESKTOP: "time labels", the timeLabel strings, not timestamps).
process.env.TZ = 'UTC';
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chatRef } from '../dist/main/chats.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { acis, hashes } from './fixtures/chats/state.mjs';
import { searchFixture, history, entry, T } from './fixtures/search/state.mjs';

const channels = ['search.run', 'search.result', 'messages.open', 'messages.list'];

test('the registry gains exactly search.run, search.result, messages.open and messages.list: typed, no id, aci, hash or key field', async () => {
  // Followed only by MSGR-13.8-DESKTOP's layout pair (test/chat-layout-capability.test.mjs pins it) and MSGR-13.4-DESKTOP's
  // seven folder channels (test/chat-folders-capability.test.mjs) and MSGR-13.5-DESKTOP's chats.folderUndo, then MSGR-13.6-DESKTOP's three request channels
  // (test/chat-requests-capability.test.mjs), MSGR-14.1-DESKTOP's composer three, MSGR-14.10-DESKTOP's six attachments,
  // MSGR-14.20-DESKTOP's attachments.thumbnail, MSGR-14.11-DESKTOP's attachments.image, MSGR-14.12-DESKTOP's attachments.animation,
  // MSGR-15.2-DESKTOP's three safety.* channels, MSGR-14.15-DESKTOP's messages.openUrl, MSGR-14.2-DESKTOP's messages.read
  // (test/receipts-capability.test.mjs) and MSGR-14.3-DESKTOP's typing pair; MSGR-14.6-DESKTOP's messages.edit (test/message-edit-capability.test.mjs), last.
  // ... and MSGR-14.9-DESKTOP's three timer channels after them.
  assert.deepEqual(Object.keys(capabilities).slice(-126, -120), [...channels, 'chats.layout', 'chats.setLayout']); // MSGR-15.14-DESKTOP appended four calls.*; MSGR-15.9-DESKTOP appended six call.*; MSGR-15.6-DESKTOP appended two more; MSGR-23.20-DESKTOP stories.post moved it one more; MSGR-14.8-DESKTOP appended messages.pin / messages.pins, then MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*
  assert.deepEqual(capabilities['search.run'], { request: { text: 'string', chatRef: 'string' }, response: { schemaVersion: 'number', count: 'number' } });
  assert.deepEqual(capabilities['search.result'], { request: { index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', chatRef: 'string',
    messageRef: 'string', title: 'string', snippet: 'string', timeLabel: 'string' } });
  assert.deepEqual(capabilities['messages.open'], { request: { chatRef: 'string', messageRef: 'string' },
    response: { schemaVersion: 'number', found: 'boolean', count: 'number', focus: 'number', revision: 'string', sequence: 'number' } });
  assert.deepEqual(capabilities['messages.list'], { request: { index: 'number' }, response: { schemaVersion: 'number', found: 'boolean', messageRef: 'string',
    text: 'string', timeLabel: 'string', sequence: 'number', outgoing: 'boolean', state: 'string', kind: 'string', fileLabel: 'string', sizeLabel: 'string', attachmentState: 'string',
    editable: 'boolean', edited: 'boolean',
    // MSGR-14.4-DESKTOP: the quote view, resolved at read time (test/quotes.test.mjs); flat strings, no aci or id.
    quoteState: 'string', quoteSender: 'string', quoteText: 'string', quoteRef: 'string',
    // The row's sender name by the quote attribution rule (the composer chip) and whether it may be quoted (view-once: false).
    sender: 'string', quotable: 'boolean',
    // MSGR-14.5-DESKTOP: the row's reactions (emoji:count:own, never who) and whether messages.react applies (test/reactions-capability.test.mjs).
    reactions: 'string', reactable: 'boolean',
    // MSGR-34.3-DESKTOP: the row's time-gap tier and day-and-time separator label (test/time-gaps.test.mjs); words only, never a timestamp.
    gapAbove: 'string', dayLabel: 'string' } });
  for (const channel of channels) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation/i, `${channel}.${field}`);
    }
  }
  assert.match(await read('src/preload/preload.cjs'), /'chats\.start',\n {2}'search\.run', 'search\.result', 'messages\.open', 'messages\.list',\n/);
});
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('search.* / messages.* refuse malformed and over-long payloads and foreign senders without calling the search', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    let calls = 0;
    const query = f.search.query;
    f.search = Object.freeze({ ...f.search, query: (...args) => { calls++; return query(...args); } });
    const refused = [['search.run', {}], ['search.run', { text: 'lantern' }], ['search.run', { text: 1, chatRef: '' }], ['search.run', { text: 'lantern', chatRef: '', extra: 1 }],
      ['search.run', { text: 'x'.repeat(257), chatRef: '' }], ['search.run', { text: 'lantern', chatRef: 'conv-mara' }], ['search.run', { text: 'lantern', chatRef: 'A'.repeat(32) }],
      ['search.result', { index: '0' }], ['search.result', {}], ['messages.open', { chatRef: chatRef('conv-mara') }],
      ['messages.open', { chatRef: 'conv-mara', messageRef: '' }], ['messages.open', { chatRef: chatRef('conv-mara'), messageRef: 'm1' }], ['messages.list', { index: null }]];
    for (const [channel, payload] of refused) await assert.rejects(f.call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload).slice(0, 60)}`);
    await assert.rejects(f.call('search.run', { text: 'lantern', chatRef: '' }, 'https://example.com/'), /capability refused/);
    await assert.rejects(f.call('search.run', { text: 'lantern', chatRef: '' }, 'file:///etc/passwd'), /capability refused/);
    assert.equal(calls, 0, 'no refused request reached the search');
  } finally { await f.cleanup(); }
});

test('search.run derives ONE snapshot that search.result indexes; outside it (or before any run) found: false', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    assert.deepEqual(await f.call('search.result', { index: 0 }), { schemaVersion: 1, found: false, chatRef: '', messageRef: '', title: '', snippet: '', timeLabel: '' });
    assert.deepEqual(await f.call('search.run', { text: 'lantern', chatRef: '' }), { schemaVersion: 1, count: 3 });
    const first = await f.call('search.result', { index: 0 });
    assert.deepEqual(Object.keys(first), Object.keys(capabilities['search.result'].response));
    // A write after the run does not change the snapshot being read; the next run sees it.
    await f.search.recordMessageHistory([{ conversationId: 'conv-jonas', id: 'j9', at: f.clock.now, outgoing: true, text: 'my lantern broke', expiresAt: null }]);
    assert.deepEqual(await f.call('search.result', { index: 0 }), first);
    assert.equal((await f.call('search.result', { index: 3 })).found, false);
    for (const index of [-1, 1.5, 100, 1e9]) assert.equal((await f.call('search.result', { index })).found, false, String(index));
    assert.equal((await f.call('search.run', { text: 'lantern', chatRef: '' })).count, 4);
    assert.equal((await f.call('search.result', { index: 0 })).snippet, 'my lantern broke');
    assert.deepEqual(await f.call('messages.list', { index: 0 }), { schemaVersion: 1, found: false, messageRef: '', text: '', timeLabel: '', sequence: 0, outgoing: false,
      state: '', kind: '', fileLabel: '', sizeLabel: '', attachmentState: '', editable: false, edited: false, quoteState: '', quoteSender: '', quoteText: '', quoteRef: '',
      sender: '', quotable: false, reactions: '', reactable: false, gapAbove: '', dayLabel: '' });
  } finally { await f.cleanup(); }
});

test('messages.list keeps the append sequence across edits, expiry and out-of-order timestamps, with no timestamp field; numeric metadata validates', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const ref = chatRef('conv-mara'), at = f.clock.now;
    await f.search.recordMessageHistory([
      { conversationId: 'conv-mara', id: 'expires-before', at: at - 1, outgoing: false, text: 'earlier slot expires', expiresAt: at + 30_000 },
      { conversationId: 'conv-mara', id: 'toast-time', at, outgoing: false, text: 'stable arrival time', expiresAt: null },
    ]);
    const newest = async () => {
      const open = await f.call('messages.open', { chatRef: ref, messageRef: '' });
      return f.call('messages.list', { index: open.count - 1 });
    };
    const before = await newest(); assert.equal('at' in before, false, 'no stored timestamp crosses IPC'); assert.equal(before.sequence, 5);
    assert.deepEqual(Object.keys(before), Object.keys(capabilities['messages.list'].response));
    assert.equal(await f.search.editMessage('conv-mara', 'toast-time', 'edited in place', at + 1, false), true);
    f.clock.now += 60_000;
    const after = await newest();
    assert.deepEqual([after.messageRef, after.sequence, after.text], [before.messageRef, before.sequence, 'edited in place']);
    await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'backdated', at: at - 1, outgoing: false, text: 'arrived later', expiresAt: at + 60_001 }]);
    const open = await f.call('messages.open', { chatRef: ref, messageRef: '' });
    assert.equal(open.sequence, 6);
    const rows = await Promise.all(Array.from({ length: open.count }, (_, index) => f.call('messages.list', { index })));
    const backdated = rows.find((r) => r.text === 'arrived later');
    assert.equal(backdated.sequence, 6, 'append sequence is independent of chronological window order');
    f.clock.now += 1; await f.search.pruneExpired();
    const kept = await newest(); assert.equal(kept.sequence, before.sequence, 'expiry never renumbers surviving history slots');
    const stable = await f.call('messages.open', { chatRef: ref, messageRef: '' });
    await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'already-expired', at: at - 2, outgoing: false,
      text: 'already expired append', expiresAt: at + 1 }]);
    const advanced = await f.call('messages.open', { chatRef: ref, messageRef: '' });
    assert.equal(advanced.revision, stable.revision, 'an already-expired append does not repaint unchanged visible rows');
    assert.equal(advanced.sequence, stable.sequence + 1, 'the cached frame still advances its whole-chat frontier');
    // The dispatcher must refuse malformed ordering metadata just like every other response field.
    for (const invalid of ['today', undefined, NaN, Infinity, -1, 0.5]) {
      await assert.rejects(dispatchCapability({ 'messages.list': () => ({ ...after, sequence: invalid }) },
        { senderUrl: entry, entrypoint: entry, channel: 'messages.list', payload: { index: 0 } }), /capability refused/);
    }
    await assert.rejects(dispatchCapability({ 'messages.list': () => ({ ...after, at }) },
      { senderUrl: entry, entrypoint: entry, channel: 'messages.list', payload: { index: 0 } }), /capability refused/, 'a timestamp field is refused whole');
    for (const invalid of ['today', undefined, NaN, Infinity, -1, 0.5]) {
      await assert.rejects(dispatchCapability({ 'messages.open': () => ({ ...open, sequence: invalid }) },
        { senderUrl: entry, entrypoint: entry, channel: 'messages.open', payload: { chatRef: ref, messageRef: '' } }), /capability refused/);
    }
  } finally { await f.cleanup(); }
});

test('a long message is a one-line snippet around the first matching term, at most 120 characters', async () => {
  const f = await searchFixture();
  try {
    const text = `${'filler words here. '.repeat(12)}\nthe walrus\tarrives ${'and more trailing text. '.repeat(8)}`;
    await f.search.recordMessageHistory([{ conversationId: 'conv-priya', id: 'long', at: f.clock.now, outgoing: false, text, expiresAt: null }]);
    const [hit] = await (async () => { await f.call('search.run', { text: 'walrus', chatRef: '' }); return [await f.call('search.result', { index: 0 })]; })();
    assert.ok(hit.snippet.length <= 120, String(hit.snippet.length));
    assert.match(hit.snippet, /^….*the walrus arrives .*…$/);
    assert.doesNotMatch(hit.snippet, /[\n\t]/);
  } finally { await f.cleanup(); }
});

test('nothing identifying crosses IPC: every response string is a 32-hex ref, a title, a snippet, a label or empty', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const answers = [];
    for (const text of ['lantern', 'zephyr', 'thursday']) {
      const run = await f.call('search.run', { text, chatRef: '' }); answers.push(run);
      for (let index = 0; index < run.count; index++) answers.push(await f.call('search.result', { index }));
    }
    for (const r of answers.filter((a) => a.chatRef)) {
      const open = await f.call('messages.open', { chatRef: r.chatRef, messageRef: r.messageRef }); answers.push(open);
      for (let index = 0; index < open.count; index++) answers.push(await f.call('messages.list', { index }));
    }
    const texts = new Set(history.map((m) => m.text)), titles = new Set(f.chats.rows().map((r) => r.title));
    const fields = answers.flatMap((a) => Object.entries(a).filter(([, v]) => typeof v === 'string'));
    // A messages.open revision is two counters ("<derive>.<local day>"), never an id; an outgoing row's receipt state
    // (MSGR-14.2-DESKTOP) is one of three words. MSGR-14.10-DESKTOP: a row's `kind` is text. MSGR-11.76-DESKTOP: the dotted
    // number is admitted for the `revision` field ONLY, never as any other field's value.
    const admitted = (key, s) => s === '' || s === 'text' || /^[0-9a-f]{32}$/.test(s) || texts.has(s) || titles.has(s)
      || (key === 'revision' && /^\d+\.\d+(\.\d+)?$/.test(s)) || /^(sent|delivered|read)$/.test(s) // MSGR-15.18-DESKTOP: + the profile revision once profiles moved
      || /^(\d\d:\d\d|Yesterday|Mon|Tue|Wed|Thu|Fri|Sat|Sun|[A-Z][a-z]{2} \d{1,2}(, \d{4})?)$/.test(s)
      || (key === 'gapAbove' && /^(default|wide|pause)$/.test(s)) // MSGR-34.3-DESKTOP: the gap tier and its separator label, per field only
      || (key === 'dayLabel' && /^(Today|Yesterday|[A-Z][a-z]+(, [A-Z][a-z]{2} \d{1,2}(, \d{4})?)?) \u00b7 \d\d:\d\d$/.test(s));
    assert.ok(fields.some(([key]) => key === 'revision'), 'a messages.open revision was checked');
    for (const [key, s] of fields) assert.ok(admitted(key, s), `${key}: ${s}`);
    // MSGR-11.76-DESKTOP control: the same dotted number forged into any other response field is refused.
    for (const key of ['snippet', 'title', 'text', 'timeLabel', 'messageRef', 'chatRef', 'state', 'kind']) assert.ok(!admitted(key, '1.2'), key);
    const joined = JSON.stringify(answers);
    for (const id of [...history.flatMap((m) => [m.conversationId, `"${m.id}"`]), ...Object.values(acis), ...hashes]) assert.ok(!joined.includes(id), id);
  } finally { await f.cleanup(); }
});

// ---- MSGR-34.3-DESKTOP: messages.list gapAbove / dayLabel (src/main/time-gaps.ts), through the production dispatcher ----
const gapMinute = 60_000, gapHour = 60 * gapMinute;
const ask = (row) => dispatchCapability({ 'messages.list': () => row }, { senderUrl: entry, entrypoint: entry, channel: 'messages.list', payload: { index: 0 } });

test('MSGR-34.3 AC1 the dispatcher ACCEPTS a well-formed gapAbove / dayLabel row and REFUSES every off-shape one', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const open = await f.call('messages.open', { chatRef: chatRef('conv-mara'), messageRef: '' });
    const rows = await Promise.all(Array.from({ length: open.count }, (_, index) => f.call('messages.list', { index })));
    const pause = rows.find((r) => r.gapAbove === 'pause'), other = rows.find((r) => r.gapAbove !== 'pause');
    assert.ok(pause && other, 'the seeded chat shows both a labelled and an unlabelled row');
    assert.equal(rows[0].gapAbove, 'pause', 'the first message of a conversation is labelled');
    assert.match(pause.dayLabel, / \u00b7 \d\d:\d\d$/);
    assert.equal(other.dayLabel, '');
    assert.deepEqual(await ask(pause), pause, 'a widened well-formed row is accepted');
    assert.deepEqual(await ask({ ...other, gapAbove: 'wide' }), { ...other, gapAbove: 'wide' });
    const refused = [['an unknown tier', { ...other, gapAbove: 'huge' }], ['a label on a wide row', { ...other, gapAbove: 'wide', dayLabel: pause.dayLabel }],
      ['no label on a pause row', { ...pause, dayLabel: '' }], ['a label on a default row', { ...other, dayLabel: pause.dayLabel }],
      ['an off-grammar label', { ...pause, dayLabel: 'Soon \u00b7 14:02' }], ['an over-long label', { ...pause, dayLabel: `Today${' '.repeat(80)} \u00b7 14:02` }],
      ['a raw timestamp as the label', { ...pause, dayLabel: String(Date.now()) }], ['a number tier', { ...pause, gapAbove: 1 }],
      ['a found:false row naming a tier', { schemaVersion: 1, found: false, messageRef: '', text: '', timeLabel: '', sequence: 0, outgoing: false, state: '', kind: '', fileLabel: '',
        sizeLabel: '', attachmentState: '', editable: false, edited: false, quoteState: '', quoteSender: '', quoteText: '', quoteRef: '', sender: '', quotable: false,
        reactions: '', reactable: false, gapAbove: 'default', dayLabel: '' }]];
    for (const [why, row] of refused) await assert.rejects(ask(row), /capability refused/, why);
    for (const key of ['gapAbove', 'dayLabel']) { const { [key]: _gone, ...without } = pause; await assert.rejects(ask(without), /capability refused/, `missing ${key}`); }
    assert.equal((await f.call('messages.list', { index: 10_000 })).gapAbove, '', 'a found:false row names no tier');
  } finally { await f.cleanup(); }
});

test('MSGR-34.3 AC1 the gap rule gives the same answer for every message kind in both directions, at each of the five boundaries', async () => {
  const { searchBoundary } = await import('../dist/main/search-boundary.js');
  const { dayTimeLabel } = await import('../dist/main/time-gaps.js');
  const now = new Date(2026, 11, 10, 15, 0).getTime(), prevAt = new Date(2026, 11, 10, 9, 0).getTime();
  const ref = chatRef('conv-mara'), refOf = (n) => n.toString(16).padStart(32, '0');
  // `system` rows are always incoming (outgoing: false) at the boundary, so their INPUT is iterated in both directions and the
  // answer asserted direction-independent (a literal outgoing system row cannot exist).
  const kinds = [{ kind: 'text' }, { kind: 'attachment', file: { fileLabel: 'a.pdf', sizeLabel: '1 KB', state: 'ready' } },
    { kind: 'voice', file: { fileLabel: 'v.m4a', sizeLabel: '1 KB', state: 'sent', voice: true } }, { kind: 'video', file: { fileLabel: 'v.mp4', sizeLabel: '1 KB', state: 'ready', video: true } },
    { kind: 'system', system: 3600 }, { kind: 'system', notice: 'You added Mara' }];
  const boundaries = [['19:59', 19 * gapMinute + 59_000, 'default'], ['20:00', 20 * gapMinute, 'wide'], ['2:00:00', 2 * gapHour, 'wide'], ['2:00:01', 2 * gapHour + 1000, 'pause']];
  const run = async (k, outgoing, previous, at) => {
    const files = new Map([[refOf(2), k.file]]);
    const message = (n, when, extra) => ({ messageRef: refOf(n), id: `id${n}`, at: when, text: 'hi', outgoing, edited: false, quote: null, expiresAt: null, sequence: n, quotable: true, reactions: [], ...extra });
    const messages = [...(previous === null ? [] : [message(1, previous)]), message(2, at, { ...(k.system !== undefined ? { system: k.system } : {}), ...(k.notice !== undefined ? { notice: k.notice } : {}) })];
    const search = { transcript: () => ({ messages, focus: -1, revision: '1', sequence: 2, before: null }) };
    const h = searchBoundary(() => search, () => ({ rows: () => [{ ref, title: 'Mara', kind: 'direct' }], members: () => [] }), () => now, () => null,
      () => ({ row: (m) => files.get(m) ?? null, revision: () => 0 }));
    const open = await h['messages.open']({ chatRef: ref, messageRef: '' });
    return h['messages.list']({ index: open.count - 1 });
  };
  for (const k of kinds) for (const outgoing of [false, true]) {
    for (const [name, delta, tier] of boundaries) {
      const row = await run(k, outgoing, prevAt, prevAt + delta), label = `${k.kind}${k.notice ? '/notice' : ''} outgoing=${outgoing} ${name}`;
      assert.equal(row.kind, k.kind, label);
      assert.deepEqual([row.gapAbove, row.dayLabel], [tier, tier === 'pause' ? dayTimeLabel(prevAt + delta, now) : ''], label);
    }
    const first = await run(k, outgoing, null, prevAt);
    assert.deepEqual([first.gapAbove, first.dayLabel], ['pause', dayTimeLabel(prevAt, now)], `${k.kind} outgoing=${outgoing} first message`);
    const same = await run(k, outgoing, prevAt, prevAt + 1000);
    assert.deepEqual([same.gapAbove, same.dayLabel], ['default', '']);
  }
});

test('MSGR-34.3 AC1 a 200-row window that starts mid-conversation is labelled only when the message before it is more than 2 h earlier', async () => {
  const { maxTranscript } = await import('../dist/main/search.js');
  for (const [name, hole, first] of [['a 1-minute step', gapMinute, 'default'], ['exactly 2 h', 2 * gapHour, 'wide'], ['more than 2 h', 2 * gapHour + 1, 'pause']]) {
    const f = await searchFixture();
    try {
      const total = maxTranscript + 50, base = T - 3 * 24 * gapHour;
      // Message 49 is the one just outside the window (slots 50..249 are shown); only the 49 -> 50 step differs.
      const at = (i) => base + i * gapMinute + (i >= 50 ? hole - gapMinute : 0);
      await f.search.recordMessageHistory(Array.from({ length: total }, (_, i) => ({ conversationId: 'conv-mara', id: `w${i}`, at: at(i), outgoing: i % 2 === 0, text: `window ${i}`, expiresAt: null })));
      const open = await f.call('messages.open', { chatRef: chatRef('conv-mara'), messageRef: '' });
      assert.equal(open.count, maxTranscript, name);
      const row0 = await f.call('messages.list', { index: 0 }), row1 = await f.call('messages.list', { index: 1 });
      assert.equal(row0.text, 'window 50', name);
      assert.equal(row0.gapAbove, first, name);
      assert.equal(row0.dayLabel === '', first !== 'pause', name);
      assert.equal(row1.gapAbove, 'default', `${name}: the next row is one minute later`);
    } finally { await f.cleanup(); }
  }
});
