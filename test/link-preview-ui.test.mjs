// MSGR-14.16-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js +
// preview.js (fixtures/transcript/transcript-ui.mjs over fixtures/chats/chats-ui.mjs `composer: true, preview: true`) answered
// by the production dispatcher, link-preview-boundary.ts, link-preview.ts (createLinkPreviews over a controlled page seam: the
// fetch and parse are a promise the test settles), links-boundary.ts and search.ts, every message written by the production
// writer recordMessageHistory(). The Generate preview offer, its trusted-only activation, the card chip, Remove / chat switch,
// failure wording in #composer-note, the chip cleared by an answered send, and a STORED card rendered from data only (text
// nodes) with its trusted-only open through messages.openUrl. Every wait is a named, bounded until().
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLinkPreviews } from '../dist/main/link-preview.js';
import { linkPreviewBoundary } from '../dist/main/link-preview-boundary.js';
import { linksBoundary } from '../dist/main/links-boundary.js';
import { messageRef } from '../dist/main/search.js';
import { T } from './fixtures/search/state.mjs';
import { loadMultiTranscriptUi, loadTranscriptUi, multiTranscriptFixture, transcriptFixture } from './fixtures/transcript/transcript-ui.mjs';

const MARA = 'Mara Okafor', PRIYA = 'Priya Lal', URL1 = 'https://news.example/a';
const CARD = { url: URL1, title: 'Shown title', description: 'Shown description' };

async function previewUi({ fail = false, empty = false } = {}) {
  const f = await transcriptFixture({ long: 0 });
  const pages = [];
  const previews = createLinkPreviews({ enabled: () => true,
    direct: (ref) => { const m = f.chats.members().find((x) => x.row.ref === ref); return m ? m.row.kind === 'direct' : null; },
    fetchPage: (url, signal) => new Promise((resolve, reject) => { pages.push({ url, resolve, reject, signal }); signal.addEventListener('abort', () => reject(new Error('preview cancelled'))); }),
    parse: async () => ({ title: 'Made title', description: 'Made description' }) });
  const opened = [];
  f.handlers = { ...f.handlers, ...linkPreviewBoundary(() => previews, () => f.search, () => f.chats),
    ...linksBoundary(() => f.search, () => f.chats, async (url) => { opened.push(url); }, () => 10_000 + opened.length * 2000) };
  // Stored before the view loads: one message with a card (as messages.ts records a sent or received one), one without.
  const at = T - 1000;
  await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'card-1', at, outgoing: false, text: `look ${URL1} here`, expiresAt: null, preview: { url: CARD.url, title: CARD.title, description: CARD.description } },
    { conversationId: 'conv-mara', id: 'plain-1', at: at + 1, outgoing: true, text: 'https://no-card.example/ and nothing stored', expiresAt: null },
    { conversationId: 'conv-mara', id: 'text-1', at: at + 2, outgoing: false, text: 'no link at all', expiresAt: null },
    // A peer card that names nothing (url only): kept by the codec, never shown.
    ...(empty ? [{ conversationId: 'conv-mara', id: 'empty-1', at: at + 3, outgoing: false, text: 'bare https://bare.example/x', expiresAt: null, preview: { url: 'https://bare.example/x', title: null, description: null } }] : [])]);
  const view = await loadTranscriptUi(f, { composer: true, preview: true });
  const chip = view.by('composer-preview'), field = view.by('composer-field');
  const type = (text) => { field.value = text; field.dispatch('input'); };
  const asks = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  const refOf = (title) => view.rows.children.find((r) => r.dataset.title === title).dataset.ref;
  const shows = () => ({ state: chip.dataset.state, hidden: chip.hidden, title: view.by('composer-preview-title').textContent, text: view.by('composer-preview-text').textContent,
    generate: !view.by('composer-preview-generate').hidden, remove: !view.by('composer-preview-remove').hidden });
  return { f, view, chip, field, type, asks, refOf, shows, pages, opened, fail, cleanup: () => f.cleanup() };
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
    assert.deepEqual(u.asks('preview.generate'), [{ ref: u.refOf(MARA), text: `see ${URL1}` }]);
    await u.view.until(() => u.pages.length === 1, 'the main process fetches the page');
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
    await u.view.until(() => u.pages.length === 1, 'fetch started');
    u.pages[0].reject(new Error('preview refused'));
    await u.view.until(() => Number(u.chip.dataset.answers ?? 0) === 1, 'the generate was answered');
    const note = u.view.by('composer-note');
    assert.deepEqual([note.hidden, note.textContent, note.getAttribute('role')], [false, 'Couldn\'t make a link preview. Your message will send without one.', 'status']);
    assert.equal(u.shows().state, 'offer');
    assert.equal(u.view.by('composer-send').disabled, false, 'Send stays usable');
  } finally { await u.cleanup(); }
});

test('a chat switch drops the made card (preview.cancel for the chat it was made in) and says nothing', async () => {
  const u = await previewUi();
  try {
    await u.view.open(MARA);
    u.type(`see ${URL1}`);
    u.view.by('composer-preview-generate').dispatch('click', { isTrusted: true });
    await u.view.until(() => u.pages.length === 1, 'fetch started');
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
    await u.view.until(() => u.pages.length === 1, 'fetch started');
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
    assert.equal(box.children[0].textContent, `look ${URL1} here`, 'the message text is unchanged');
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
  await u.view.until(() => u.pages.length === 1, 'fetch started');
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
    await u.view.until(() => u.pages.length === 1, 'fetch started');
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
    f.handlers = { ...f.handlers, ...linkPreviewBoundary(() => previews, () => f.search, () => f.chats),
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
