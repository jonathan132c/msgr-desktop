// MSGR-14.16-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js +
// preview.js (fixtures/transcript/transcript-ui.mjs over fixtures/chats/chats-ui.mjs `composer: true, preview: true`) answered
// by the production dispatcher, link-preview-boundary.ts, link-preview.ts (createLinkPreviews over a controlled page seam: the
// fetch and parse are a promise the test settles), links-boundary.ts and search.ts, every message written by the production
// writer recordMessageHistory(). The Generate preview offer, its trusted-only activation, the card chip, Remove / chat switch,
// failure wording in #composer-note, the chip cleared by an answered send, and a STORED card rendered from data only (text
// nodes) with its trusted-only open through messages.openUrl. Waits use named, bounded DOM and fetch-entry signals.
// MSGR-11.103-DESKTOP: the transcript scan across a chat / column switch with a held preview.card answer, and the card's
// order (first in the bubble: DOM, focus, reading; no CSS order in the shipped stylesheet).
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createLinkPreviews } from '../dist/main/link-preview.js';
import { linkPreviewBoundary } from '../dist/main/link-preview-boundary.js';
import { messageLinks } from '../dist/main/links.js';
import { linksBoundary } from '../dist/main/links-boundary.js';
import { createMessages } from '../dist/main/messages.js';
import { messagesBoundary } from '../dist/main/messages-boundary.js';
import { createMailbox, draftsRecordId, mailboxNamespace } from '../dist/main/outbox.js';
import { messageRef } from '../dist/main/search.js';
import { within } from './fixtures/unlink/harness.mjs';
import { T } from './fixtures/search/state.mjs';
import { loadMultiTranscriptUi, loadTranscriptUi, multiTranscriptFixture, transcriptFixture } from './fixtures/transcript/transcript-ui.mjs';

const MARA = 'Mara Okafor', PRIYA = 'Priya Lal', URL1 = 'https://news.example/a';
const CARD = { url: URL1, title: 'Shown title', description: 'Shown description' };

async function previewUi({ empty = false, enabled = true, quotes = false, draftPut = null, more = [] } = {}) {
  const f = await transcriptFixture({ long: 0 });
  const setting = { enabled }, clock = { now: 0 };
  const pages = [], pageWaiters = new Map();
  const page = (index, name = `page fetch ${index + 1} entered`) => within(new Promise((resolve) => {
    if (pages[index]) resolve(pages[index]); else pageWaiters.set(index, resolve);
  }), name, 20000);
  const previews = createLinkPreviews({ enabled: () => setting.enabled,
    direct: (ref) => { const m = f.chats.members().find((x) => x.row.ref === ref); return m ? m.row.kind === 'direct' : null; },
    fetchPage: (url, signal) => new Promise((resolve, reject) => {
      const p = { url, resolve, reject, signal }, index = pages.length; pages.push(p);
      pageWaiters.get(index)?.(p); pageWaiters.delete(index);
      signal.addEventListener('abort', () => reject(new Error('preview cancelled')));
    }),
    parse: async () => ({ title: 'Made title', description: 'Made description' }) });
  // Real draft saving and reading through messages.ts / messages-boundary.ts over the encrypted mailbox. The message's
  // peers are unavailable in this composer harness: sends are retained, never networked, and still consume staged cards.
  // A draft-write seam holds or rejects the actual store put, after Messages.saveDraft's unchanged check.
  const store = f.h.store(), draftStore = { ids: (ns) => store.ids(ns), get: (ns, id) => store.get(ns, id), put: (ns, id, value) => draftPut(store, ns, id, value) };
  const mailbox = draftPut ? createMailbox(() => draftStore) : f.h.mailbox;
  const messages = createMessages({ context: () => f.h.context(), store: () => f.h.store(), peers: () => null,
    fetchBundle: async () => null, enqueue: async () => {}, sendNow: async () => null, received: () => [], now: () => f.clock.now,
    history: () => f.search, chats: () => f.chats, mailbox: () => mailbox, emit: async () => 'refused', exclusive: (work) => work(),
    previews: () => previews, typing: () => {}, timer: () => () => {} });
  const opened = [];
  f.handlers = { ...f.handlers, ...messagesBoundary(() => messages), ...linkPreviewBoundary(() => previews, () => f.search, () => f.chats, (ref) => messages.draft(ref), () => clock.now),
    ...linksBoundary(() => f.search, () => f.chats, async (url) => { opened.push(url); }, () => 10_000 + opened.length * 2000) };
  // Stored before the view loads: one message with a card (as messages.ts records a sent or received one), one without.
  const at = T - 1000;
  await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'card-1', at, outgoing: false, text: `look ${URL1} here`, expiresAt: null, preview: { url: CARD.url, title: CARD.title, description: CARD.description } },
    { conversationId: 'conv-mara', id: 'plain-1', at: at + 1, outgoing: true, text: 'https://no-card.example/ and nothing stored', expiresAt: null },
    { conversationId: 'conv-mara', id: 'text-1', at: at + 2, outgoing: false, text: 'no link at all', expiresAt: null },
    // A peer card that names nothing (url only): kept by the codec, never shown.
    ...(empty ? [{ conversationId: 'conv-mara', id: 'empty-1', at: at + 3, outgoing: false, text: 'bare https://bare.example/x', expiresAt: null, preview: { url: 'https://bare.example/x', title: null, description: null } }] : []),
    // MSGR-11.103: extra stored rows a test names (e.g. more https rows, another chat's card), at + 10 onwards.
    ...more.map((m, i) => ({ conversationId: 'conv-mara', at: at + 10 + i, outgoing: false, expiresAt: null, ...m }))]);
  const view = await loadTranscriptUi(f, { composer: true, preview: true, quotes });
  const chip = view.by('composer-preview'), field = view.by('composer-field');
  const type = (text) => { field.value = text; field.dispatch('input'); };
  const asks = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  const refOf = (title) => view.rows.children.find((r) => r.dataset.title === title).dataset.ref;
  const shows = () => ({ state: chip.dataset.state, hidden: chip.hidden, title: view.by('composer-preview-title').textContent, text: view.by('composer-preview-text').textContent,
    generate: !view.by('composer-preview-generate').hidden, remove: !view.by('composer-preview-remove').hidden });
  return { f, view, chip, field, type, asks, refOf, shows, pages, page, opened, setting, clock, messages,
    cleanup: async () => { previews.stop(); messages.stop(); await view.idle(); await messages.settled(); await f.cleanup(); } };
}

test('the offer follows the draft: Generate preview only while it holds an https link; a script click asks nothing', async () => {
  const u = await previewUi();
  try {
    assert.equal(u.view.previewLoaded, true);
    await u.view.open(MARA);
    u.type('no link'); assert.equal(u.shows().hidden, true);
    u.type('http://plain.example/ only'); assert.equal(u.shows().hidden, true, 'an http link gets no offer');
    u.type(`see ${URL1}`); assert.deepEqual([u.shows().state, u.shows().generate, u.shows().remove], ['offer', true, false]);
    u.view.by('composer-preview-generate').dispatch('click'); u.view.by('composer-preview-generate').dispatch('click', { isTrusted: false });
    assert.deepEqual(u.asks('preview.generate'), [], 'untrusted clicks ask nothing');
  } finally { await u.cleanup(); }
});

test('a trusted Generate asks once by the open chat\'s ref with the draft, shows Generating, then the made card with Remove (text only)', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.page(0, 'the main process fetches the page');
    assert.deepEqual(u.asks('preview.generate'), [{ ref: u.refOf(MARA), text: `see ${URL1}` }]);
    assert.deepEqual([u.shows().state, u.shows().title], ['loading', 'Generating preview…']);
    assert.equal(u.pages[0].url, URL1);
    u.pages[0].resolve(Buffer.from('<title>x</title>'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'the card is shown');
    assert.deepEqual(u.shows(), { state: 'ready', hidden: false, title: 'Made title', text: 'Made description', generate: false, remove: true });
    u.view.by('composer-preview-remove').dispatch('click', { isTrusted: true });
    assert.deepEqual(u.asks('preview.cancel'), [{ ref: u.refOf(MARA) }]);
    assert.deepEqual([u.shows().state, u.shows().remove], ['offer', false], 'Remove drops the card; the offer stays for the link');
  } finally { await u.cleanup(); }
});

test('a failed preview is SAID in #composer-note (role=status) and the offer returns; the message is not blocked', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.page(0, 'fetch started');
    u.pages[0].reject(new Error('preview refused'));
    await u.view.until(() => Number(u.chip.dataset.answers ?? 0) === 1, 'the generate was answered');
    const note = u.view.by('composer-note');
    assert.deepEqual([note.hidden, note.textContent, note.getAttribute('role')], [false, 'Couldn\'t make a link preview. Your message will send without one.', 'status']);
    assert.equal(u.shows().state, 'offer');
    assert.equal(u.view.by('composer-send').disabled, false, 'Send stays usable');
    u.clock.now = 1000;
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.page(1, 'ordinary failure permits another explicit attempt after the throttle interval');
    u.pages[1].resolve(Buffer.from('page'));
    await u.view.until(() => u.shows().state === 'ready', 'ordinary failure retry completed');
    assert.equal(u.asks('preview.generate').length, 2);
  } finally { await u.cleanup(); }
});

test('a chat switch drops the made card (preview.cancel for the chat it was made in) and says nothing', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.page(0, 'fetch started');
    u.pages[0].resolve(Buffer.from('x'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'card shown');
    await u.view.open(PRIYA);
    assert.deepEqual(u.asks('preview.cancel'), [{ ref: u.refOf(MARA) }]);
    assert.equal(u.shows().hidden, true);
    assert.equal(u.view.by('composer-note').textContent, '');
  } finally { await u.cleanup(); }
});

test('an answered send clears the chip (the main process consumed or dropped the staged card); Send never waits for a fetch', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.page(0, 'fetch started');
    // Send while the fetch is still running: the send is asked at once, not after the preview.
    u.view.by('composer-send').click();
    assert.equal(u.asks('messages.send').length, 1, 'the send went out with the fetch in flight');
    await u.view.until(() => Number(u.view.by('composer').dataset.sends ?? 0) === 1, 'the send was answered');
    await u.view.until(() => u.chip.dataset.state !== 'loading', 'the chip follows the answered send');
    assert.notEqual(u.shows().state, 'ready');
  } finally { await u.cleanup(); }
});

test('a STORED card renders from data only (text nodes) and opens only on a trusted activation, through messages.openUrl by refs + index', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    const t = u.view.by('transcript'), chatRef = u.refOf(MARA), cardRef = messageRef('conv-mara', 'card-1');
    await u.view.until(() => Number(t.dataset.cards ?? 0) >= 2, 'the https rows were asked for their card');
    const asked = u.asks('preview.card').map((a) => a.messageRef);
    assert.deepEqual(asked.sort(), [cardRef, messageRef('conv-mara', 'plain-1')].sort(), 'only rows with an https link are asked; plain text never');
    const row = t.children.find((n) => n.dataset.messageRef === cardRef), box = row.children[0];
    const card = box.children.find((c) => c.className === 'msg-preview');
    assert.ok(card, 'the card is in the bubble');
    assert.deepEqual(card.children.map((c) => [c.className, c.textContent]), [['msg-preview-title', CARD.title], ['msg-preview-text', CARD.description]]);
    assert.deepEqual([card.tabIndex, card.getAttribute('role'), 'href' in card], [0, 'link', false]);
    // MSGR-11.103: the card is the bubble's FIRST child, the message text right after it.
    assert.ok(box.children[0] === card, 'the card leads the bubble');
    assert.equal(box.children[1].textContent, `look ${URL1} here`, 'the message text is unchanged');
    const plain = t.children.find((n) => n.dataset.messageRef === messageRef('conv-mara', 'plain-1'));
    assert.equal(plain.children.some((c) => c.className === 'msg-preview'), false, 'a message without a stored card shows none');
    card.dispatch('click'); card.dispatch('keydown', { key: 'Enter' });
    assert.deepEqual(u.asks('messages.openUrl'), [], 'script events open nothing');
    card.dispatch('click', { isTrusted: true });
    assert.deepEqual(u.asks('messages.openUrl'), [{ chatRef, messageRef: cardRef, index: 0 }]);
    await u.view.idle();
    assert.deepEqual(u.opened, [URL1], 'the main process re-derived and opened exactly the card\'s link');
  } finally { await u.cleanup(); }
});

/** Generates the card for `text` in the open chat and waits for it to be shown. */
async function made(u, text) {
  u.type(text);
  u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
  await u.page(0, 'fetch started');
  u.pages[0].resolve(Buffer.from('<title>x</title>'));
  await u.view.until(() => u.chip.dataset.state === 'ready', 'card shown');
}

test('a staged card follows the draft: it stays while the first https link is unchanged, and goes (preview.cancel) once that link is edited or deleted', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    await made(u, `see ${URL1}`);
    u.type(`see ${URL1}, and more text`);
    assert.equal(u.shows().state, 'ready', 'text around the link keeps the card (its url is still the first https link)');
    assert.deepEqual(u.asks('preview.cancel'), []);
    u.type('see https://other.example/b');
    assert.deepEqual(u.asks('preview.cancel'), [{ ref: u.refOf(MARA) }], 'a changed link drops the staged card in the main process');
    assert.deepEqual([u.shows().state, u.shows().title], ['offer', ''], 'the chip no longer shows a card that would not be sent');
  } finally { await u.cleanup(); }
  const v = await previewUi();
  try {
    await v.view.open(MARA);
    await made(v, `see ${URL1}`);
    v.type('see');
    assert.deepEqual(v.asks('preview.cancel'), [{ ref: v.refOf(MARA) }]);
    assert.equal(v.shows().hidden, true, 'a deleted link leaves no chip');
  } finally { await v.cleanup(); }
});

test('Generate preview is offered only in a direct chat: a non-direct chat (Note to Self) never shows it, so no false "No web link" note', async () => {
  const u = await previewUi();
  try {
    await u.view.open('Note to Self');
    u.type(`see ${URL1}`);
    assert.equal(u.shows().hidden, true, 'no offer outside a direct chat');
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    assert.equal(u.shows().state, 'offer');
  } finally { await u.cleanup(); }
});

test('keyboard focus moves to Remove while the preview is made (the Generate button it was on hides), and the made card is announced in #composer-note', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    const generate = u.view.by('composer-preview-generate'), remove = u.view.by('composer-preview-remove'), note = u.view.by('composer-note');
    generate.focus();
    generate.dispatch('click', { isTrusted: true });
    assert.equal(u.view.focused(), remove, 'focus is not dropped to the body when Generate is disabled');
    assert.equal(note.textContent, 'Generating link preview…');
    await u.page(0, 'fetch started');
    u.pages[0].resolve(Buffer.from('<title>x</title>'));
    await u.view.until(() => u.chip.dataset.state === 'ready', 'card shown');
    assert.equal(u.view.focused(), remove, 'focus stays on Remove once the card shows');
    assert.deepEqual([note.hidden, note.getAttribute('role'), note.textContent], [false, 'status', 'Link preview added: Made title. It will be sent with your message.']);
  } finally { await u.cleanup(); }
});

test('a received card that names nothing (no title, no description) is not shown: no empty focusable link in the bubble', async () => {
  const u = await previewUi({ empty: true });
  try {
    await u.view.open(MARA);
    const t = u.view.by('transcript'), emptyRef = messageRef('conv-mara', 'empty-1');
    await u.view.until(() => Number(t.dataset.cards ?? 0) >= 3, 'every https row was asked for its card');
    assert.deepEqual(await u.f.call('preview.card', { chatRef: u.refOf(MARA), messageRef: emptyRef }), { schemaVersion: 1, state: 'none', title: '', description: '', index: -1 });
    const row = t.children.find((n) => n.dataset.messageRef === emptyRef);
    assert.equal(row.children[0].children.some((c) => c.className === 'msg-preview'), false);
  } finally { await u.cleanup(); }
});

test('a STORED card moved into a multi-chat preview column is inert (out of the Tab order, aria-disabled), and live again once handed back', async () => {
  const f = await multiTranscriptFixture({ long: 0 });
  try {
    const previews = createLinkPreviews({ enabled: () => true, direct: () => true, fetchPage: async () => Buffer.from(''), parse: async () => ({ title: null, description: null }) });
    f.handlers = { ...f.handlers, ...linkPreviewBoundary(() => previews, () => f.search, () => f.chats, () => null, () => 0),
      ...linksBoundary(() => f.search, () => f.chats, async () => {}, () => 10_000) };
    await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'card-1', at: T - 1000, outgoing: false, text: `look ${URL1} here`, expiresAt: null, preview: { ...CARD } }]);
    const cardRef = messageRef('conv-mara', 'card-1');
    const view = await loadMultiTranscriptUi(f, { preview: true });
    await view.open(MARA);
    const cardIn = (log) => log.children.find((r) => r.dataset.messageRef === cardRef)?.children[0]?.children.find((c) => c.className === 'msg-preview') ?? null;
    await view.until(() => cardIn(view.t) !== null, 'the stored card rendered in the active transcript');
    const card = cardIn(view.t);
    assert.deepEqual([card.tabIndex, card.getAttribute('aria-disabled')], [0, null], 'live in the active transcript');
    view.toggle();
    const n = view.signals.transcript.length;
    view.add(PRIYA);
    await view.until(() => view.signals.transcript.length > n, 'Priya loaded'); await view.settled('Priya load');
    assert.equal(cardIn(view.column(MARA).children[1]), card, 'the Mara card now sits in the preview column');
    assert.deepEqual([card.tabIndex, card.getAttribute('aria-disabled')], [-1, 'true'], 'out of the Tab order and announced as unavailable while in a preview');
    assert.deepEqual(card.children.map((c) => [c.tabIndex ?? null, c.getAttribute('aria-disabled')]), card.children.map((c) => [c.tabIndex ?? null, null]), 'the card\'s text spans are left alone');
    const m = view.signals.transcript.length;
    view.column(MARA).click();
    await view.until(() => view.signals.transcript.length > m, 'Mara handed back'); await view.settled('kept hand-back');
    assert.equal(cardIn(view.t), card);
    assert.deepEqual([card.tabIndex, card.getAttribute('aria-disabled')], [0, null], 'live again in the active transcript');
  } finally { await f.cleanup(); }
});

test('preview.card reads one stored message without re-framing the open transcript (the once-a-second messages.open keeps its frame)', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    const chatRef = u.refOf(MARA), framed = u.f.search.transcript(chatRef, null);
    assert.equal(u.f.search.transcript(chatRef, null), framed, 'the frame is reused while nothing changed');
    for (const id of ['card-1', 'plain-1']) await u.f.call('preview.card', { chatRef, messageRef: messageRef('conv-mara', id) });
    assert.equal(u.f.search.transcript(chatRef, null), framed, 'card asks never evict the transcript frame');
  } finally { await u.cleanup(); }
});

test('MSGR-11.131 immediate Generate saves the draft before the 400 ms debounce and stays disabled through save and fetch', async () => {
  const u = await previewUi();
  let release;
  try {
    await u.view.open(MARA);
    const save = u.f.handlers['drafts.set'], gate = new Promise((resolve) => { release = resolve; });
    u.f.handlers['drafts.set'] = async (p) => { await gate; return save(p); };
    u.type(`see ${URL1}`);
    const generate = u.view.by('composer-preview-generate'), remove = u.view.by('composer-preview-remove');
    generate.dispatch('click', { isTrusted: true });
    generate.dispatch('click', { isTrusted: true });
    assert.deepEqual([generate.disabled, remove.hidden, u.view.by('composer-send').disabled], [true, false, false]);
    assert.equal(u.view.focused(), remove);
    await u.view.until(() => u.asks('drafts.set').length === 1, 'explicit action saving, debounce not fired');
    assert.deepEqual(u.asks('preview.generate'), [], 'no fetch before a successful save');
    release();
    await u.page(0, 'generation started after draft save');
    assert.equal(u.messages.draft(u.refOf(MARA)), `see ${URL1}`);
    assert.equal(generate.disabled, true);
    assert.equal(u.asks('preview.generate').length, 1, 'duplicate activation was ignored');
    u.pages[0].resolve(Buffer.from('page'));
    await u.view.until(() => u.shows().state === 'ready', 'generation completed');
    assert.equal(u.view.focused(), remove);
  } finally { release?.(); await u.cleanup(); }
});

test('MSGR-11.131 Generate waits on an earlier composer save before saving its snapshot, even when reverting to the persisted text', async () => {
  const u = await previewUi();
  let release;
  try {
    await u.view.open(MARA);
    await u.f.call('drafts.set', { ref: u.refOf(MARA), text: `see ${URL1}` });
    const save = u.f.handlers['drafts.set'], gate = new Promise((resolve) => { release = resolve; });
    let first = true;
    u.f.handlers['drafts.set'] = async (p) => { if (first) { first = false; await gate; } return save(p); };
    u.type('earlier pending text');
    const debounce = u.view.timers.find((t) => t.ms === 400);
    assert.ok(debounce, 'the production composer debounce is armed');
    u.view.timers.splice(u.view.timers.indexOf(debounce), 1); debounce.fn();
    await u.view.until(() => u.view.by('composer').dataset.saving === '1', 'earlier save entered');
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    assert.equal(u.view.by('composer-preview-generate').disabled, true);
    release();
    await u.page(0, 'the current persisted snapshot was generated');
    assert.deepEqual(u.asks('drafts.set').map((p) => p.text), ['earlier pending text', `see ${URL1}`]);
    assert.equal(u.messages.draft(u.refOf(MARA)), `see ${URL1}`);
    u.pages[0].resolve(Buffer.from('page'));
    await u.view.until(() => u.shows().state === 'ready', 'reverted text generated successfully');
  } finally { release?.(); await u.cleanup(); }
});

for (const rejected of [false, true]) test(`MSGR-11.131 reverting during Generate's ${rejected ? 'rejected' : 'committed'} draft write restores the latest text on reopen`, async () => {
  const original = `see ${URL1}`, snapshot = `changed ${URL1}`, writes = [];
  let enter, release, answered, reverted, held = false, revertAnswer = null;
  const entered = new Promise((resolve) => { enter = resolve; }), gate = new Promise((resolve) => { release = resolve; });
  const snapshotAnswered = new Promise((resolve) => { answered = resolve; }), revertRequested = new Promise((resolve) => { reverted = resolve; });
  const u = await previewUi({ draftPut: async (store, ns, id, value) => {
    if (ns === mailboxNamespace && id === draftsRecordId) {
      const text = value.drafts.find((d) => d.conversationId === 'conv-mara')?.text ?? '';
      writes.push(text);
      if (text === snapshot && !held) {
        held = true; enter(); await gate;
        if (rejected) throw new Error('injected draft write failure');
      }
    }
    await store.put(ns, id, value);
  } });
  try {
    const ref = u.refOf(MARA), composer = u.view.by('composer');
    await u.f.call('drafts.set', { ref, text: original });
    await u.view.open(MARA);
    await u.view.until(() => composer.dataset.draft === ref, 'the persisted draft was restored before Generate');
    assert.equal(u.field.value, original);
    const save = u.f.handlers['drafts.set'];
    u.f.handlers['drafts.set'] = async (p) => {
      const result = save(p);
      if (p.ref === ref && p.text === original) reverted();
      try {
        const answer = await result;
        if (p.ref === ref && p.text === original) revertAnswer = answer;
        return answer;
      } finally { if (p.ref === ref && p.text === snapshot) answered(); }
    };
    u.type(snapshot);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await within(entered, 'Generate reached the actual draft store write', 20000);
    assert.equal(u.messages.draft(ref), original, 'the held write has not replaced the persisted value');
    u.type(original); // The first HTTPS link stays the same, so preview cancellation cannot hide the race.
    const debounce = u.view.timers.find((t) => t.ms === 400);
    assert.ok(debounce, 'the production composer debounce is armed for the revert');
    u.view.timers.splice(u.view.timers.indexOf(debounce), 1); debounce.fn();
    await within(revertRequested, 'the debounce submitted the revert while Generate was writing', 20000);
    release();
    await within(snapshotAnswered, 'the held Generate save was answered', 20000);
    await u.view.until(() => composer.dataset.saves === '1' && composer.dataset.saving === '0', 'the reverted draft save was answered');
    assert.equal(revertAnswer?.saved, true, 'a rejected earlier write does not poison the save queue');
    assert.equal(u.messages.draft(ref), original, 'the later revert wins after the Generate write settles');
    assert.deepEqual(writes, rejected ? [original, snapshot] : [original, snapshot, original], 'the unchanged check runs after the earlier write, including failure');
    await u.view.open(PRIYA);
    await u.view.open(MARA);
    await u.view.until(() => composer.dataset.draft === ref, 'the latest draft was restored on reopening the chat');
    assert.equal(u.field.value, original, 'reopening preserves the user\'s revert');
    assert.equal(createMailbox(() => u.f.h.store()).drafts().find((d) => d.conversationId === 'conv-mara')?.text, original,
      'a fresh mailbox also reads the latest text from encrypted storage');
  } finally { release(); await u.cleanup(); }
});

for (const failure of ['unsaved', 'rejected']) test(`MSGR-11.131 ${failure} draft save fetches nothing and allows retry`, async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    const save = u.f.handlers['drafts.set'];
    u.f.handlers['drafts.set'] = async () => { if (failure === 'rejected') throw new Error('draft refused'); return { schemaVersion: 1, saved: false }; };
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.view.until(() => u.chip.dataset.answers === '1', 'unsuccessful save handled');
    assert.deepEqual(u.asks('preview.generate'), []);
    assert.equal(u.pages.length, 0);
    assert.equal(u.shows().state, 'offer');
    assert.match(u.view.by('composer-note').textContent, /Couldn't make a link preview/);
    u.f.handlers['drafts.set'] = save;
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.page(0, 'retry after a successful save');
  } finally { await u.cleanup(); }
});

for (const action of ['remove', 'edit link', 'chat switch', 'send']) test(`MSGR-11.131 ${action} during saving prevents a late generation`, async () => {
  const u = await previewUi();
  let release;
  try {
    await u.view.open(MARA);
    const save = u.f.handlers['drafts.set'], gate = new Promise((resolve) => { release = resolve; });
    u.f.handlers['drafts.set'] = async (p) => { await gate; return save(p); };
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.view.until(() => u.asks('drafts.set').length === 1, 'explicit save in flight');
    if (action === 'remove') u.view.by('composer-preview-remove').click();
    else if (action === 'edit link') u.type('changed https://other.example/b');
    else if (action === 'chat switch') await u.view.open(PRIYA);
    else {
      u.view.by('composer-send').click();
      await u.view.until(() => u.view.by('composer').dataset.sends === '1', 'send answered while preview save is held');
    }
    release(); await u.view.idle();
    assert.deepEqual(u.asks('preview.generate'), [], 'cancelled snapshot never starts generation');
    assert.equal(u.pages.length, 0);
    assert.notEqual(u.shows().state, 'ready');
  } finally { release?.(); await u.cleanup(); }
});

test('MSGR-11.131 off is remembered across input, answered-send reevaluation and chat switches, with no page fetch', async () => {
  const u = await previewUi({ enabled: false });
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.view.until(() => u.chip.dataset.answers === '1', 'off answer handled');
    assert.equal(u.shows().state, 'none');
    assert.match(u.view.by('composer-note').textContent, /Link previews are off/);
    u.type(`different words ${URL1}`); assert.equal(u.shows().state, 'none');
    u.view.by('composer-send').click();
    await u.view.until(() => u.view.by('composer').dataset.sends === '1', 'plain send answered');
    u.type(`again ${URL1}`); assert.equal(u.shows().state, 'none');
    await u.view.open(PRIYA);
    u.type(`another chat ${URL1}`); assert.equal(u.shows().state, 'none');
    assert.equal(u.asks('preview.generate').length, 1);
    assert.equal(u.pages.length, 0);
  } finally { await u.cleanup(); }
});

test('MSGR-11.131 a stale off answer cannot disable offers in a newer chat context', async () => {
  const u = await previewUi();
  let release;
  try {
    await u.view.open(MARA);
    u.f.handlers['preview.generate'] = () => new Promise((resolve) => { release = () => resolve({ schemaVersion: 1, state: 'off', title: '', description: '' }); });
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.view.until(() => u.asks('preview.generate').length === 1, 'generate awaiting its answer');
    await u.view.open(PRIYA); u.type(`new context ${URL1}`);
    release(); await u.view.idle();
    assert.equal(u.shows().state, 'offer');
    u.type(`still eligible ${URL1}`); assert.equal(u.shows().state, 'offer');
  } finally { release?.(); await u.cleanup(); }
});

test('MSGR-11.131 composer eligibility agrees with links.ts, including loose-check false positives and mixed links', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    const cases = ['https://127.1/a', 'https://0x7f000001/a', 'https://user:pass@news.example/a', 'https://bad-.example/a', 'https://bad..example/a',
      'https://news.example:65536/a', 'https://news.example:123456/a', 'https://news.example:port/a', 'https://news.example:65535/a', `https://news.example/${'x'.repeat(2048)}`, 'prefix(https://news.example/a',
      '(https://news.example/a).', 'HTTPS://NEWS.EXAMPLE/a', 'https://bad-.example/a https://news.example/a',
      'https://127.1/a http://news.example/a', '<https://news.example/a>', 'http://news.example/a', 'no link'];
    for (const text of cases) {
      u.type(text);
      const eligible = messageLinks(text).some((l) => /^https:/i.test(l.url));
      assert.equal(u.shows().state, eligible ? 'offer' : 'none', `grammar agreement, case ${cases.indexOf(text)}`);
    }
    assert.equal(u.asks('preview.generate').length, 0, 'evaluation alone never generates');
    assert.equal(u.pages.length, 0);
  } finally { await u.cleanup(); }
});

for (const state of ['loading', 'ready']) test(`MSGR-11.131 quote and ${state} preview: first Escape removes only the quote, second cancels the preview`, async () => {
  const u = await previewUi({ quotes: true });
  try {
    await u.view.open(MARA);
    const row = u.view.by('transcript').children.find((r) => r.dataset.messageRef === messageRef('conv-mara', 'card-1'));
    row.children.find((n) => n.className === 'msg-reply').click();
    await u.view.until(() => u.view.by('composer-quote').dataset.quotes === '1', 'quote selected by the production action');
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.page(0, 'preview fetch running');
    if (state === 'ready') { u.pages[0].resolve(Buffer.from('page')); await u.view.until(() => u.shows().state === 'ready', 'preview staged'); }
    const first = u.field.dispatch('keydown', { key: 'Escape' });
    assert.equal(first.defaultPrevented, true);
    assert.equal(u.view.by('composer-quote').hidden, true);
    assert.equal(u.shows().state, state, 'handled Escape leaves preview alone');
    assert.equal(u.pages[0].signal.aborted, false);
    assert.deepEqual(u.asks('preview.cancel'), []);
    u.field.dispatch('keydown', { key: 'Escape' });
    assert.equal(u.shows().state, 'offer');
    await u.view.until(() => u.pages[0].signal.aborted, 'unhandled Escape aborts the preview');
    assert.equal(u.asks('preview.cancel').length, 1);
  } finally { await u.cleanup(); }
});

test('MSGR-11.131 already-handled Escape and edit-mode Escape preserve the preview; ordinary Escape still cancels', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA); await made(u, `see ${URL1}`);
    u.field.dispatch('keydown', { key: 'Escape', defaultPrevented: true });
    assert.equal(u.shows().state, 'ready');
    u.view.by('composer').dataset.mode = 'edit';
    u.field.dispatch('keydown', { key: 'Escape' });
    assert.equal(u.shows().state, 'ready');
    assert.deepEqual(u.asks('preview.cancel'), []);
    u.view.by('composer').dataset.mode = 'compose';
    u.field.dispatch('keydown', { key: 'Escape' });
    assert.equal(u.shows().state, 'offer');
    assert.equal(u.asks('preview.cancel').length, 1);
  } finally { await u.cleanup(); }
});

test('MSGR-11.131 the explicit save never persists edit-mode text as the chat draft', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.view.by('composer').dataset.mode = 'edit';
    u.type(`editing a message with ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.view.idle();
    assert.deepEqual(u.asks('drafts.set'), []);
    assert.deepEqual(u.asks('preview.generate'), []);
    assert.equal(u.messages.draft(u.refOf(MARA)), '');
  } finally { await u.cleanup(); }
});

// MSGR-11.103-DESKTOP: the production transcript scan across a chat switch, and the stored card's place in its bubble.
const URL2 = 'https://news.example/b', URL3 = 'https://other.example/c';
const CARD2 = { url: URL2, title: 'Second title', description: 'Second description' };
const PRIYA_CARD = { url: URL3, title: 'Priya title', description: 'Priya description' };
const cardOfRow = (row) => (row?.className === 'msg-own' ? row : row?.children[0])?.children.find((c) => c.className === 'msg-preview') ?? null;
const rowIn = (log, conversationId, id) => log.children.find((r) => r.dataset.messageRef === messageRef(conversationId, id));
/** Holds the FIRST preview.card ask (the production handler answers it only once released); every later ask is answered at once. */
function holdFirstCard(f) {
  const real = f.handlers['preview.card'];
  let entered, release = null;
  const first = new Promise((resolve) => { entered = resolve; });
  f.handlers['preview.card'] = (p) => {
    if (release !== null) return real(p);
    const gate = new Promise((resolve) => { release = resolve; });
    entered(p);
    return gate.then(() => real(p));
  };
  return { first: within(first, 'the first preview.card ask is held', 20000), release: () => release?.() };
}
const twoChats = [{ id: 'card-2', text: `second ${URL2}`, preview: { ...CARD2 } },
  { conversationId: 'conv-priya', id: 'priya-card', text: `from priya ${URL3}`, preview: { ...PRIYA_CARD } }];

test('MSGR-11.103 a chat switch while preview.card is awaited stops asking for the previous chat and applies no stale answer', async () => {
  const u = await previewUi({ more: twoChats });
  const hold = holdFirstCard(u.f);
  try {
    const t = u.view.by('transcript'), mara = u.refOf(MARA);
    await u.view.open(MARA);
    const first = await hold.first;
    assert.equal(first.chatRef, mara, 'the held ask is the previous chat\'s');
    const heldRow = t.children.find((r) => r.dataset.messageRef === first.messageRef);
    await u.view.open(PRIYA);
    hold.release();
    await u.view.idle(); assert.ok(cardOfRow(rowIn(t, 'conv-priya', 'priya-card')) !== null, 'the open chat\'s card rendered');
    await u.view.idle();
    assert.deepEqual(u.asks('preview.card').filter((a) => a.chatRef === mara).map((a) => a.messageRef), [first.messageRef],
      'once another chat is selected the old scan asks nothing more for the previous chat');
    assert.ok(cardOfRow(heldRow) === null, 'the stale answer was not applied to the row it was asked for');
    assert.deepEqual(t.children.filter((r) => cardOfRow(r) !== null).map((r) => r.dataset.messageRef), [messageRef('conv-priya', 'priya-card')],
      'the current transcript shows only its own chat\'s card');
    await u.view.open(MARA);
    await u.view.idle(); assert.ok(['card-1', 'card-2'].every((id) => cardOfRow(rowIn(t, 'conv-mara', id)) !== null), 'the previous chat\'s cards once it is open again');
  } finally { hold.release(); await u.cleanup(); }
});

test('MSGR-11.103 while the next chat still loads, the old chat\'s rows (still shown) are never asked under the new chat\'s ref', async () => {
  const u = await previewUi({ more: twoChats });
  const hold = holdFirstCard(u.f);
  let releaseOpen = () => {};
  try {
    const t = u.view.by('transcript'), priya = u.refOf(PRIYA);
    await u.view.open(MARA);
    await hold.first;
    // The next chat's load is held at messages.open, so #transcript keeps showing the previous chat's rows meanwhile.
    const realOpen = u.f.handlers['messages.open'];
    let entered;
    const openEntered = within(new Promise((resolve) => { entered = resolve; }), 'the next chat\'s messages.open is held', 20000);
    const gate = new Promise((resolve) => { releaseOpen = resolve; });
    u.f.handlers['messages.open'] = (p) => (p.chatRef === priya ? (entered(), gate.then(() => realOpen(p))) : realOpen(p));
    const n = u.view.signals.transcript.length;
    u.view.row(PRIYA).click();
    await openEntered;
    hold.release();
    await u.view.until(() => t.dataset.cards === '1', 'the held answer arrived (and was dropped)');
    releaseOpen();
    await u.view.until(() => u.view.signals.transcript.length > n, 'the next chat loaded'); await u.view.settled('Priya load');
    await u.view.idle(); assert.ok(cardOfRow(rowIn(t, 'conv-priya', 'priya-card')) !== null, 'the open chat\'s card rendered');
    await u.view.idle();
    const mara = new Set(['card-1', 'plain-1', 'card-2'].map((id) => messageRef('conv-mara', id)));
    assert.deepEqual(u.asks('preview.card').filter((a) => a.chatRef === priya && mara.has(a.messageRef)), [],
      'no previous-chat row is asked under the new chat\'s ref during its load');
    assert.deepEqual(u.asks('preview.card').filter((a) => a.chatRef === priya).map((a) => a.messageRef), [messageRef('conv-priya', 'priya-card')],
      'the new chat asks only its own row once it shows');
  } finally { releaseOpen(); hold.release(); await u.cleanup(); }
});

test('MSGR-11.103 a row whose card ask was abandoned by a column switch is asked again when its column is handed back (multi-chat)', async () => {
  const f = await multiTranscriptFixture({ long: 0 });
  let hold = null;
  try {
    const previews = createLinkPreviews({ enabled: () => true, direct: () => true, fetchPage: async () => Buffer.from(''), parse: async () => ({ title: null, description: null }) });
    f.handlers = { ...f.handlers, ...linkPreviewBoundary(() => previews, () => f.search, () => f.chats, () => null, () => 0) };
    await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'card-1', at: T - 1000, outgoing: false, text: `look ${URL1} here`, expiresAt: null, preview: { ...CARD } },
      ...twoChats.map((m, i) => ({ conversationId: 'conv-mara', at: T - 999 + i, outgoing: false, expiresAt: null, ...m }))]);
    hold = holdFirstCard(f);
    const view = await loadMultiTranscriptUi(f, { preview: true });
    const asks = () => view.calls.filter((c) => c.channel === 'preview.card').map((c) => JSON.parse(c.payload));
    await view.open(MARA);
    const first = await hold.first;
    view.toggle();
    const n = view.signals.transcript.length;
    view.add(PRIYA);
    await view.until(() => view.signals.transcript.length > n, 'Priya loaded'); await view.settled('Priya load');
    hold.release();
    await view.idle(); assert.ok(cardOfRow(rowIn(view.t, 'conv-priya', 'priya-card')) !== null, 'the active column\'s card rendered');
    await view.idle();
    assert.deepEqual(asks().filter((a) => a.chatRef === first.chatRef).map((a) => a.messageRef), [first.messageRef], 'nothing more is asked for the column that left');
    const m = view.signals.transcript.length;
    view.column(MARA).click();
    await view.until(() => view.signals.transcript.length > m, 'Mara handed back'); await view.settled('kept hand-back');
    await view.idle();
    for (const id of ['card-1', 'card-2']) assert.ok(cardOfRow(rowIn(view.t, 'conv-mara', id)) !== null, `${id}: its card shows once its column is active again`);
  } finally { hold?.release(); await f.cleanup(); }
});

test('MSGR-11.103 a stored card comes BEFORE its message text in DOM, focus and reading order, and no CSS order rule reverses that', async () => {
  const u = await previewUi({ quotes: true, more: [{ id: 'own-card', outgoing: true, text: `mine ${URL2} too`, preview: { ...CARD2 } }] });
  try {
    await u.view.open(MARA);
    const t = u.view.by('transcript'), row = (id) => rowIn(t, 'conv-mara', id);
    const cases = [['card-1', `look ${URL1} here`, CARD], ['own-card', `mine ${URL2} too`, CARD2]];
    await u.view.idle(); assert.ok(cases.every(([id]) => cardOfRow(row(id)) !== null), 'both stored cards rendered');
    const order = () => {
      for (const [id, text, card] of cases) {
        const r = row(id), box = r.className === 'msg-own' ? r : r.children[0], c = cardOfRow(r);
        assert.deepEqual([box.children.indexOf(c), box.children.findIndex((k) => k.className === '' && k.textContent === text)], [0, 1], `${id}: DOM order is the card, then its text`);
        // Focus follows DOM order (no positive tabindex promotes anything): the card is the bubble's first stop, before the text's links.
        const stops = [], walk = (n) => { for (const k of n.children ?? []) { if (typeof k.tabIndex === 'number' && k.tabIndex >= 0) stops.push(k); walk(k); } };
        walk(box);
        assert.ok(stops[0] === c, `${id}: the card is the first focus stop`);
        assert.ok(stops.some((s) => s.className === 'msg-link'), `${id}: the text's link is a later stop`);
        assert.ok(stops.every((s) => s.tabIndex === 0), `${id}: no positive tabindex reorders focus`);
        // Assistive reading order follows DOM order: nothing re-points it.
        for (const k of [box, ...box.children]) for (const a of ['aria-flowto', 'aria-owns']) assert.equal(k.getAttribute?.(a) ?? null, null, `${id}: no ${a}`);
        assert.equal(c.getAttribute('aria-label'), `Link preview: ${card.title}. ${card.description}. Open link`);
      }
    };
    order();
    // search.js keeps the text / meta in place behind a leading card: a re-derive that changed the window rewrites neither bubble.
    await u.f.receive('a later line');
    await u.view.poll();
    order();
    // The text readers skip the card: Reply quotes the message text, Up edits the own message's text.
    row('card-1').children.find((n) => n.className === 'msg-reply').click();
    await u.view.until(() => u.view.by('composer-quote').dataset.quotes === '1', 'the quote was picked by the row action');
    assert.equal(u.view.by('composer-quote-text').textContent, `look ${URL1} here`, 'the quote chip quotes the text, never the card');
    assert.equal(row('own-card').dataset.editable, 'true');
    u.field.value = ''; u.field.dispatch('keydown', { key: 'ArrowUp' });
    assert.equal(u.field.value, `mine ${URL2} too`, 'Up edits the own message\'s text, never the card\'s');
    // The shipped stylesheet: no rule on .msg-preview carries an `order` (flex order would make the visual sequence differ from DOM).
    const css = (await readFile(new URL('../dist/renderer/workspace.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, sel]) => sel.split(',').some((s) => /\.msg-preview(?![\w-])/.test(s)));
    assert.ok(rules.length > 0, 'the card has its rules');
    for (const [, sel, body] of rules) assert.doesNotMatch(body, /(^|;)\s*order\s*:/, `${sel.trim()}: no CSS order reverses the card's DOM position`);
  } finally { await u.cleanup(); }
});
