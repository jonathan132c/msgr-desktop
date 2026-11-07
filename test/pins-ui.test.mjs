// MSGR-14.8-DESKTOP AC1 (banner) + AC2 (banner navigation, replace confirm) through the production UI: the verbatim ui.js +
// chats.js + search.js + transcript.js + compose.js + quote.js + pins.js in one vm context (fixtures/chats/chats-ui.mjs `composer,
// quotes, pins`, via fixtures/search/search-ui.mjs), answered through the production dispatcher by the REAL message path
// (fixtures/messages/harness.mjs). Measured, not presence-only: the banner's hidden flag, text and "n of m" before / after each
// change, the exact messages.pin / messages.pins / messages.open calls (none for an untrusted event), the scroll target and
// data-highlighted on the CORRECT message (one outside the newest window), focus on Cancel. Each wait is on the effect's own
// signal: #conversation-pinned data-polls per answered ask (driven by the fixture's controlled timers), #pin-live data-answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const ALICE = 'Alice Liddell', STALL_MS = 20_000;
const finish = async (f) => { await f.settled('drained before cleanup').catch(() => {}); await f.cleanup(); };
const textOf = (n) => (n.className === 'msg-own' ? n : n.children[0]).children[0].textContent;
const phonePin = (destinationAci, timestamp, targetAuthorAci, targetTimestamp, unpin = false) =>
  ({ v: 1, kind: 'sentSync', destinationAci, timestamp, content: { v: 1, kind: 'pin', timestamp, targetTimestamp, targetAuthorAci, unpin } });
/** Alice's text received (and `older` more before it, through the production history writer), one of this account's sent. */
async function seeded(older = 0) {
  const f = await messagesFixture(), a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
  if (older > 0) {
    await f.h.search.recordMessageHistory(Array.from({ length: older }, (_, i) => ({ conversationId: 'conv-alice', id: `${alice}:${T - 1000 - i}`, at: T - 1000 - i,
      outgoing: false, text: i === older - 1 ? 'the oldest one' : `filler ${i}`, expiresAt: null })));
  }
  await f.pairWith(a1);
  await f.deliver([await f.frame(a1, textDoc(T, 'alice asks'))]);
  const ref = await f.ref(ALICE), sent = await f.call('messages.send', { ref, text: 'i answer', quoteRef: '' }); await f.settled('sent');
  return { f, T, ref, mine: sent.messageRef, oldest: T - 1000 - (older - 1) };
}
async function pinning(f) {
  const view = await loadSearchUi(f, { composer: true, quotes: true, pins: true });
  assert.ok(view.pinsLoaded, 'pins.js ran');
  await view.rendered(1);
  const banner = view.by('conversation-pinned'), open = view.by('conversation-pinned-open'), t = view.by('transcript');
  // The banner's text without the design's "Pinned: " lead (asserted once below), so each case names the pinned message.
  const lead = 'Pinned: ', said = () => view.by('conversation-pinned-text').textContent;
  const shown = () => ({ hidden: banner.hidden, text: said().startsWith(lead) ? said().slice(lead.length) : said(), count: view.by('conversation-pinned-count').textContent });
  const polls = () => Number(banner.dataset.polls ?? 0);
  const asked = async (name) => { const before = polls(); await view.idle();
    for (let i = 0; i < 10 && polls() <= before; i++) { await view.until(() => view.timers.length > 0, `${name}: a timer armed`, STALL_MS); view.tick(); await view.idle(); }
    assert.ok(polls() > before, `${name}: the banner was asked again`); };
  const enter = async (title) => { const loads = view.signals.transcript.length; view.row(title).click(); await view.until(() => view.signals.transcript.length > loads, `${title} opened`, STALL_MS); await view.idle(); };
  const calls = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  const row = (text) => t.children.find((n) => textOf(n) === text);
  return { view, banner, open, t, shown, asked, enter, calls, row };
}

test('AC1 the banner shows the chat\'s pins, MEASURED: hidden -> the local pin -> "1 of 2" after the phone\'s sentSync pin -> hidden again after both unpins', async () => {
  const { f, T, ref, mine } = await seeded();
  try {
    const c = await pinning(f);
    await c.enter(ALICE);
    assert.deepEqual(c.shown(), { hidden: true, text: '', count: '' }, 'nothing pinned: hidden');
    f.h.clock.now += 1000;
    await f.call('messages.pin', { ref, messageRef: mine, on: true, replace: false }); await f.settled('pinned here');
    await c.asked('local pin');
    assert.deepEqual(c.shown(), { hidden: false, text: 'i answer', count: '' }, 'one pin: its text, no count');
    assert.equal(c.view.by('conversation-pinned-text').textContent, 'Pinned: i answer', 'the design\'s copy (Desktop.dc.html)');
    await f.h.phoneSends([phonePin(alice, f.h.clock.now + 5, alice, T)]); await f.settled('phone pin');
    await c.asked('phone pin');
    assert.deepEqual(c.shown(), { hidden: false, text: 'alice asks', count: '1 of 2' }, 'the newest pin first, counted');
    await f.h.phoneSends([phonePin(alice, f.h.clock.now + 6, alice, T, true)]);
    f.h.clock.now += 1000;
    await f.call('messages.pin', { ref, messageRef: mine, on: false, replace: false }); await f.settled('unpinned');
    await c.asked('unpins');
    assert.deepEqual(c.shown(), { hidden: true, text: '', count: '' }, 'no pins: hidden again');
  } finally { await finish(f); }
});

test('AC2 a TRUSTED banner activation opens the CORRECT pinned message (outside the newest window: scrolled into view and highlighted, not the newest); repeat cycles; an untrusted one calls nothing', async () => {
  const { f, ref, mine, oldest } = await seeded(205);
  try {
    const c = await pinning(f);
    await c.enter(ALICE);
    assert.equal(c.row('the oldest one'), undefined, 'the oldest message is outside the newest window');
    f.h.clock.now += 1000;
    await f.call('messages.pin', { ref, messageRef: mine, on: true, replace: false }); await f.settled('mine pinned');
    await f.h.phoneSends([phonePin(alice, f.h.clock.now + 5, alice, oldest)]); await f.settled('the oldest pinned');
    await c.asked('two pins');
    assert.deepEqual(c.shown(), { hidden: false, text: 'the oldest one', count: '1 of 2' });
    const opens = c.calls('messages.open').length;
    c.open.click();
    c.open.dispatch('keydown', { key: 'Enter', isTrusted: false });
    await c.view.idle();
    assert.equal(c.calls('messages.open').length, opens, 'an untrusted click or key opens nothing');
    const loads = c.view.signals.transcript.length;
    c.open.dispatch('click', { isTrusted: true });
    await c.view.until(() => c.view.signals.transcript.length > loads, 'navigated', STALL_MS); await c.view.idle();
    const target = c.row('the oldest one');
    assert.ok(target, 'the pinned message is now in the transcript');
    assert.deepEqual([c.t.dataset.state, c.t.dataset.target, target.dataset.highlighted], ['navigated', target.dataset.messageRef, 'true'], 'the CORRECT message is the target');
    assert.equal(c.view.scrolls.at(-1).node, target, 'scrolled into view');
    assert.deepEqual(c.shown(), { hidden: false, text: 'i answer', count: '2 of 2' }, 'the banner moves on to the next pin');
    const again = c.view.signals.transcript.length;
    c.open.dispatch('keydown', { key: 'Enter', isTrusted: true });
    await c.view.until(() => c.view.signals.transcript.length > again, 'navigated by Enter', STALL_MS); await c.view.idle();
    assert.equal(c.t.dataset.target, c.row('i answer').dataset.messageRef, 'Enter opens the shown pin');
    assert.deepEqual(c.shown().count, '1 of 2', 'and wraps around');
    const held = c.calls('messages.open').length;
    c.open.dispatch('keydown', { key: 'Enter', isTrusted: true, repeat: true }); await c.view.idle();
    assert.equal(c.calls('messages.open').length, held, 'a held key\'s repeat opens nothing');
  } finally { await finish(f); }
});

test('AC1 Pin / Unpin from the message menu: only a TRUSTED choice sends ONE messages.pin; the label follows the banner; the answer is said once', async () => {
  const { f } = await seeded();
  try {
    const c = await pinning(f), item = c.view.by('quote-menu-pin'), menu = c.view.by('quote-menu'), live = c.view.by('pin-live');
    await c.enter(ALICE);
    await c.asked('opened');
    const bubble = c.row('alice asks');
    bubble.dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 });
    assert.deepEqual([menu.hidden, item.hidden, item.textContent], [false, false, 'Pin'], 'the menu offers Pin beside Reply');
    item.click();
    assert.deepEqual(c.calls('messages.pin'), [], 'an untrusted click sends nothing');
    item.dispatch('click', { isTrusted: true });
    await c.view.until(() => live.dataset.answers === '1', 'pin answered', STALL_MS); await c.view.idle();
    assert.deepEqual(c.calls('messages.pin').map((p) => [p.messageRef, p.on, p.replace]), [[bubble.dataset.messageRef, true, false]], 'exactly one pin of THAT message');
    assert.deepEqual([menu.hidden, live.textContent], [true, 'Message pinned'], 'the menu closed; said once');
    await c.asked('after the pin');
    assert.deepEqual(c.shown(), { hidden: false, text: 'alice asks', count: '' });
    bubble.dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 });
    assert.equal(item.textContent, 'Unpin', 'a pinned message offers Unpin');
    item.dispatch('click', { isTrusted: true });
    await c.view.until(() => live.dataset.answers === '2', 'unpin answered', STALL_MS); await c.view.idle();
    assert.deepEqual(c.calls('messages.pin').at(-1).on, false);
    await c.asked('after the unpin');
    assert.equal(c.shown().hidden, true);
  } finally { await finish(f); }
});

test('AC1 a fourth pin opens the replace confirm (focus on Cancel): Cancel and an untrusted Replace send nothing more; only a trusted Replace sends replace: true and the oldest is gone', async () => {
  const { f, ref } = await seeded();
  try {
    const sent = [];
    for (const text of ['one', 'two', 'three']) { f.h.clock.now += 1000; sent.push(await f.call('messages.send', { ref, text, quoteRef: '' })); await f.settled('sent'); }
    for (const s of sent) { f.h.clock.now += 1000; await f.call('messages.pin', { ref, messageRef: s.messageRef, on: true, replace: false }); await f.settled('pinned'); }
    const c = await pinning(f), item = c.view.by('quote-menu-pin'), dialog = c.view.by('pin-replace'), live = c.view.by('pin-live');
    await c.enter(ALICE);
    await c.asked('three pinned');
    assert.deepEqual(c.shown(), { hidden: false, text: 'three', count: '1 of 3' });
    f.h.clock.now += 1000;
    c.row('alice asks').dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 });
    item.dispatch('click', { isTrusted: true });
    await c.view.until(() => dialog.dataset.state === 'open', 'the confirm opened', STALL_MS);
    assert.deepEqual([dialog.hidden, c.view.focused(), c.calls('messages.pin').map((p) => p.replace)], [false, c.view.by('pin-replace-cancel'), [false]], 'asked first, focus on Cancel');
    c.view.by('pin-replace-cancel').click();
    assert.deepEqual([dialog.hidden, dialog.dataset.state, c.calls('messages.pin').length], [true, 'cancelled', 1], 'Cancel sends nothing');
    c.row('alice asks').dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 });
    item.dispatch('click', { isTrusted: true });
    await c.view.until(() => dialog.dataset.state === 'open', 'asked again', STALL_MS);
    c.view.by('pin-replace-confirm').click();
    assert.equal(c.calls('messages.pin').length, 2, 'an untrusted Replace sends nothing');
    const answers = Number(live.dataset.answers);
    c.view.by('pin-replace-confirm').dispatch('click', { isTrusted: true });
    await c.view.until(() => Number(live.dataset.answers) > answers, 'replace answered', STALL_MS); await c.view.idle();
    assert.deepEqual(c.calls('messages.pin').at(-1).replace, true, 'only the trusted Replace replaces');
    await c.asked('replaced');
    assert.deepEqual(c.shown(), { hidden: false, text: 'alice asks', count: '1 of 3' }, 'the new pin first; three in all');
    const texts = [];
    for (let index = 0; index < 3; index++) texts.push((await f.call('messages.pins', { ref, index })).text);
    assert.deepEqual(texts, ['alice asks', 'three', 'two'], 'the oldest (one) was released explicitly');
  } finally { await finish(f); }
});

test('index.html: the banner button inside the Desktop.dc.html pinned row, both menus\' Pin items, the replace confirm and the live region; pins.js loads last; workspace.css styles them from tokens only', async () => {
  const read = (p) => readFile(new URL(`../src/renderer/${p}`, import.meta.url), 'utf8');
  const [html, css] = await Promise.all([read('index.html'), read('workspace.css')]);
  assert.match(html, /<div id="conversation-pinned" class="pinned" data-region="pinned" role="note" aria-label="Pinned messages" hidden><svg[^>]*>.*?<\/svg><button id="conversation-pinned-open" class="pinned-open" type="button"><span id="conversation-pinned-text" class="pinned-text"><\/span><span id="conversation-pinned-count" class="pinned-count"><\/span><\/button><\/div>/);
  assert.match(html, /<button id="quote-menu-pin" class="folder-menu-item" type="button" role="menuitem" tabindex="-1" hidden>Pin<\/button>/);
  assert.match(html, /<button id="message-menu-pin" class="folder-menu-item" type="button" role="menuitem" tabindex="-1" hidden>Pin<\/button>/);
  assert.match(html, /<div id="pin-replace" class="folder-confirm pin-replace" role="alertdialog" aria-modal="true"[^>]*hidden>.*<button id="pin-replace-cancel" class="devices-button" type="button">Cancel<\/button><button id="pin-replace-confirm"/);
  assert.match(html, /<p id="pin-live" class="pin-live" role="status" aria-live="polite" aria-atomic="true"><\/p>/);
  assert.match(html, /Named gap: the design of record has no message-menu or replace-confirm artboard/);
  const block = css.slice(css.indexOf('/* MSGR-14.8-DESKTOP'), css.indexOf('/* Bottom-anchored'));
  assert.ok(block.length > 0);
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b|\d+px|rgb\(/i, 'no raw colour or pixel value: tokens and --ws- names only');
  assert.match(block, /\.pin-live \{ position: absolute;[^}]*overflow: hidden; clip-path: inset\(50%\);/, 'the live region is clipped like the typing phrase, never hidden');
});
