// MSGR-13.2-DESKTOP: the chat list and New message in the MAIN process, through the production chats.ts / chats-boundary.ts
// and dispatchCapability() over state written only by production writers (fixtures/chats/state.mjs: the phone's snapshot
// applied by the real initial-sync path, outbox.ts drafts, recordConversationActivity()). The iOS behavior of record is
// MSGR-4.5-IOS: pinned first then newest by last activity; message requests counted, never listed; a title or "Unknown",
// never an aci or number. The renderer side (rows, badges, selection, the keyboard picker) is chats-capability.test.mjs.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as chatsModule from '../dist/main/chats.js';
import * as boundaryModule from '../dist/main/chats-boundary.js';
import { capabilities } from '../dist/main/security.js';
import { T, acis, chatsFixture, day, hashes, hour, snapshot } from './fixtures/chats/state.mjs';

const { activityFormat, activityRecordId, chatsNamespace, createChats, startedFormat, startedRecordId } = chatsModule;
const { timeLabel } = boundaryModule;
const listAll = async (f) => {
  const s = await f.call('chats.status'), rows = [];
  for (let index = 0; index < s.rows; index++) rows.push(await f.call('chats.list', { index }));
  return { status: s, rows };
};
const titles = (rows) => rows.map((r) => r.title || 'Unknown');
/** The picker contacts as the renderer reads them (status, then every index). */
const pickerAll = async (f) => {
  const s = await f.call('chats.status'), list = [];
  for (let index = 0; index < s.contacts; index++) list.push(await f.call('chats.contact', { index }));
  return list;
};
/** The opaque ref the picker offers for `name`. */
const refOf = async (f, name) => (await pickerAll(f)).find((c) => c.name === name).ref;
/** A well-formed contact ref that no contact carries. */
const strangerRef = 'a'.repeat(32);
const conversationCount = (f) => f.h.store().get('profile', 'linked-state').conversations.length;

test('AC1 ordering: pinned first, then newest by last activity (never-active last, stable id tie-break); requests counted, never listed', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    assert.deepEqual(titles(f.chats.rows()), ['Mara Okafor', 'Note to Self', 'Jonas Reyes', 'Priya Lal', 'Unknown']);
    assert.equal(f.chats.requests(), 1);
    assert.ok(!f.chats.rows().some((r) => r.title === 'Stranger'), 'a pending request is never a row');
    const { status, rows } = await listAll(f);
    assert.deepEqual([status.schemaVersion, status.linked, status.rows, status.requests], [1, true, 5, 1]);
    assert.deepEqual(titles(rows), ['Mara Okafor', 'Note to Self', 'Jonas Reyes', 'Priya Lal', 'Unknown']);
    // Equal activity times order by conversation id (conv-jonas < conv-priya), never by arrival.
    await f.chats.recordConversationActivity('conv-priya', { at: T - hour, unreadCount: 0, mentioned: false });
    assert.deepEqual(titles(f.chats.rows()).slice(2), ['Jonas Reyes', 'Priya Lal', 'Unknown']);
    await f.chats.recordConversationActivity('conv-priya', { at: T - hour + 1, unreadCount: 0, mentioned: false });
    assert.deepEqual(titles(f.chats.rows()).slice(2), ['Priya Lal', 'Jonas Reyes', 'Unknown'], 'one millisecond newer is newer');
    // A pinned conversation stays above every newer unpinned one.
    await f.chats.recordConversationActivity('conv-quiet', { at: T, unreadCount: 0, mentioned: false });
    assert.deepEqual(titles(f.chats.rows()), ['Mara Okafor', 'Note to Self', 'Unknown', 'Priya Lal', 'Jonas Reyes']);
  } finally { await f.cleanup(); }
});

test('MSGR-19.3-DESKTOP activity token: moves only with a row\'s latest activity (never with a new day), numbered in activity order, no time', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    const tokens = async () => Object.fromEntries((await listAll(f)).rows.map((r) => [r.title || 'Unknown', r.activity]));
    const first = await tokens();
    assert.ok(Object.values(first).every((t) => Number.isSafeInteger(t) && t >= 0 && t < 1000), 'a small per-launch counter, never a timestamp');
    assert.equal(first['Note to Self'], 0, 'a never-active row has no token');
    assert.ok(first['Mara Okafor'] < first['Priya Lal'] && first['Priya Lal'] < first['Jonas Reyes'], 'numbered oldest activity first');
    const before = (await f.call('chats.status')).revision;
    f.clock.now += 2 * day;
    const later = await tokens(), status = await f.call('chats.status');
    assert.deepEqual(later, first, 'a day rollover relabels rows but moves no token');
    assert.notEqual(status.revision, before, 'the labels themselves still repaint');
    await f.chats.recordConversationActivity('conv-mara', { at: T - 10 * day, unreadCount: 1, mentioned: false });
    assert.deepEqual(await tokens(), first, 'an older activity time (kept, never moved back) moves nothing');
    await f.chats.recordConversationActivity('conv-priya', { at: f.clock.now, unreadCount: 0, mentioned: false });
    const moved = await tokens();
    assert.ok(moved['Priya Lal'] > Math.max(...Object.values(first)), 'new activity takes the next token');
    assert.deepEqual({ ...moved, 'Priya Lal': first['Priya Lal'] }, first, 'only that row moved');
  } finally { await f.cleanup(); }
});

test('AC1 every named row state through the production dispatcher: pinned, unread, mention, draft, Note to Self, time', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    const { rows } = await listAll(f);
    const by = (title) => rows.find((r) => r.title === title);
    assert.deepEqual(Object.keys(rows[0]), Object.keys(capabilities['chats.list'].response));
    const strip = ({ schemaVersion, found, ref, activity, ...rest }) => rest;
    assert.deepEqual(strip(by('Mara Okafor')), { title: 'Mara Okafor', kind: 'direct', onTop: true, timeLabel: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(T - 3 * day).getUTCDay()],
      unreadCount: 1, mentioned: false, draftPreview: '' });
    assert.deepEqual(strip(by('Note to Self')), { title: 'Note to Self', kind: 'noteToSelf', onTop: true, timeLabel: '', unreadCount: 0, mentioned: false, draftPreview: '' });
    assert.deepEqual(strip(by('Jonas Reyes')), { title: 'Jonas Reyes', kind: 'direct', onTop: false, timeLabel: '07:15', unreadCount: 3, mentioned: true, draftPreview: '' });
    assert.deepEqual(strip(by('Priya Lal')), { title: 'Priya Lal', kind: 'direct', onTop: false, timeLabel: '06:15', unreadCount: 0, mentioned: false,
      draftPreview: 'I can cover Thursday if' }, 'the draft preview is the first line of the real msgr-drafts/1 record');
    assert.deepEqual(strip(rows[4]), { title: '', kind: 'direct', onTop: false, timeLabel: '', unreadCount: 0, mentioned: false, draftPreview: '' });
    assert.equal(new Set(rows.map((r) => r.ref)).size, 5, 'every row has its own stable ref');
    assert.deepEqual((await f.call('chats.list', { index: 5 })), { schemaVersion: 1, found: false, ref: '', title: '', kind: '', onTop: false, timeLabel: '',
      unreadCount: 0, mentioned: false, draftPreview: '', activity: 0 });
    // A cleared draft disappears; the refs are stable across reads.
    await f.h.mailbox.saveDraft('conv-priya', '', T);
    const again = await listAll(f);
    assert.equal(again.rows.find((r) => r.title === 'Priya Lal').draftPreview, '');
    assert.deepEqual(again.rows.map((r) => r.ref).sort(), rows.map((r) => r.ref).sort());
  } finally { await f.cleanup(); }
});

test('AC1 a newer activity reorders the list and changes the revision; the writer keeps the later time and refuses malformed input', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    const before = await f.call('chats.status');
    await f.chats.recordConversationActivity('conv-priya', { at: T, unreadCount: 2, mentioned: false });
    assert.deepEqual(titles(f.chats.rows()), ['Mara Okafor', 'Note to Self', 'Priya Lal', 'Jonas Reyes', 'Unknown']);
    const after = await f.call('chats.status');
    assert.notEqual(after.revision, before.revision, 'the renderer refetches only on a new revision');
    assert.equal((await f.call('chats.status')).revision, after.revision, 'an unchanged list keeps its revision');
    // An older report never moves a conversation back in time.
    await f.chats.recordConversationActivity('conv-priya', { at: T - day, unreadCount: 0, mentioned: false });
    assert.equal(f.chats.rows().find((r) => r.title === 'Priya Lal').lastActivityAt, T);
    for (const [id, activity] of [['', { at: T, unreadCount: 0, mentioned: false }], ['conv-x', { at: -1, unreadCount: 0, mentioned: false }],
      ['conv-x', { at: T, unreadCount: 1.5, mentioned: false }], ['conv-x', { at: T, unreadCount: 0, mentioned: 'yes' }], ['conv-x', null]]) {
      await assert.rejects(f.chats.recordConversationActivity(id, activity), /activity refused/);
    }
    const record = f.h.store().get(chatsNamespace, activityRecordId);
    assert.equal(record.format, activityFormat);
  } finally { await f.cleanup(); }
});

test('AC1 an off-schema local record fails closed (no rows, no start) and is never overwritten', async () => {
  const f = await chatsFixture();
  try {
    await f.h.store().put(chatsNamespace, activityRecordId, { format: activityFormat, activity: [{ conversationId: 'conv-mara', lastActivityAt: 'soon' }] });
    assert.deepEqual(f.chats.rows(), []);
    assert.equal(await f.chats.start(strangerRef), null);
    await assert.rejects(f.chats.recordConversationActivity('conv-mara', { at: T, unreadCount: 0, mentioned: false }), /unreadable/);
    assert.equal(f.h.store().get(chatsNamespace, activityRecordId).activity[0].lastActivityAt, 'soon');
  } finally { await f.cleanup(); }
});

test('AC2 the picker lists already-synced contacts by display name and an opaque per-launch ref only: no aci, number or hash; pending/blocked excluded', async () => {
  const f = await chatsFixture();
  try {
    const s = await f.call('chats.status');
    assert.equal(s.contacts, 5);
    const names = [];
    for (let index = 0; index <= s.contacts; index++) names.push(await f.call('chats.contact', { index }));
    assert.deepEqual(names.map((c) => [c.found, c.name]), [[true, 'dad.04'], [true, 'Jonas Reyes'], [true, 'lena.06'], [true, 'Mara Okafor'],
      [true, 'Priya Lal'], [false, '']], 'sorted by name; the conversation title wins over the username; the pending Stranger is not offered');
    assert.deepEqual(Object.keys(names[0]), Object.keys(capabilities['chats.contact'].response));
    const refs = names.slice(0, 5).map((c) => c.ref);
    assert.ok(refs.every((r) => /^[0-9a-f]{32}$/.test(r)), 'each contact ref is 32 hex characters');
    assert.equal(new Set(refs).size, 5, 'one ref per contact');
    assert.equal(names[5].ref, '');
    assert.deepEqual((await pickerAll(f)).map((c) => c.ref), refs, 'stable within a launch');
    // Another launch (another chats instance) keys its refs afresh: a ref is not a stable digest of the aci.
    const other = createChats({ store: () => f.h.store(), linked: () => true, drafts: () => [], now: () => T });
    assert.ok(other.contacts().every((c) => !refs.includes(c.ref)));
    assert.equal(await other.start(refs[3]), null, 'an earlier launch\'s ref starts nothing');
  } finally { await f.cleanup(); }
});

test('AC2 a pick names the contact, not a list position: the contact list changing under an open picker never starts someone else', async () => {
  const f = await chatsFixture();
  try {
    const before = await pickerAll(f), lena = await refOf(f, 'lena.06'), dad = await refOf(f, 'dad.04');
    assert.equal(before[2].name, 'lena.06');
    // A newer phone snapshot (while the picker is open) adds a contact that sorts first: every later index shifts by one.
    const contacts = [...snapshot.contacts, { aci: acis.quiet, numberHashes: [], username: 'aaron.00' }];
    await f.apply({ ...snapshot, contacts });
    const now = await pickerAll(f);
    assert.deepEqual(now.map((c) => c.name).slice(0, 3), ['aaron.00', 'dad.04', 'Jonas Reyes'], 'position 2 is now someone else');
    const started = await f.call('chats.start', { ref: lena });
    assert.equal(started.started, true);
    assert.equal(f.chats.rows().find((r) => r.ref === started.ref).title, 'lena.06', 'the picked contact, wherever it now sorts');
    assert.deepEqual(f.h.store().get(chatsNamespace, startedRecordId).started.map((s) => s.recipientAci), [acis.lena]);
    // A contact no longer offered (dad.04 became a message request) starts nothing and records nothing.
    await f.apply({ ...snapshot, contacts, conversations: [...snapshot.conversations, { id: 'conv-dad', kind: 'direct', recipientAci: acis.dad,
      timerSeconds: 0, pinned: false, blocked: false, requestState: 'pending' }] });
    assert.ok(!(await pickerAll(f)).some((c) => c.name === 'dad.04'));
    assert.deepEqual(await f.call('chats.start', { ref: dad }), { schemaVersion: 1, started: false, ref: '' });
    assert.equal(f.h.store().get(chatsNamespace, startedRecordId).started.length, 1);
  } finally { await f.cleanup(); }
});

test('one status poll derives the list once; the rows and contacts it counts are read from that snapshot, not re-derived per index', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    let derived = 0;
    const counted = Object.freeze({ ...f.chats, overview: () => { derived++; return f.chats.overview(); },
      rows: () => { throw new Error('re-derived the rows'); }, contacts: () => { throw new Error('re-derived the contacts'); } });
    const handlers = boundaryModule.chatsBoundary(() => counted, () => T);
    const s = await handlers['chats.status']({});
    const rows = [], contacts = [];
    for (let index = 0; index < s.rows; index++) rows.push(handlers['chats.list']({ index }));
    for (let index = 0; index < s.contacts; index++) contacts.push(handlers['chats.contact']({ index }));
    assert.equal(derived, 1, 'status + every row + every contact = one derivation');
    assert.deepEqual(rows.map((r) => r.title || 'Unknown'), ['Mara Okafor', 'Note to Self', 'Jonas Reyes', 'Priya Lal', 'Unknown']);
    assert.equal(contacts.length, 5);
    // A start drops the snapshot, so the next read shows the new row; the next status derives again.
    await handlers['chats.start']({ ref: contacts.find((c) => c.name === 'lena.06').ref });
    assert.ok([0, 1, 2, 3, 4, 5].map((index) => handlers['chats.list']({ index }).title).includes('lena.06'));
    await handlers['chats.status']({});
    assert.equal(derived, 3);
  } finally { await f.cleanup(); }
});

test('AC2 starting a contact that already has a conversation returns that row and creates nothing', async () => {
  const f = await chatsFixture();
  try {
    const rowsBefore = f.chats.rows(), conversations = conversationCount(f);
    const started = await f.call('chats.start', { ref: await refOf(f, 'Mara Okafor') });
    assert.deepEqual([started.schemaVersion, started.started], [1, true]);
    assert.equal(started.ref, rowsBefore.find((r) => r.title === 'Mara Okafor').ref);
    assert.equal(f.chats.rows().length, rowsBefore.length, 'no duplicate thread');
    assert.equal(conversationCount(f), conversations);
    assert.equal(f.h.store().get(chatsNamespace, startedRecordId), undefined, 'no local conversation record was written');
  } finally { await f.cleanup(); }
});

test('AC2 starting a new contact creates exactly one accepted direct conversation, idempotent across repeats and concurrent calls', async () => {
  const f = await chatsFixture();
  try {
    const before = f.chats.rows().length;
    const ref = await refOf(f, 'lena.06');
    const [a, b] = await Promise.all([f.call('chats.start', { ref }), f.call('chats.start', { ref })]);
    const c = await f.call('chats.start', { ref });
    assert.equal(a.started, true); assert.equal(a.ref, b.ref); assert.equal(a.ref, c.ref);
    const rows = f.chats.rows();
    assert.equal(rows.length, before + 1, 'exactly one new thread');
    const lena = rows.find((r) => r.ref === a.ref);
    assert.deepEqual([lena.title, lena.kind, lena.pinned, lena.lastActivityAt], ['lena.06', 'direct', false, T]);
    assert.equal(rows.indexOf(lena), 2, 'the new conversation is the newest unpinned row');
    const record = f.h.store().get(chatsNamespace, startedRecordId);
    assert.equal(record.format, startedFormat);
    assert.deepEqual(record.started.map((s) => s.recipientAci), [acis.lena]);
    // A later phone snapshot carrying a conversation for the same contact supersedes the local one: still one thread.
    await f.apply({ ...snapshot, conversations: [...snapshot.conversations, { id: 'conv-lena', kind: 'direct', recipientAci: acis.lena, title: 'Lena Park',
      timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' }] });
    const merged = f.chats.rows();
    assert.equal(merged.length, before + 1);
    assert.deepEqual([merged.filter((r) => r.title === 'Lena Park').length, merged.filter((r) => r.title === 'lena.06').length], [1, 0]);
    const restart = await f.call('chats.start', { ref: await refOf(f, 'Lena Park') });
    assert.equal(restart.ref, merged.find((r) => r.title === 'Lena Park').ref, 'starting again opens the phone\'s conversation');
    // A malformed or unknown ref starts nothing.
    for (const bad of ['', 'x', ref.toUpperCase(), `${ref}0`, strangerRef]) {
      assert.deepEqual(await f.call('chats.start', { ref: bad }), { schemaVersion: 1, started: false, ref: '' }, bad);
    }
    assert.equal(f.chats.rows().length, before + 1);
  } finally { await f.cleanup(); }
});

test('AC2 no network: listing contacts, filtering and starting send no request and queue no message', async () => {
  const f = await chatsFixture();
  try {
    const requests = f.h.requests.length, outbox = f.h.mailbox.outbox().length;
    const picker = await pickerAll(f);
    await f.call('chats.start', { ref: picker[0].ref }); await f.call('chats.start', { ref: picker[3].ref });
    await f.call('chats.list', { index: 0 });
    assert.equal(f.h.requests.length, requests, 'no relay request (no search query, no directory lookup)');
    assert.equal(f.h.mailbox.outbox().length, outbox, 'nothing queued to send');
    const source = await readFile(new URL('../src/main/chats.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /https|fetch|socket|enqueue|from '\.\/(unlink-ports|delivery|delivery-ports|sync-ports|link-ports)\.js'/);
  } finally { await f.cleanup(); }
});

test('chats.* refuse malformed payloads and foreign senders, and nothing secret or identifying crosses IPC', async () => {
  const f = await chatsFixture();
  try {
    await f.seed();
    const crossed = [];
    crossed.push(await f.call('chats.status'));
    for (let index = 0; index < 6; index++) crossed.push(await f.call('chats.list', { index }), await f.call('chats.contact', { index }));
    crossed.push(await f.call('chats.start', { ref: crossed[2].ref }));
    for (const [channel, payload] of [['chats.list', {}], ['chats.list', { index: '0' }], ['chats.contact', null], ['chats.start', { index: 0 }],
      ['chats.start', { ref: crossed[2].ref, aci: acis.dad }], ['chats.start', { ref: 0 }],
      ['chats.start', { query: 'dad' }], ['chats.status', { refresh: true }]]) {
      await assert.rejects(f.call(channel, payload), /^Error: capability refused$/, `${channel} ${JSON.stringify(payload)}`);
    }
    await assert.rejects(f.call('chats.status', {}, 'https://evil.example/'), /^Error: capability refused$/);
    const text = JSON.stringify(crossed);
    for (const secret of [...Object.values(acis), ...hashes, 'conv-mara', 'conv-priya', 'mara.01', 'priya.02', 'you still need someone']) {
      assert.ok(!text.includes(secret), `${secret} never crosses IPC`);
    }
  } finally { await f.cleanup(); }
});

test('unlinked (or before the store opens) the list is empty and nothing can be started', async () => {
  const f = await chatsFixture();
  try {
    f.link.linked = false;
    const { revision, ...status } = await f.call('chats.status');
    assert.deepEqual(status, { schemaVersion: 1, linked: false, rows: 0, requests: 0, contacts: 0 }); assert.equal(typeof revision, 'number');
    assert.deepEqual(await f.call('chats.start', { ref: strangerRef }), { schemaVersion: 1, started: false, ref: '' });
    const storeless = createChats({ store: () => null, linked: () => true, drafts: () => [], now: () => T });
    assert.deepEqual([storeless.rows(), storeless.requests(), storeless.contacts(), await storeless.start(strangerRef)], [[], 0, [], null]);
  } finally { await f.cleanup(); }
});

test('time labels: today as 24 h time, Yesterday, a weekday within the week, else day and month', () => {
  assert.equal(timeLabel(null, T), '');
  assert.equal(timeLabel(T - hour, T), '07:15');
  assert.equal(timeLabel(T + hour, T), '09:15', 'a clock ahead of ours still reads as a time today');
  assert.equal(timeLabel(T - 9 * hour, T), 'Yesterday', 'yesterday by calendar day, not by 24 hours');
  assert.equal(timeLabel(T - 3 * day, T), ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(T - 3 * day).getUTCDay()]);
  const old = new Date(T - 30 * day);
  assert.equal(timeLabel(T - 30 * day, T), `${old.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][old.getUTCMonth()]}`
    + (old.getUTCFullYear() === new Date(T).getUTCFullYear() ? '' : ` ${old.getUTCFullYear()}`));
});

test('the chats modules log nothing and reach no diagnostics, network or key-adjacent seam', async () => {
  for (const file of ['chats.ts', 'chats-boundary.ts']) {
    const source = await readFile(new URL(`../src/main/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /console\.|createDiagnosticLog|diagnostics|native-boundary|link-native|electron/, file);
  }
  assert.deepEqual(Object.keys(boundaryModule).sort(), ['chatsBoundary', 'maxListedChats', 'maxPickerContacts', 'timeLabel']);
});
