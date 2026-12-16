// MSGR-6.11-DESKTOP: a GROUP chat's incoming bubble names its sender. The verbatim ui.js + chats.js + search.js + transcript.js
// (+ compose.js, quote.js, preview.js, multichat.js, toasts.js where a test names them) in one vm context
// (fixtures/transcript/transcript-ui.mjs over fixtures/chats/chats-ui.mjs), answered through the production dispatcher,
// search-boundary.ts, search.ts and quotes.ts by the REAL message path (fixtures/messages/harness.mjs: real libsignal group seal and
// receive). What is asserted is the DOM search.js builds: div.msg-author, FIRST in the bubble, its text exactly messages.list `sender`;
// none for a direct chat, Note to Self, an own bubble, a system row or a sender who is no participant ('').
// Only a group ATTACHMENT / VOICE row cannot come from the production receive path yet (messages.ts counts a group file unsupported
// until MSGR-6.13-DESKTOP): those rows are served as CONTROLLED, schema-complete messages.open / messages.list answers THROUGH the
// production dispatchCapability, so an off-schema row is refused there. The harness has no CSS engine: the drawn boxes, order,
// size and colour are MEASURED in Electron (test/layout/text-size.mjs authorScan, test/workspace-layout.test.mjs); here the shipped
// CSS rules are pinned. Node identity is asserted with ===: a strict-equal diff over the cyclic fake DOM never finishes rendering.
// Named gaps: the artboard's "· role" suffix, its per-sender author ink ({{m.authorInk}}; every .msg-author is
// --color-ink-blue) and the avatar beside a group bubble; no real screen-reader (AX tree) pass.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice, bob, entrypoint, extraMemberAcis, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { messageFrame, textDoc } from './fixtures/messages/peers.mjs';
import { names as toastNames, toastFixture } from './fixtures/toasts/toasts-ui.mjs';
import { loadTranscriptUi } from './fixtures/transcript/transcript-ui.mjs';
import { createQuoteAuthors } from '../dist/main/quotes.js';
import { searchBoundary } from '../dist/main/search-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';

const GROUP = 'Book club', ALICE = 'Alice Liddell', SELF = 'Note to Self', BOB = 'bob.42';
const finish = async (f) => { await f.settled('drained before cleanup').catch(() => {}); await f.cleanup(); };
const boxOf = (n) => (n.className === 'msg-own' ? n : n.children[0]);
const classes = (n) => boxOf(n).children.map((c) => c.className);
const authorOf = (n) => boxOf(n).children.find((c) => c.className === 'msg-author') ?? null;
// What goes into a deepEqual is text, never a node: the diff of a failing comparison over the cyclic fake DOM never finishes.
const said = (n) => authorOf(n)?.textContent ?? null;
const incoming = (log) => log.children.filter((n) => n.className === 'msg');
const textRow = (log, text) => log.children.find((n) => boxOf(n).children.some((c) => c.className !== 'msg-author' && c.textContent === text));

/** Edits the synced state (the snapshot's contacts / groups) of the linked computer, as a phone sync would. */
const edit = async (f, change) => { const s = readApplied(f.h.store()); await f.h.store().put(syncNamespace, linkedStateRecordId, change(s)); };
const nameBob = (f, username) => edit(f, (s) => ({ ...s, contacts: s.contacts.some((c) => c.aci === bob) ? s.contacts.map((c) => (c.aci === bob ? { ...c, username } : c))
  : [...s.contacts, { ...s.contacts[0], aci: bob, username }] }));
const members = (f, keep) => edit(f, (s) => ({ ...s, groups: s.groups.map((g) => (g.groupId === groupId ? { ...g, members: g.members.filter(keep) } : g)) }));
/** messages.open's revision and every messages.list row of `title`, read as the renderer reads them. */
const listed = async (call, f, title) => { const o = await call('messages.open', { chatRef: await f.ref(title), messageRef: '' });
  return { revision: o.revision, rows: await Promise.all(Array.from({ length: o.count }, (_, index) => call('messages.list', { index }))) }; };

/** Book club: this account's own text, then Bob (a synced username) and X (no name) each send one, through real group crypto. */
async function groupFixture() {
  const f = await messagesFixture({ extraMembers: 1 });
  const [x] = extraMemberAcis(1), b = f.device(bob), xd = f.device(x), T0 = f.h.clock.now - 60_000;
  await f.call('messages.send', { ref: await f.ref(GROUP), text: 'hello group', quoteRef: '' }); await f.settled('group hello');
  for (const d of [b, xd]) { await f.groupReads(d); await f.deliver([await f.frame(d, await d.distribution(groupId))]); }
  const group = async (d, doc) => f.deliver([messageFrame({ type: 'ciphertext', sourceAci: d.aci, sourceDeviceId: 1, timestamp: doc.timestamp, groupId, content: await d.groupSeal(groupId, doc) })]);
  await group(b, textDoc(T0, 'bob asks')); await group(xd, textDoc(T0 + 1, 'x answers'));
  await nameBob(f, BOB);
  return Object.assign(f, { x });
}

test('MSGR-6.11 AC1 group text bubbles show the sender exactly as messages.list names it, ahead of the text', async () => {
  const f = await groupFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(GROUP);
    const { rows } = await listed(f.call, f, GROUP), shown = incoming(view.t);
    assert.deepEqual(shown.map((n) => n.children[0].children[0].textContent), [BOB, 'Someone'], 'Bob by his synced username, X (no name) as Someone');
    for (const n of shown) {
      const m = rows.find((r) => r.messageRef === n.dataset.messageRef), box = boxOf(n);
      assert.ok(m && m.sender !== '', 'main resolved a sender for the row');
      assert.deepEqual([box.children[0].className, box.children[0].textContent, box.children[1].textContent, box.children[2].className], ['msg-author', m.sender, m.text, 'msg-meta']);
      assert.equal(n.dataset.sender, m.sender, 'data-sender (the quote chip\'s name) is the same value');
    }
  } finally { await finish(f); }
});

test('MSGR-6.11 AC2 a direct chat and Note to Self draw no author line, though their rows carry a sender', async () => {
  const f = await messagesFixture(), a1 = f.device(alice, 1), T = f.h.clock.now - 120_000;
  try {
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'hi from Alice'))]);
    // Note to Self: an incoming-flagged row by this account (sender "You", non-empty): only the chat's kind keeps it out.
    await f.h.search.recordMessageHistory([{ conversationId: 'note-to-self', id: `${f.h.ctx.aci}:${T}`, at: T, outgoing: false, text: 'a note', expiresAt: null }]);
    const view = await loadTranscriptUi(f);
    await view.open(ALICE);
    const direct = incoming(view.t);
    assert.deepEqual([direct.length, direct[0].dataset.sender, said(direct[0])], [1, ALICE, null], 'data-sender is present, nothing is drawn');
    await view.open(SELF);
    const self = incoming(view.t);
    assert.deepEqual([self.length, self[0].dataset.sender, said(self[0])], [1, 'You', null]);
  } finally { await finish(f); }
});

test('MSGR-6.11 AC2 an own bubble (sent, and the optimistic one) and a system row in a group draw no author line', async () => {
  const f = await groupFixture();
  try {
    await f.h.search.recordMessageHistory([{ conversationId: 'conv-group', id: 'system-timer:6-11', at: f.h.clock.now - 5000, outgoing: false, text: '', expiresAt: null, system: 3600 }]);
    const held = { call: (channel, payload) => (channel === 'messages.send' ? new Promise(() => {}) : f.call(channel, payload)) };
    const view = await loadTranscriptUi(held, { composer: true });
    await view.open(GROUP);
    const own = view.t.children.find((n) => n.className === 'msg-own'), system = view.t.children.find((n) => n.className === 'msg-system');
    assert.ok(own && system, 'the sent row and the timer row show');
    assert.deepEqual([said(own), system.children.map((c) => c.className)], [null, ['msg-system-text', 'msg-meta']], 'the timer row is one line of text and a time');
    assert.ok(incoming(view.t).every((n) => said(n) !== null), 'control: the group\'s incoming rows do carry one');
    // messages.send is held unanswered: what shows is the MSGR-14.25 keypress bubble alone, in the frame it is inserted.
    const field = view.by('composer-field');
    field.value = 'quick one'; field.dispatch('input'); field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => view.t.children.some((n) => n.dataset.pending !== undefined), 'the provisional bubble inserted');
    const pending = view.t.children.find((n) => n.dataset.pending !== undefined);
    assert.deepEqual([pending.className, said(pending)], ['msg-own', null]);
  } finally { await finish(f); }
});

test('MSGR-6.11 AC2 / AC3 a sender who is no participant (\'\') draws no line, and leaving or rejoining the roster updates the SAME row in place', async () => {
  const f = await groupFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(GROUP);
    const bobRow = textRow(view.t, 'bob asks'), xRow = textRow(view.t, 'x answers'), bobAuthor = authorOf(bobRow);
    const roster = readApplied(f.h.store()).groups.find((g) => g.groupId === groupId).members;
    assert.deepEqual([said(xRow), xRow.dataset.sender], ['Someone', 'Someone']);
    await members(f, (m) => m.aci !== f.x);
    await view.poll();
    assert.ok(textRow(view.t, 'x answers') === xRow && authorOf(bobRow) === bobAuthor, 'the rows were kept, not rebuilt');
    assert.deepEqual([said(xRow), xRow.dataset.sender, classes(xRow)], [null, '', ['', 'msg-meta']], 'no empty or invented line');
    // A fresh load builds the row without one too (bubble(), not the in-place path).
    const again = await loadTranscriptUi(f);
    await again.open(GROUP);
    assert.deepEqual([said(textRow(again.t, 'x answers')), said(textRow(again.t, 'bob asks'))], [null, BOB]);
    // X rejoins: the line comes back at the FRONT of the same node.
    await edit(f, (s) => ({ ...s, groups: s.groups.map((g) => (g.groupId === groupId ? { ...g, members: roster } : g)) }));
    await view.poll();
    assert.deepEqual([textRow(view.t, 'x answers') === xRow, classes(xRow), said(xRow)], [true, ['msg-author', '', 'msg-meta'], 'Someone']);
  } finally { await finish(f); }
});

test('MSGR-6.11 AC3 a member\'s profile name change shows on the next re-derive: same node, no reopen, a moved revision', async () => {
  const f = await groupFixture();
  try {
    // main.ts's own wiring (createQuoteAuthors with profileName, searchBoundary with profiles.revision()); only the profiles port is controlled.
    const profileNames = new Map([[bob, 'Bob P']]); let profileRev = 1;
    const quotes = createQuoteAuthors({ own: () => f.h.ctx.aci, store: () => f.h.store(), members: () => f.h.chats.members(), profileName: (aci) => profileNames.get(aci) });
    const handlers = { ...f.handlers, ...searchBoundary(() => f.h.search, () => f.h.chats, () => f.h.clock.now, () => f.receipts, () => null, () => quotes, () => f.h.ctx.aci, () => profileRev) };
    const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const view = await loadTranscriptUi({ call });
    await view.open(GROUP);
    const row = textRow(view.t, 'bob asks'), load = view.t.dataset.load, before = await listed(call, f, GROUP);
    assert.equal(said(row), 'Bob P');
    profileNames.set(bob, 'Robert'); profileRev++;
    await view.poll();
    const after = await listed(call, f, GROUP), m = after.rows.find((r) => r.messageRef === row.dataset.messageRef);
    assert.ok(textRow(view.t, 'bob asks') === row, 'the same node');
    assert.deepEqual([said(row), m.sender, view.t.dataset.load, before.revision !== after.revision], ['Robert', 'Robert', load, true], 'no new load: only the timer re-derive ran');
  } finally { await finish(f); }
});

test('MSGR-6.11 AC3 a changed synced username shows on the next re-derive, in place', async () => {
  const f = await groupFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(GROUP);
    const row = textRow(view.t, 'bob asks'), load = view.t.dataset.load, before = await listed(f.call, f, GROUP);
    await nameBob(f, 'bob.43');
    await view.poll();
    const after = await listed(f.call, f, GROUP), m = after.rows.find((r) => r.messageRef === row.dataset.messageRef);
    assert.ok(textRow(view.t, 'bob asks') === row);
    assert.deepEqual([said(row), m.sender, row.dataset.sender, view.t.dataset.load, before.revision !== after.revision], ['bob.43', 'bob.43', 'bob.43', load, true]);
  } finally { await finish(f); }
});

test('MSGR-6.11 AC3 a group preview column re-derives with ITS chat\'s kind: its new bubble has the author, the active direct chat\'s rows none', async () => {
  const f = await toastFixture();
  try {
    const b = f.device(bob), union = toastNames.union;
    await f.call('messages.send', { ref: await f.ref(union), text: 'hello union', quoteRef: '' }); await f.settled('group hello');
    await f.groupReads(b); await f.deliver([await f.frame(b, await b.distribution(groupId))]);
    await f.receive('mara', 'direct hello');
    const v = await f.load(), active = v.by('transcript'); await v.open('mara');
    v.by('multi-toggle').click(); await v.add('union'); await v.open('mara');
    const doc = textDoc(f.h.clock.now += 1000, 'union arrival');
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: b.aci, sourceDeviceId: 1, timestamp: doc.timestamp, groupId, content: await b.groupSeal(groupId, doc) })]);
    await v.poll();
    const row = textRow(v.log('union'), 'union arrival');
    assert.ok(row, 'the arrival was reconciled into the preview column');
    const sender = (await listed(f.call, f, union)).rows.find((r) => r.messageRef === row.dataset.messageRef).sender;
    assert.deepEqual([sender !== '', said(row)], [true, sender]);
    assert.ok(incoming(active).length > 0 && incoming(active).every((n) => said(n) === null), 'the active (direct) column draws none');
  } finally { await f.cleanup(); }
});

// ---- controlled rows: the production dispatcher over schema-complete answers (a group file row has no production receive path yet) ----
const full = Object.freeze({ schemaVersion: 1, found: true, messageRef: '', text: '', timeLabel: '09:00', sequence: 0, outgoing: false, state: '', kind: 'text', fileLabel: '', sizeLabel: '',
  attachmentState: '', editable: false, edited: false, quoteState: '', quoteSender: '', quoteText: '', quoteRef: '', sender: BOB, quotable: true, reactions: '', reactable: false,
  gapAbove: 'default', dayLabel: '' }); // MSGR-34.3-DESKTOP: the two REQUIRED time-gap fields (this suite's controlled rows draw no separator)
const rowRef = (n) => String(n).padStart(32, '0');
const row = (n, over = {}) => ({ ...full, messageRef: rowRef(n), sequence: n, text: `line ${n}`, ...over });
const file = (n, state, over = {}) => row(n, { kind: 'attachment', fileLabel: `photo${n}.jpg`, sizeLabel: '1 KB', attachmentState: state, text: '', quotable: false, ...over });
const quoting = { quoteState: 'available', quoteSender: 'alice', quoteText: 'old words', quoteRef: rowRef(9) };
let sharedFixture = null;
after(async () => { if (sharedFixture) await finish(sharedFixture); });
/** The Book club chat showing `rows` (a later set() + view.poll() re-derives them); everything else is the real harness. */
async function controlled(rows, options = {}) {
  const f = sharedFixture ??= await messagesFixture(), chatRef = await f.ref(GROUP), state = { rows, rev: 0, last: 'real' };
  const handlers = { ...f.handlers,
    'messages.open': (p) => {
      state.last = p.chatRef === chatRef ? 'ctl' : 'real';
      return state.last === 'ctl' ? { schemaVersion: 1, found: true, count: state.rows.length, focus: state.rows.findIndex((r) => r.messageRef === p.messageRef), revision: `ctl${state.rev}`, sequence: state.rows.length }
        : f.handlers['messages.open'](p);
    },
    'messages.list': (p) => (state.last === 'ctl' ? state.rows[p.index] ?? { ...full, found: false } : f.handlers['messages.list'](p)),
    // Only row 3 is an image: a 2 x 2 RGBA; every other ref (and the protection-only form) answers none.
    'attachments.thumbnail': ({ messageRef }) => (messageRef === rowRef(3) ? { schemaVersion: 1, state: 'ready', width: 2, height: 2, rgba: Buffer.alloc(16, 200).toString('base64') }
      : { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' }),
    'preview.card': () => ({ schemaVersion: 1, state: 'card', title: 'Card title', description: 'Card text', index: 0 }) };
  const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  const view = await loadTranscriptUi({ call }, options);
  await view.open(GROUP);
  return Object.assign(view, { set: (next) => { state.rows = next; state.rev++; }, node: (n) => view.t.children.find((r) => r.dataset.messageRef === rowRef(n)) });
}

test('MSGR-6.11 AC1 group attachment and voice bubbles show the author; the file block keeps its place, states, thumbnail and voice mark', async () => {
  const v = await controlled([file(1, 'transport'), file(2, 'decrypt'), file(3, 'ready'), row(4, { kind: 'voice', fileLabel: 'Voice note', sizeLabel: '0:07', attachmentState: 'ready' })]);
  try {
    for (const n of [1, 2, 3, 4]) {
      assert.deepEqual(classes(v.node(n)), ['msg-author', '', 'msg-meta', 'msg-file'], `row ${n}`);
      assert.equal(said(v.node(n)), BOB);
    }
    const block = (n) => boxOf(v.node(n)).children[3], shows = (n) => [block(n).dataset.state, block(n).children[2].textContent, block(n).children[3].hidden, block(n).children[4].hidden];
    assert.deepEqual(shows(1), ['transport', "Couldn't download", true, false], 'a download failure offers Try again, not Save');
    assert.deepEqual(shows(2), ['decrypt', "Couldn't open attachment", true, false], 'a decrypt failure is its own message');
    assert.deepEqual([shows(3)[0], shows(3)[3], block(4).dataset.voice, block(4).dataset.state], ['ready', true, 'true', 'ready']);
    await v.until(() => block(3).children.some((c) => c.className === 'msg-thumb') && v.t.dataset.thumbs !== undefined, 'the thumbnail painted inside the group bubble\'s file block');
    assert.ok(boxOf(v.node(3)).children[0].className === 'msg-author', 'the author is still first');
  } finally { await v.idle(); }
});

test('MSGR-6.11 AC1 a navigated window (a quote or search result opened) builds the group rows with their author lines too', async () => {
  const v = await controlled([row(1, { text: 'the original' }), row(2, { text: 'the reply', ...quoting, quoteRef: rowRef(1) })]);
  try {
    const loads = v.signals.transcript.length;
    boxOf(v.node(2)).children.find((c) => c.className === 'msg-quote').dispatch('click', { isTrusted: true });
    await v.until(() => v.signals.transcript.length > loads && v.t.dataset.state === 'navigated', 'the original was opened by its ref');
    assert.deepEqual([v.t.dataset.target, v.t.children.map(said)], [rowRef(1), [BOB, BOB]], 'every rebuilt row leads with its author');
    assert.deepEqual(classes(v.node(2)), ['msg-author', 'msg-quote', '', 'msg-meta']);
  } finally { await v.idle(); }
});

test('MSGR-6.11 AC4 the bubble\'s accessible text names the sender before the message text (plain and quoting group rows)', async () => {
  const v = await controlled([row(1, { text: 'plain words' }), row(2, { text: 'reply words', ...quoting })]);
  try {
    const spoken = (n) => boxOf(v.node(n)).children.filter((c) => c.getAttribute('aria-hidden') !== 'true').map((c) => c.getAttribute('aria-label') || c.textContent);
    const plain = spoken(1), reply = spoken(2);
    assert.deepEqual(plain.slice(0, 2), [BOB, 'plain words']);
    assert.deepEqual(reply.slice(0, 3), [BOB, 'Replying to alice: old words. Show the original message', 'reply words']);
    assert.ok(reply.indexOf(BOB) < reply.indexOf('reply words') && plain.indexOf(BOB) < plain.indexOf('plain words'));
  } finally { await v.idle(); }
});

test('MSGR-6.11 AC4 R1 a kept group row\'s re-derive rewrites its TEXT and file block, never the author (lead() counts it)', async () => {
  const v = await controlled([row(1, { text: 'before' }), file(2, 'transport', { text: 'caption' })]);
  try {
    const [one, two] = [v.node(1), v.node(2)];
    v.set([row(1, { text: 'after edit', edited: true }), file(2, 'ready', { text: 'caption' })]);
    await v.poll();
    assert.ok(v.node(1) === one && v.node(2) === two, 'kept, not rebuilt');
    assert.deepEqual([classes(one), said(one), boxOf(one).children[1].textContent, boxOf(one).children[2].textContent.includes('Edited')], [['msg-author', '', 'msg-meta'], BOB, 'after edit', true]);
    assert.deepEqual([classes(two), said(two), boxOf(two).children[1].textContent, boxOf(two).children[3].dataset.state, boxOf(two).children[3].children[3].hidden],
      [['msg-author', '', 'msg-meta', 'msg-file'], BOB, 'caption', 'ready', false]);
  } finally { await v.idle(); }
});

test('MSGR-6.11 AC4 R2 the quote chip of a group row quotes the message text, attributed to data-sender, never the author line', async () => {
  const v = await controlled([row(1, { text: 'bob says hi' })], { composer: true, quotes: true });
  try {
    v.node(1).children.find((c) => c.className === 'msg-reply').click();
    await v.until(() => v.by('composer-quote').dataset.quotes === '1', 'the row was quoted');
    assert.deepEqual([v.by('composer-quote-author').textContent, v.by('composer-quote-text').textContent], [BOB, 'bob says hi']);
  } finally { await v.idle(); }
});

test('MSGR-6.11 AC4 R3 a link preview card of a group row is asked for, and sits after the author (and the quote) before the text', async () => {
  const v = await controlled([row(1, { text: 'see https://news.example/a now' }), row(2, { text: 'and https://news.example/b', ...quoting })], { composer: true, quotes: true, preview: true });
  try {
    await v.until(() => Number(v.t.dataset.cards ?? 0) >= 2, 'both https rows were asked for their card');
    assert.equal(v.calls.filter((c) => c.channel === 'preview.card').length, 2, 'a group row is asked for its card (the author line is not the text)');
    assert.deepEqual([classes(v.node(1)), classes(v.node(2))], [['msg-author', 'msg-preview', '', 'msg-meta'], ['msg-author', 'msg-quote', 'msg-preview', '', 'msg-meta']]);
  } finally { await v.idle(); }
});

test('MSGR-6.11 AC4 R5 reaction chips of a group row follow the other parts, repainted in place, the author still first', async () => {
  const v = await controlled([row(1, { reactions: '❤️:2:0' })]);
  try {
    const one = v.node(1), chips = boxOf(one).children.find((c) => c.className === 'msg-reactions');
    assert.deepEqual([classes(one), chips.children.length], [['msg-author', '', 'msg-meta', 'msg-reactions'], 1]);
    v.set([row(1, { reactions: '❤️:3:1 \u{1F44D}:1:0' })]);
    await v.poll();
    assert.deepEqual([v.node(1) === one, classes(one), chips.children.length, one.dataset.ownReaction], [true, ['msg-author', '', 'msg-meta', 'msg-reactions'], 2, '❤️']);
  } finally { await v.idle(); }
});

test('MSGR-6.11 AC4 R6 an emoji-only group row is still tagged, its text span right after the author line', async () => {
  const v = await controlled([row(1, { text: '\u{1F44D}' })]);
  try {
    assert.deepEqual([v.node(1).dataset.emojiOnly, classes(v.node(1)), boxOf(v.node(1)).children[1].textContent], ['1', ['msg-author', '', 'msg-meta'], '\u{1F44D}']);
  } finally { await v.idle(); }
});

test('MSGR-6.11 AC3 / AC4 R7 a sender change and a quote added in place keep the author FIRST, on the same node', async () => {
  const v = await controlled([row(1)]);
  try {
    const one = v.node(1);
    v.set([row(1, quoting)]); await v.poll();
    assert.deepEqual([v.node(1) === one, classes(one)], [true, ['msg-author', 'msg-quote', '', 'msg-meta']], 'the new quote lands after the author');
    v.set([row(1, { ...quoting, sender: '' })]); await v.poll();
    assert.deepEqual([classes(one), one.dataset.sender], [['msg-quote', '', 'msg-meta'], ''], 'the author leaves in place');
    v.set([row(1, { ...quoting, sender: 'Robert' })]); await v.poll();
    assert.deepEqual([v.node(1) === one, classes(one), said(one)], [true, ['msg-author', 'msg-quote', '', 'msg-meta'], 'Robert'], 'it returns BEFORE the existing quote');
  } finally { await v.idle(); }
});

test('MSGR-6.11 the shipped CSS draws the author above the quote and file block, wraps a long name, and keeps the MSGR-14.28 rule', async () => {
  const css = (await readFile(new URL('../dist/renderer/workspace.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/\.msg-author \{([^}]*)\}/);
  assert.ok(rule, 'the author has its own rule');
  assert.match(rule[1], /order: -3;/, 'above .msg-quote (-2) and the file block / thumbnail (-1)');
  assert.match(rule[1], /overflow-wrap: anywhere;/);
  assert.doesNotMatch(rule[1], /#[0-9a-f]{3,8}\b|\d+px/i, 'tokens only');
  assert.match(css, /\.msg\[data-emoji-only\] \.msg-bubble > \.msg-author \+ span \{[^}]*font-size: calc\(var\(--ws-emoji-scale\) \* 1em\);/, 'a group emoji row\'s text, behind its author, stays at twice the size');
  assert.match(css, /\.msg\[data-emoji-only\] \.msg-bubble > span:first-child, \.msg-own\[data-emoji-only\] > span:first-child \{[^}]*font-size: calc\(var\(--ws-emoji-scale\) \* 1em\);/, 'the MSGR-14.28 rule is untouched');
  assert.match(css, /\.msg-quote \{[^}]*order: -2;/);
});
