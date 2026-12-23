// MSGR-14.4-DESKTOP AC1 through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js +
// quote.js in one vm context (fixtures/chats/chats-ui.mjs `composer: true, quotes: true` via fixtures/search/search-ui.mjs),
// answered through the production dispatcher by the REAL message path (fixtures/messages/harness.mjs). Each of the four
// interactions (right-click menu, hover Reply action, trackpad swipe, Cmd/Ctrl+R) quotes the intended row into the composer's
// chip; Cancel (and a chat switch, and a taken send) drops it; the send carries its opaque ref and the main process re-derives
// the quote; a click on an AVAILABLE received quote navigates to the original (measured: scrolled into view + highlighted),
// an unavailable one invokes nothing. Waits are on each effect's own signal (#composer-quote data-quotes / data-state,
// #composer data-sends, #transcript data-state). The trackpad swipe is modelled as the WheelEvents a two-finger horizontal
// swipe delivers (deltaX dominating deltaY); real macOS gesture recognition is not exercised here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { aliceConversation } from './fixtures/account-sync/phone.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { alice, bob, extraMemberAcis, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { messageFrame, textDoc } from './fixtures/messages/peers.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { ids, loadMultiTranscriptUi, multiTranscriptFixture } from './fixtures/transcript/transcript-ui.mjs';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';

const ALICE = 'Alice Liddell', SELF = 'Note to Self', GROUP = 'Book club';
// Stall bound for waits behind a real main-process round trip (messages.open / messages.send: real libsignal + sealed store),
// the same headroom as the harness's settled() (fixtures/sync/harness.mjs settleMs) for the loaded `npm test` run, where a
// send outran the 5 s default. A stall detector on the effect's own signal, never a sleep: a healthy run returns at once.
const STALL_MS = 20_000;
/** Drains in-flight service work before the store directory is removed, so a failed wait reports its own cause, never ENOTEMPTY. */
const finish = async (f) => { await f.settled('drained before cleanup').catch(() => {}); await f.cleanup(); };
async function quoting(f, bridge = f) {
  const view = await loadSearchUi(bridge, { composer: true, quotes: true });
  assert.ok(view.quoteLoaded, 'quote.js ran');
  await view.rendered(1);
  const chip = view.by('composer-quote'), transcript = view.by('transcript'), field = view.by('composer-field'), node = view.by('composer');
  const open = async (title) => { const loads = view.signals.transcript.length; view.row(title).click(); await view.until(() => view.signals.transcript.length > loads, `${title} opened`, STALL_MS); };
  // The bubble's text: its first part after a leading author line (MSGR-6.11-DESKTOP), quote block (MSGR-11.89-DESKTOP) or link-preview card.
  const row = (text) => transcript.children.find((n) => (n.className === 'msg-own' ? n : n.children[0]).children
    .find((p) => p.className !== 'msg-author' && p.className !== 'msg-quote' && p.className !== 'msg-preview')?.textContent === text);
  const picked = (n) => view.until(() => chip.dataset.quotes === String(n), `quote ${n} picked`, STALL_MS);
  const shown = () => ({ hidden: chip.hidden, author: view.by('composer-quote-author').textContent, text: view.by('composer-quote-text').textContent,
    ref: chip.dataset.quoteRef ?? '', via: chip.dataset.via ?? '' });
  const sendNow = (text) => { field.value = text; field.dispatch('input'); field.dispatch('keydown', { key: 'Enter', keyCode: 13 }); };
  const answered = (n) => view.until(() => node.dataset.sends === String(n), `send ${n} answered`, STALL_MS);
  const sends = () => view.calls.filter((c) => c.channel === 'messages.send').map((c) => JSON.parse(c.payload));
  return { view, chip, transcript, field, open, row, picked, shown, sendNow, answered, sends };
}
/** Alice's two texts, received before the UI loads. */
async function seeded() {
  const f = await messagesFixture(), a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
  await f.pairWith(a1);
  for (const [i, text] of ['first from Alice', 'second from Alice'].entries()) await f.deliver([await f.frame(a1, textDoc(T + i, text))]);
  return f;
}

test('AC1 right-click: the menu\'s Reply quotes exactly that row into the composer; the send carries its ref and the main process quotes it', async () => {
  const f = await seeded();
  try {
    const c = await quoting(f);
    await c.open(ALICE);
    // A right-click outside a message row (the transcript itself) offers nothing.
    const outside = c.transcript.dispatch('contextmenu', { clientX: 1, clientY: 1 });
    assert.deepEqual([outside.defaultPrevented, c.view.by('quote-menu').hidden], [false, true]);
    const target = c.row('first from Alice'), menu = c.view.by('quote-menu');
    const targetReply = target.children.find((n) => n.className === 'msg-reply');
    // Escape closes the menu without quoting and hands focus back to the row's Reply action (never to <body>).
    target.children[0].children[0].dispatch('contextmenu', { clientX: 40, clientY: 80 });
    assert.equal(c.view.focused(), c.view.by('quote-menu-reply'));
    c.view.press('Escape');
    assert.deepEqual([menu.hidden, c.view.focused() === targetReply, c.chip.dataset.quotes], [true, true, undefined]);
    // Near the window's edges (the modeled 1280 x 800 viewport) the menu is kept inside it (its measured size subtracted).
    menu.offsetWidth = 160; menu.offsetHeight = 52;
    target.children[0].children[0].dispatch('contextmenu', { clientX: 5000, clientY: 5000 });
    assert.deepEqual([menu.style.left, menu.style.top], ['1120px', '748px']);
    c.view.press('Escape');
    const opened = target.children[0].children[0].dispatch('contextmenu', { clientX: 40, clientY: 80 });
    assert.deepEqual([opened.defaultPrevented, menu.hidden, menu.style.left, menu.style.top], [true, false, '40px', '80px'], 'the menu opens at the pointer instead of the platform menu');
    c.view.by('quote-menu-reply').click();
    await c.picked(1);
    assert.deepEqual(c.shown(), { hidden: false, author: ALICE, text: 'first from Alice', ref: target.dataset.messageRef, via: 'menu' });
    assert.equal(menu.hidden, true);
    c.sendNow('replying to the first');
    // The user moves on while the send is in flight: clearing the used quote never pulls focus back to the composer.
    targetReply.focus();
    await c.answered(1);
    assert.deepEqual(c.sends().map((s) => s.quoteRef), [target.dataset.messageRef], 'the opaque ref of the quoted row went with the send');
    assert.deepEqual([c.chip.hidden, c.chip.dataset.state, c.shown().text, c.shown().ref], [true, 'cleared', '', ''], 'a taken send clears the quote (not a user Cancel)');
    assert.equal(c.view.focused(), targetReply, 'focus stayed where the user moved it');
    await f.settled('sent');
    const reply = (await f.transcript(ALICE)).find((r) => r.text === 'replying to the first');
    assert.deepEqual([reply.quoteState, reply.quoteSender, reply.quoteText], ['available', ALICE, 'first from Alice']);
  } finally { await finish(f); }
});

test('AC1 right-click on an editable own bubble opens ONLY the MSGR-14.6 Edit menu (never a second Reply menu); other rows still get Reply', async () => {
  const f = await seeded();
  try {
    const c = await quoting(f);
    await c.open(ALICE);
    c.sendNow('my own words'); await c.answered(1); await f.settled('sent');
    const t = c.transcript, own = () => t.children.find((n) => n.className === 'msg-own' && n.dataset.editable === 'true');
    // The transcript's re-derive (the fixture's controlled timers) marks the sent bubble editable: bounded, named.
    for (let i = 0; i < 10 && !own(); i++) { await c.view.until(() => c.view.timers.length > 0, 'a re-derive timer armed', STALL_MS); c.view.tick(); await c.view.idle(); }
    const bubble = own(), editMenu = c.view.by('message-menu'), quoteMenu = c.view.by('quote-menu');
    assert.ok(bubble, 'the sent message shows as editable');
    const opened = bubble.children[0].dispatch('contextmenu', { isTrusted: true, clientX: 40, clientY: 80 });
    assert.deepEqual([opened.defaultPrevented, editMenu.hidden, quoteMenu.hidden], [true, false, true], 'the Edit menu alone');
    assert.equal(c.view.focused(), c.view.by('message-menu-edit'), 'focus stays on Edit');
    c.view.press('Escape');
    const theirs = c.row('first from Alice').children[0].children[0].dispatch('contextmenu', { isTrusted: true, clientX: 40, clientY: 80 });
    assert.deepEqual([theirs.defaultPrevented, quoteMenu.hidden], [true, false], 'a peer\'s row still offers Reply');
  } finally { await finish(f); }
});

test('AC1 hover action: the row\'s Reply button (outside the text, keyboard-reachable) quotes that row', async () => {
  const f = await seeded();
  try {
    const c = await quoting(f);
    await c.open(ALICE);
    const target = c.row('second from Alice'), reply = target.children.find((n) => n.className === 'msg-reply');
    assert.ok(reply, 'every row carries the Reply action');
    assert.deepEqual([reply.dataset.action, reply.getAttribute('aria-label'), reply.tabIndex, reply.textContent], ['reply', 'Reply', 0, ''], 'labelled, in the Tab order, no text added to the row');
    assert.notEqual(reply.parentNode, target.children[0], 'outside the bubble text');
    reply.click();
    await c.picked(1);
    assert.deepEqual([c.shown().text, c.shown().ref, c.shown().via], ['second from Alice', target.dataset.messageRef, 'action']);
  } finally { await finish(f); }
});

test('AC1 trackpad swipe: a horizontal two-finger swipe over a row quotes it; a vertical scroll never does', async () => {
  const f = await seeded();
  try {
    const c = await quoting(f);
    await c.open(ALICE);
    const target = c.row('first from Alice'), text = target.children[0].children[0];
    for (let i = 0; i < 10; i++) text.dispatch('wheel', { deltaX: 2, deltaY: 30, timeStamp: i * 16 });
    assert.equal(c.chip.dataset.quotes, undefined, 'scrolling (deltaY dominant) quotes nothing');
    for (let i = 0; i < 3; i++) text.dispatch('wheel', { deltaX: 20, deltaY: 1, timeStamp: 1000 + i * 16 });
    assert.equal(c.chip.dataset.quotes, undefined, 'a short horizontal nudge (below the swipe distance) quotes nothing');
    text.dispatch('wheel', { deltaX: 30, deltaY: 2, timeStamp: 1048 });
    await c.picked(1);
    assert.deepEqual([c.shown().text, c.shown().ref, c.shown().via], ['first from Alice', target.dataset.messageRef, 'swipe']);
  } finally { await finish(f); }
});

test('AC1 keyboard: Cmd+R / Ctrl+R quotes the newest message; ignored in another text field; nothing with an empty chat', async () => {
  const f = await seeded();
  try {
    const c = await quoting(f);
    // Linked: the Conversations region shows, so ui.js switches the page to the workspace view the shortcut lives in.
    c.view.by('sync').hidden = false;
    assert.equal(c.view.body.dataset.view, 'workspace');
    await c.open(SELF);
    // MSGR-13.9-DESKTOP: R is a row of shortcuts.js's table, strict per platform (this harness is Linux: Ctrl) and a trusted key.
    c.view.press('r', { ctrlKey: true, target: c.field, isTrusted: true });
    assert.equal(c.chip.dataset.quotes, undefined, 'an empty transcript quotes nothing');
    await c.open(ALICE);
    const search = c.view.by('search-field');
    search.dispatch('keydown', { key: 'r', ctrlKey: true, isTrusted: true });
    assert.equal(c.chip.dataset.quotes, undefined, 'never taken over while typing in the search field');
    c.field.dispatch('keydown', { key: 'R', metaKey: true, isTrusted: true });
    c.field.dispatch('keydown', { key: 'R', ctrlKey: true });
    assert.equal(c.chip.dataset.quotes, undefined, 'Cmd+R is not the Windows / Linux chord, and a script-made key does nothing');
    const pressed = c.field.dispatch('keydown', { key: 'R', ctrlKey: true, isTrusted: true });
    await c.picked(1);
    assert.equal(pressed.defaultPrevented, true);
    assert.deepEqual([c.shown().text, c.shown().via], ['second from Alice', 'keyboard']);
  } finally { await finish(f); }
});

test('AC1 Cancel drops the quote (button and Escape); a chat switch drops it; the next send carries none', async () => {
  const f = await seeded();
  try {
    const c = await quoting(f);
    await c.open(ALICE);
    const reply = (text) => c.row(text).children.find((n) => n.className === 'msg-reply').click();
    reply('first from Alice'); await c.picked(1);
    c.view.by('composer-quote-cancel').click();
    assert.deepEqual([c.chip.hidden, c.chip.dataset.state, c.shown().text, c.shown().ref], [true, 'cancelled', '', '']);
    reply('first from Alice'); await c.picked(2);
    const esc = c.field.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([esc.defaultPrevented, c.chip.hidden], [true, true], 'Escape in the composer cancels');
    reply('second from Alice'); await c.picked(3);
    await c.open(SELF);
    assert.deepEqual([c.chip.hidden, c.chip.dataset.state], [true, 'cleared'], 'another chat drops it');
    await c.open(ALICE);
    c.sendNow('no quote now'); await c.answered(1);
    assert.deepEqual(c.sends().map((s) => s.quoteRef), ['']);
  } finally { await finish(f); }
});

test('MSGR-11.89 N3a an Escape that ends an IME composition keeps the quote; the next plain Escape drops it', async () => {
  const f = await seeded();
  try {
    const c = await quoting(f);
    await c.open(ALICE);
    const target = c.row('first from Alice');
    target.children.find((n) => n.className === 'msg-reply').click(); await c.picked(1);
    for (const init of [{ key: 'Escape', isComposing: true }, { key: 'Escape', keyCode: 229 }]) {
      const esc = c.field.dispatch('keydown', init);
      assert.deepEqual([esc.defaultPrevented, c.chip.hidden, c.chip.dataset.state, c.shown().ref], [false, false, 'quoting', target.dataset.messageRef], `kept: ${JSON.stringify(init)}`);
    }
    const plain = c.field.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([plain.defaultPrevented, c.chip.hidden, c.chip.dataset.state], [true, true, 'cancelled'], 'a plain Escape still cancels');
  } finally { await finish(f); }
});

test('MSGR-11.89 N3b in edit mode one Escape cancels the edit only (production compose.js used it); the quote stays until the next Escape', async () => {
  const f = await seeded();
  try {
    const c = await quoting(f);
    await c.open(ALICE);
    c.sendNow('my own words'); await c.answered(1); await f.settled('sent');
    const own = () => c.transcript.children.find((n) => n.className === 'msg-own' && n.dataset.editable === 'true');
    // The transcript's re-derive (the fixture's controlled timers) marks the sent bubble editable: bounded, named.
    for (let i = 0; i < 10 && !own(); i++) { await c.view.until(() => c.view.timers.length > 0, 'a re-derive timer armed', STALL_MS); c.view.tick(); await c.view.idle(); }
    assert.ok(own(), 'the sent message shows as editable');
    const target = c.row('first from Alice'), composer = c.view.by('composer');
    target.children.find((n) => n.className === 'msg-reply').click(); await c.picked(1);
    c.field.value = '';
    c.field.dispatch('keydown', { key: 'ArrowUp' });
    assert.deepEqual([composer.dataset.mode, c.field.value], ['edit', 'my own words'], 'Up in the empty field began the edit');
    const first = c.field.dispatch('keydown', { key: 'Escape' });
    assert.equal(first.defaultPrevented, true);
    assert.notEqual(composer.dataset.mode, 'edit', 'the Escape cancelled the edit');
    assert.deepEqual([c.chip.hidden, c.chip.dataset.state, c.shown().ref], [false, 'quoting', target.dataset.messageRef], 'the quote survived that Escape');
    c.field.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([c.chip.hidden, c.chip.dataset.state], [true, 'cancelled'], 'the next Escape drops it');
  } finally { await finish(f); }
});

test('MSGR-11.89 N5 a reply attaching is said ONCE in the always-present polite #quote-live; an unchanged pick says nothing new; Cancel is said', async () => {
  const f = await seeded();
  try {
    const c = await quoting(f);
    await c.open(ALICE);
    const live = c.view.by('quote-live'), said = () => c.view.announced.filter((a) => a.region === 'quote-live').map((a) => a.text);
    assert.deepEqual([live.getAttribute('role'), live.getAttribute('aria-live'), live.getAttribute('aria-atomic'), live.hidden, live.textContent], ['status', 'polite', 'true', false, '']);
    const reply = (text) => c.row(text).children.find((n) => n.className === 'msg-reply').click();
    reply('first from Alice'); await c.picked(1);
    assert.deepEqual(said(), [`Replying to ${ALICE}: first from Alice`], 'the production pick is announced once');
    reply('first from Alice'); await c.picked(2);
    assert.deepEqual([said().length, live.dataset.says], [1, '1'], 'the same quote picked again writes nothing');
    c.view.by('composer-quote-cancel').click();
    assert.deepEqual(said().at(-1), 'Reply cancelled');
    reply('second from Alice'); await c.picked(3);
    assert.deepEqual(said().at(-1), `Replying to ${ALICE}: second from Alice`);
    // A chat switch drops the chip silently (nothing said), so the next reply is said again.
    await c.open(SELF);
    assert.deepEqual([c.chip.dataset.state, live.textContent, said().length], ['cleared', '', 3]);
    await c.open(ALICE); reply('second from Alice'); await c.picked(4);
    assert.deepEqual([said().length, said().at(-1)], [4, `Replying to ${ALICE}: second from Alice`]);
    // A taken send clears the chip (compose.js) and empties the region silently, so the same reply again is said again.
    c.sendNow('answering the second'); await c.answered(1);
    assert.deepEqual([c.chip.dataset.state, live.textContent, said().length], ['cleared', '', 4], 'a taken send empties #quote-live, saying nothing');
    reply('second from Alice'); await c.picked(5);
    assert.deepEqual([said().length, said().at(-1)], [5, `Replying to ${ALICE}: second from Alice`], 'the same reply after a taken send is said again');
  } finally { await finish(f); }
});

test('MSGR-11.89 N5b a long multi-line original is said as its one-line preview (whitespace collapsed, capped with an ellipsis); the chip keeps the full text', async () => {
  const f = await seeded();
  try {
    const long = `${'word '.repeat(40)}\n\nsecond paragraph`;
    await f.deliver([await f.frame(f.device(alice, 1), textDoc(f.h.clock.now - 30_000, long))]);
    const c = await quoting(f);
    await c.open(ALICE);
    const said = () => c.view.announced.filter((a) => a.region === 'quote-live').map((a) => a.text);
    c.row(long).children.find((n) => n.className === 'msg-reply').click(); await c.picked(1);
    assert.equal(c.shown().text, long, 'the chip holds the whole quoted text (CSS clips it to one line)');
    assert.deepEqual(said(), [`Replying to ${ALICE}: ${'word '.repeat(20).trimEnd()}…`], 'the polite region says a capped one-line preview, never the whole message');
  } finally { await finish(f); }
});

test('AC1 Cancel while the send is in flight never strips the quote from the send already taken', async () => {
  const f = await seeded();
  try {
    let release = null;
    const c = await quoting(f, { call: (channel, payload) => (channel === 'messages.send' && release === null
      ? new Promise((resolve) => { release = () => resolve(f.call(channel, payload)); }) : f.call(channel, payload)) });
    await c.open(ALICE);
    const target = c.row('first from Alice');
    target.children.find((n) => n.className === 'msg-reply').click(); await c.picked(1);
    c.sendNow('quoted and cancelled late');
    await c.view.until(() => release !== null, 'the send is in flight', STALL_MS);
    c.view.by('composer-quote-cancel').click();
    release(); await c.answered(1);
    assert.deepEqual(c.sends().map((s) => s.quoteRef), [target.dataset.messageRef]);
    await f.settled('sent');
    assert.equal((await f.transcript(ALICE)).find((r) => r.text === 'quoted and cancelled late').quoteState, 'available');
  } finally { await finish(f); }
});

test('AC1 clicking an available received quote locates the original (scrolled into view, highlighted); an unavailable one invokes nothing', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'the original question'))]);
    await f.deliver([await f.frame(a1, textDoc(T + 1, 'my own answer', { quote: { timestamp: T, authorAci: alice, text: 'ignored copy' } }))]);
    const c = await quoting(f);
    await c.open(ALICE);
    const original = c.row('the original question'), quote = () => c.row('my own answer').children[0].children.find((n) => n.className === 'msg-quote');
    assert.deepEqual([quote().dataset.state, quote().children[0].textContent, quote().children[1].textContent, quote().tabIndex], ['available', ALICE, 'the original question', 0]);
    const loads = c.view.signals.transcript.length;
    quote().dispatch('click', { isTrusted: false });
    assert.equal(c.view.signals.transcript.length, loads, 'an untrusted (scripted) click navigates nothing');
    quote().dispatch('click', { isTrusted: true });
    const step = await c.view.loaded(loads + 1);
    assert.deepEqual([step.state, step.target], ['navigated', original.dataset.messageRef]);
    const target = c.transcript.children.find((n) => n.dataset.messageRef === original.dataset.messageRef);
    assert.equal(target.dataset.highlighted, 'true');
    assert.ok(c.view.scrolls.some((s) => s.node === target && s.options.block === 'center'), 'the original was scrolled into view');
    // The original is deleted in the main process: the quote turns unavailable, and a click asks nothing.
    await f.h.search.deleteMessage(aliceConversation, `${alice}:${T}`);
    await c.open(SELF); await c.open(ALICE);
    assert.deepEqual([quote().dataset.state, quote().children[1].textContent, quote().getAttribute('aria-disabled'), quote().tabIndex], ['unavailable', 'Original message not available', 'true', -1]);
    const calls = c.view.calls.length;
    quote().dispatch('click', { isTrusted: true }); quote().dispatch('keydown', { key: 'Enter', isTrusted: true });
    assert.equal(c.view.calls.length, calls, 'no bridge call at all for an unavailable quote');
  } finally { await finish(f); }
});

test('MSGR-11.89 N4 the quote block is the bubble\'s FIRST child (DOM / Tab / reading order = shown order) on a received reply and on an own reply once taken', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.pairWith(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'the original question'))]);
    await f.deliver([await f.frame(a1, textDoc(T + 1, 'my own answer', { quote: { timestamp: T, authorAci: alice, text: 'ignored copy' } }))]);
    const c = await quoting(f);
    await c.open(ALICE);
    const parts = (n) => (n.className === 'msg-own' ? n : n.children[0]).children.map((p) => p.className || 'text');
    assert.deepEqual(parts(c.row('my own answer')), ['msg-quote', 'text', 'msg-meta'], 'a received reply: quote, then its text and meta');
    assert.deepEqual(parts(c.row('the original question')), ['text', 'msg-meta'], 'a plain row is unchanged');
    // An own reply: the composer's optimistic bubble, settled IN PLACE once taken, then re-derived (search.js settle / reconcile).
    c.row('the original question').children.find((n) => n.className === 'msg-reply').click(); await c.picked(1);
    c.sendNow('answering that'); await c.answered(1); await f.settled('sent');
    const mine = () => c.row('answering that');
    await c.view.until(() => mine()?.dataset.quote === 'available', 'the own reply shows its quote', STALL_MS);
    for (let i = 0; i < 3; i++) { c.view.tick(); await c.view.idle(); }
    assert.equal(mine().children[0].className, 'msg-quote', 'the own reply\'s quote block leads it');
    assert.deepEqual(mine().children.slice(0, 3).map((p) => p.className || 'text'), ['msg-quote', 'text', 'msg-meta']);
    // Shipped CSS (the node:test DOM does no layout): the quote's own `order` is the lowest of every bubble part's, so the
    // order it SHOWS in is its DOM order, first (the file block / thumbnail are -1, reactions 1, text and meta 0).
    const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
    const orderOf = (selector) => Number(new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')} \\{[^}]*?\\border: (-?\\d+)`).exec(css)?.[1] ?? 0);
    const quoteOrder = orderOf('.msg-quote');
    for (const other of ['.msg-file', '.msg-thumb', '.msg-reactions', '.msg-preview', '.msg-meta']) assert.ok(quoteOrder < orderOf(other), `${other} never shows above the quote`);
  } finally { await finish(f); }
});

test('AC1 in a multi-chat preview column the Reply action and the quote block are inert (no quoting there), live again once handed back', async () => {
  const f = await multiTranscriptFixture({ long: 0 });
  try {
    await f.write(ids.mara, 'mara original');
    await f.write(ids.mara, 'mara reply', false, 'x1');
    const view = await loadMultiTranscriptUi(f, { quotes: true });
    await view.open('Mara Okafor');
    const all = (node) => [node, ...node.children.flatMap(all)];
    const of = (cls) => all(view.t).filter((n) => n.className === cls);
    const [reply] = of('msg-reply'), [quote] = of('msg-quote');
    assert.deepEqual([reply.tabIndex, reply.getAttribute('aria-disabled')], [0, null], 'live in the active transcript');
    // This fixture composes search-boundary.ts without the quote attribution port: the quote shows unavailable (never named).
    assert.equal(quote.dataset.state, 'unavailable');
    view.toggle();
    const n = view.signals.transcript.length;
    view.add('Priya Lal');
    await view.until(() => view.signals.transcript.length > n, 'Priya loaded'); await view.settled('Priya load');
    assert.ok(all(view.column('Mara Okafor')).includes(reply), 'the row now sits in the preview column');
    assert.deepEqual([reply.tabIndex, reply.getAttribute('aria-disabled'), quote.tabIndex, quote.getAttribute('aria-disabled')], [-1, 'true', -1, 'true']);
    // (A click in a preview only activates its column, multichat.js; quote.js listens on #transcript only.)
    assert.equal(view.by('composer-quote').dataset.quotes, undefined, 'nothing quoted from a preview');
    const m = view.signals.transcript.length;
    view.column('Mara Okafor').click();
    await view.until(() => view.signals.transcript.length > m, 'Mara handed back'); await view.settled('kept hand-back');
    assert.deepEqual([reply.tabIndex, reply.getAttribute('aria-disabled')], [0, null], 'live again');
    assert.equal(quote.tabIndex, -1, 'an unavailable quote stays out of the Tab order');
    reply.click();
    await view.until(() => view.by('composer-quote').dataset.quotes === '1', 'quoted after the hand-back');
  } finally { await f.cleanup(); }
});

test('AC2 group attribution in the composer: the chip names the quoted MEMBER exactly as the sent quote does (never "Someone" for a named member)', async () => {
  const f = await messagesFixture({ extraMembers: 1 });
  try {
    const [x] = extraMemberAcis(1), b = f.device(bob), xd = f.device(x), T0 = f.h.clock.now - 60_000;
    // As test/quotes.test.mjs: this computer's sender key reaches Bob and X first, then each member hands off its own.
    await f.call('messages.send', { ref: await f.ref(GROUP), text: 'hello group', quoteRef: '' }); await f.settled('group hello');
    for (const d of [b, xd]) { await f.groupReads(d); await f.deliver([await f.frame(d, await d.distribution(groupId))]); }
    const group = async (d, doc) => f.deliver([messageFrame({ type: 'ciphertext', sourceAci: d.aci, sourceDeviceId: 1, timestamp: doc.timestamp, groupId, content: await d.groupSeal(groupId, doc) })]);
    await group(b, textDoc(T0, 'bob asks'));
    await group(xd, textDoc(T0 + 1, 'x answers'));
    // Bob has a synced username (the snapshot's name source for a member without a listed direct chat); X has none.
    const synced = readApplied(f.h.store()), bobName = 'bob.42';
    await f.h.store().put(syncNamespace, linkedStateRecordId, { ...synced, contacts: synced.contacts.some((c) => c.aci === bob)
      ? synced.contacts.map((c) => (c.aci === bob ? { ...c, username: bobName } : c)) : [...synced.contacts, { ...synced.contacts[0], aci: bob, username: bobName }] });
    const c = await quoting(f);
    await c.open(GROUP);
    const reply = (text) => c.row(text).children.find((n) => n.className === 'msg-reply').click();
    reply('bob asks'); await c.picked(1);
    assert.deepEqual([c.shown().author, c.shown().text], [bobName, 'bob asks'], 'the chip names Bob, not "Someone"');
    c.sendNow('answering bob'); await c.answered(1); await f.settled('group reply');
    const sent = (await f.transcript(GROUP)).find((r) => r.text === 'answering bob');
    assert.deepEqual([sent.quoteState, sent.quoteSender], ['available', bobName], 'the chip named exactly who the sent quote names');
    reply('x answers'); await c.picked(2);
    assert.equal(c.shown().author, 'Someone', 'a member with no synced name: the same named gap the quote itself shows');
    reply('hello group'); await c.picked(3);
    assert.equal(c.shown().author, 'You');
  } finally { await finish(f); }
});

test('AC2 a view-once row offers no Reply: no hover action, no menu, and Cmd/Ctrl+R skips it to the newest quotable row', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1), T = a.h.clock.now - 60_000;
    await a.f.pairWith(a1);
    await a.f.deliver([await a.f.frame(a1, textDoc(T, 'before the photo'))]);
    const once = a.peerUpload(Buffer.from('view once photo bytes'), { timestamp: T + 1, fileName: 'photo.jpg', contentType: 'image/jpeg' });
    once.attachments[0].viewOnce = true; once.body = 'a view-once caption';
    await a.f.deliver([await a.f.frame(a1, once)]); await a.settled('view-once received');
    const c = await quoting(a);
    c.view.by('sync').hidden = false;
    await c.open(ALICE);
    const photo = c.row('a view-once caption'), before = c.row('before the photo');
    assert.deepEqual([photo.dataset.quotable, before.dataset.quotable], ['false', undefined]);
    assert.equal(photo.children.find((n) => n.className === 'msg-reply'), undefined, 'no Reply action on the view-once row');
    assert.ok(before.children.find((n) => n.className === 'msg-reply'), 'control: the ordinary row keeps it');
    const menu = photo.children[0].children[0].dispatch('contextmenu', { clientX: 1, clientY: 1 });
    assert.deepEqual([menu.defaultPrevented, c.view.by('quote-menu').hidden], [false, true], 'no Reply menu over it');
    c.field.dispatch('keydown', { key: 'r', ctrlKey: true, isTrusted: true });
    await c.picked(1);
    assert.deepEqual([c.shown().text, c.shown().ref], ['before the photo', before.dataset.messageRef], 'Ctrl+R skipped the newer view-once row');
  } finally { await finish(a); }
});

test('AC1 an attachment without a caption offers no Reply (nothing to quote); a captioned one keeps it', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1), T = a.h.clock.now - 60_000;
    await a.f.pairWith(a1);
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(Buffer.from('bare file bytes'), { timestamp: T }))]);
    const captioned = a.peerUpload(Buffer.from('captioned file bytes'), { timestamp: T + 1 }); captioned.body = 'the notes, captioned';
    await a.f.deliver([await a.f.frame(a1, captioned)]); await a.settled('attachments received');
    const c = await quoting(a);
    await c.open(ALICE);
    const files = c.transcript.children.filter((n) => n.dataset.kind === 'attachment');
    const bare = files.find((n) => n.children[0].children[0].textContent === ''), withText = c.row('the notes, captioned');
    assert.ok(bare && withText, 'both attachment rows rendered');
    assert.deepEqual([bare.dataset.quotable, bare.children.find((n) => n.className === 'msg-reply')], ['false', undefined], 'no Reply button that would do nothing');
    assert.deepEqual([withText.dataset.quotable, Boolean(withText.children.find((n) => n.className === 'msg-reply'))], [undefined, true]);
    // MSGR-13.9-DESKTOP: the right-click now opens the menu for it (nothing to quote, but the file can be saved or deleted): Reply is
    // hidden, Save is the first item. (The Save forwarding and the keyboard openers: test/context-menus-ui.test.mjs.)
    const menu = bare.children[0].children[0].dispatch('contextmenu', { clientX: 1, clientY: 1 });
    assert.deepEqual([menu.defaultPrevented, c.view.by('quote-menu').hidden, c.view.by('quote-menu-reply').hidden, c.view.by('quote-menu-save').hidden], [true, false, true, false], 'a menu without Reply');
    assert.equal(c.view.focused(), c.view.by('quote-menu-save'), 'focus lands on the first item that shows');
  } finally { await finish(a); }
});

test('index.html: the quote chip, its Cancel and the menu are in the markup, quote.js loads after typing.js (before the MSGR-14.11-DESKTOP viewer) and reaches no channel', async () => {
  const read = (p) => readFile(new URL(`../src/renderer/${p}`, import.meta.url), 'utf8');
  const [html, quote, css] = await Promise.all([read('index.html'), read('quote.js'), read('workspace.css')]);
  assert.match(html, /<div id="composer-quote" class="composer-quote" role="group" aria-label="Reply" hidden>/);
  assert.match(html, /<button id="composer-quote-cancel" class="button-icon composer-quote-cancel" type="button" aria-label="Cancel reply">/);
  // MSGR-11.89-DESKTOP: right after the chip, its always-present polite live region (never hidden), clipped like #timer-live.
  assert.match(html, /<\/button><\/div>\n<!-- MSGR-11\.89-DESKTOP:[^\n]*-->\n<p id="quote-live" class="quote-live" role="status" aria-live="polite" aria-atomic="true"><\/p>\n/);
  assert.match(css, /\.quote-live, \.pin-live \{ position: absolute; width: var\(--ws-clip\); height: var\(--ws-clip\);/);
  assert.match(html, /<div id="quote-menu" class="folder-menu quote-menu" role="menu" aria-label="Message" hidden><button id="quote-menu-reply" class="folder-menu-item" type="button" role="menuitem" tabindex="-1">Reply<\/button><button id="quote-menu-pin" class="folder-menu-item" type="button" role="menuitem" tabindex="-1" hidden>Pin<\/button><button id="quote-menu-save" class="folder-menu-item" type="button" role="menuitem" tabindex="-1" hidden>Save<\/button><button id="quote-menu-delete" class="folder-menu-item" type="button" role="menuitem" tabindex="-1">Delete for me<\/button><\/div>/);
  // MSGR-14.12-DESKTOP's gif.js loads after the viewer.
  assert.match(html, /<script src="\.\/typing\.js" defer><\/script><script src="\.\/quote\.js" defer><\/script><script src="\.\/viewer\.js" defer><\/script><script src="\.\/gif\.js" defer><\/script><script src="\.\/preview\.js" defer><\/script><script src="\.\/reactions\.js" defer><\/script><script src="\.\/pins\.js" defer><\/script><script src="\.\/delete\.js" defer><\/script><script src="\.\/toasts\.js" defer><\/script><\/head>/);
  assert.match(html, /Named gap: the design of record has no reply artboard/);
  assert.doesNotMatch(quote, /invoke\(|console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML/);
  assert.match(css, /\.msg-quote \{[^}]*order: -2;/); assert.match(css, /\.msg-reply \{[^}]*width: var\(--size-control\);[^}]*height: var\(--size-control\);/);
  // The incoming row hugs its bubble (the absolutely placed Reply action sits beside it, not at the far edge of a stretched
  // row) and is capped to leave room for that action plus its gap, so the transcript never scrolls sideways.
  const reserve = 'calc\\(100% - var\\(--size-control\\) - var\\(--ws-gap\\)\\)';
  assert.match(css, new RegExp(`\\.msg \\{[^}]*align-self: flex-start;[^}]*max-width: min\\(var\\(--ws-bubble-max\\), ${reserve}\\);`));
  assert.match(css, new RegExp(`\\.msg-own \\{ max-width: min\\(var\\(--ws-own-max\\), ${reserve}\\); \\}`));
  assert.match(css, /\.msg \.msg-reply \{ position: absolute; top: 0; left: 100%; margin-left: var\(--ws-gap\); \}/);
});
