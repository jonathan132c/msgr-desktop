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
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';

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

const assertName = (c) => {
  const visible = c.view.by('conversation-pinned-text').textContent, count = c.view.by('conversation-pinned-count').textContent;
  assert.equal(c.open.getAttribute('aria-label'), `${visible}${count ? ` ${count}` : ''}`, 'accessible name includes the exact visible label and displayed count');
};

test('MSGR-11.110 N2/N3 caption-less and whitespace-only attachments show Attachment; captions stay literal; names follow preview, count, cycling and revision without media work', async () => {
  const a = await attachmentsFixture();
  try {
    const f = a.f, peer = f.device(alice, 1), T = f.h.clock.now - 60_000;
    await f.pairWith(peer);
    const inputs = ['', ' \t ', '  <b>caption & text</b>  '];
    for (let i = 0; i < inputs.length; i++) {
      const doc = a.peerUpload(Buffer.from('caption-less attachment bytes'), { timestamp: T + i });
      if (inputs[i] !== '') doc.body = inputs[i];
      await f.deliver([await f.frame(peer, doc)]);
    }
    await a.settled('attachments received');
    await f.h.phoneSends([phonePin(alice, f.h.clock.now + 1, alice, T)]); await a.settled('first pinned');
    const before = { routes: a.routeCalls.length, objects: a.store.calls.length, decodes: a.mediaWorker.requests.length };
    const c = await pinning({ ...f, call: a.call });
    await c.enter(ALICE);
    const mediaCalls = () => c.view.calls.filter((x) => /^attachments\./.test(x.channel));
    // search.js queries stored thumbnails for every ready attachment when it builds the transcript, including PDFs.
    // Account for those exact calls separately so a banner repaint must still add ZERO attachment calls.
    const transcriptQueries = c.t.children.map((row) => ({ channel: 'attachments.thumbnail', payload: JSON.stringify({ messageRef: row.dataset.messageRef }) }));
    assert.equal(transcriptQueries.length, inputs.length);
    assert.deepEqual(mediaCalls(), transcriptQueries, 'opening the transcript queries each attachment thumbnail exactly once');
    await c.asked('caption-less');
    assert.deepEqual(c.shown(), { hidden: false, text: 'Attachment', count: '' }); assertName(c);
    assert.deepEqual(mediaCalls(), transcriptQueries, 'painting the caption-less banner adds no attachment calls');
    for (let i = 1; i < inputs.length; i++) {
      await f.h.phoneSends([phonePin(alice, f.h.clock.now + i + 1, alice, T + i)]); await a.settled('another attachment pinned');
      await c.asked(`attachment ${i}`);
      assert.deepEqual(c.shown(), { hidden: false, text: i === 1 ? 'Attachment' : inputs[i], count: `1 of ${i + 1}` }); assertName(c);
      assert.deepEqual(mediaCalls(), transcriptQueries, 'a pin revision and banner repaint add no attachment calls');
    }
    assert.equal(c.view.by('conversation-pinned-text').children.length, 0, 'markup-like caption rendered as textContent only');
    const loads = c.view.signals.transcript.length;
    c.open.dispatch('keydown', { key: ' ', isTrusted: true });
    await c.view.until(() => c.view.signals.transcript.length > loads, 'attachment navigation answered', STALL_MS); await c.view.idle();
    assert.deepEqual(c.shown(), { hidden: false, text: 'Attachment', count: '2 of 3' }); assertName(c);
    assert.deepEqual({ routes: a.routeCalls.length, objects: a.store.calls.length, decodes: a.mediaWorker.requests.length }, before,
      'painting/navigating PDF metadata causes no attachment download or media decrypt/decode request');
    assert.deepEqual(mediaCalls(), [...transcriptQueries, ...transcriptQueries],
      'navigation rebuilds the transcript and repeats only its stored-thumbnail queries; cycling adds no attachment calls');
  } finally { await a.cleanup(); }
});

test('MSGR-11.110 N4 the glyph path, glyph, text, count and padded button activate exactly once; Enter/Space keep focus, untrusted and held keys do nothing', async () => {
  const { f, ref, mine, oldest } = await seeded(205);
  try {
    f.h.clock.now += 1000;
    await f.call('messages.pin', { ref, messageRef: mine, on: true, replace: false });
    await f.h.phoneSends([phonePin(alice, f.h.clock.now + 5, alice, oldest)]); await f.settled('both pinned');
    const c = await pinning(f); await c.enter(ALICE); await c.asked('both shown');
    const glyph = c.open.children[0];
    assert.equal(glyph.tagName, 'SVG'); assert.equal(glyph.children[0].tagName, 'PATH');
    assert.equal(glyph.parentNode, c.open, 'fixture mirrors production button containment, asserted against markup below');
    assert.equal(c.row('the oldest one'), undefined, 'first target is outside the newest transcript window');
    c.open.focus();
    for (const node of [glyph.children[0], glyph, c.view.by('conversation-pinned-text'), c.view.by('conversation-pinned-count'), c.open]) {
      const messageRef = c.open.dataset.messageRef, opens = c.calls('messages.open').length, loads = c.view.signals.transcript.length, index = c.banner.dataset.index;
      node.dispatch('click', { isTrusted: true });
      await c.view.until(() => c.view.signals.transcript.length > loads, 'banner child navigation answered', STALL_MS); await c.view.idle();
      assert.equal(c.calls('messages.open').length, opens + 1);
      assert.deepEqual(c.calls('messages.open').at(-1), { chatRef: ref, messageRef });
      assert.equal(c.t.dataset.target, messageRef);
      const target = c.t.children.find((r) => r.dataset.messageRef === messageRef);
      assert.equal(target.dataset.highlighted, 'true'); assert.equal(c.view.scrolls.at(-1).node, target);
      assert.notEqual(c.banner.dataset.index, index, 'exactly one cycle across two pins'); assertName(c);
      assert.equal(c.view.focused(), c.open);
    }
    for (const key of ['Enter', ' ']) {
      const opens = c.calls('messages.open').length, loads = c.view.signals.transcript.length;
      c.open.dispatch('keydown', { key, isTrusted: true });
      await c.view.until(() => c.view.signals.transcript.length > loads, `${key} answered`, STALL_MS); await c.view.idle();
      assert.equal(c.calls('messages.open').length, opens + 1); assert.equal(c.view.focused(), c.open); assertName(c);
    }
    const opens = c.calls('messages.open').length, index = c.banner.dataset.index;
    glyph.children[0].click();
    for (const key of ['Enter', ' ']) for (const init of [{ isTrusted: false }, { isTrusted: true, repeat: true }]) c.open.dispatch('keydown', { key, ...init });
    await c.view.idle(); assert.equal(c.calls('messages.open').length, opens); assert.equal(c.banner.dataset.index, index);
  } finally { await finish(f); }
});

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
    const asks = c.calls('messages.pins').length, polled = Number(c.banner.dataset.polls ?? 0);
    await c.asked('two pins');
    assert.deepEqual(c.shown(), { hidden: false, text: 'the oldest one', count: '1 of 2' });
    // A moved revision costs one ask per pin (the head, then the second), never a re-ask to paint what was just read.
    assert.equal(c.calls('messages.pins').length - asks, Number(c.banner.dataset.polls) - polled + 1, 'count asks for a moved revision, no repaint ask');
    const steady = c.calls('messages.pins').length;
    await c.asked('steady');
    assert.equal(c.calls('messages.pins').length - steady, 1, 'an unchanged revision: one ask per poll');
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
    assert.equal(c.calls('messages.pins').length, steady + 1, 'moving on to the next pin asks nothing (the revision\'s answers are kept)');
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

test('MSGR-11.110 N5 Pin / Unpin from the message menu: only a TRUSTED choice sends ONE messages.pin; the label follows the banner; the answer is said once', async () => {
  const { f } = await seeded();
  try {
    const c = await pinning(f), item = c.view.by('quote-menu-pin'), menu = c.view.by('quote-menu'), live = c.view.by('pin-live');
    await c.enter(ALICE);
    await c.asked('opened');
    const bubble = c.row('alice asks');
    bubble.dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 }); await c.view.idle();
    assert.deepEqual([menu.hidden, item.hidden, item.textContent], [false, false, 'Pin'], 'the menu offers Pin beside Reply');
    item.click();
    assert.deepEqual(c.calls('messages.pin'), [], 'an untrusted click sends nothing');
    item.dispatch('click', { isTrusted: true });
    await c.view.until(() => live.dataset.answers === '1', 'pin answered', STALL_MS); await c.view.idle();
    assert.deepEqual(c.calls('messages.pin').map((p) => [p.messageRef, p.on, p.replace]), [[bubble.dataset.messageRef, true, false]], 'exactly one pin of THAT message');
    assert.deepEqual([menu.hidden, live.textContent], [true, 'Message pinned'], 'the menu closed; said once');
    await c.asked('after the pin');
    assert.deepEqual(c.shown(), { hidden: false, text: 'alice asks', count: '' });
    bubble.dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 }); await c.view.idle();
    assert.equal(item.textContent, 'Unpin', 'a pinned message offers Unpin');
    item.dispatch('click', { isTrusted: true });
    await c.view.until(() => live.dataset.answers === '2', 'unpin answered', STALL_MS); await c.view.idle();
    assert.deepEqual(c.calls('messages.pin').at(-1).on, false);
    await c.asked('after the unpin');
    assert.equal(c.shown().hidden, true);
    assert.deepEqual(c.view.announced.filter((x) => x.region === 'pin-live').map((x) => x.text), ['Message pinned', 'Message unpinned'], 'exactly one polite announcement per completed action');
  } finally { await finish(f); }
});

test('AC1 the own-message menu offers Pin / Unpin on EVERY path that opens it (trigger click, Shift+F10, press-and-hold), always for the row it was opened on', async () => {
  const { f, ref } = await seeded();
  try {
    f.h.clock.now += 1000; await f.call('messages.send', { ref, text: 'second own', quoteRef: '' }); await f.settled('sent');
    const c = await pinning(f), menu = c.view.by('message-menu'), item = c.view.by('message-menu-pin'), live = c.view.by('pin-live');
    await c.enter(ALICE);
    await c.asked('opened');
    const a = c.row('i answer'), b = c.row('second own'), trigger = (row) => row.children.find((n) => n.className === 'msg-actions');
    trigger(a).dispatch('click', { isTrusted: true }); await c.view.idle();
    assert.deepEqual([menu.hidden, menu.dataset.state, item.hidden, item.textContent], [false, 'open-click', false, 'Pin'], 'never right-clicked: the trigger click offers Pin');
    menu.dispatch('keydown', { key: 'Escape' }); await c.view.idle();
    assert.deepEqual([menu.hidden, item.hidden], [true, true], 'closed: the item goes with the menu');
    // Right-click A, Escape, then B's trigger: B is what the item acts on.
    a.dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 }); await c.view.idle();
    menu.dispatch('keydown', { key: 'Escape' }); await c.view.idle();
    trigger(b).dispatch('click', { isTrusted: true }); await c.view.idle();
    assert.deepEqual([item.hidden, item.textContent], [false, 'Pin']);
    item.dispatch('click', { isTrusted: true });
    await c.view.until(() => live.dataset.answers === '1', 'pin answered', STALL_MS); await c.view.idle();
    assert.deepEqual(c.calls('messages.pin').map((p) => [p.messageRef, p.on]), [[b.dataset.messageRef, true]], 'the row the menu was opened on, not the last right-clicked');
    await c.asked('after the pin');
    trigger(b).dispatch('keydown', { key: 'F10', shiftKey: true, isTrusted: true }); await c.view.idle();
    assert.deepEqual([menu.hidden, menu.dataset.state, item.hidden, item.textContent], [false, 'open-key', false, 'Unpin'], 'Shift+F10: Unpin for the pinned row');
    menu.dispatch('keydown', { key: 'Escape' }); await c.view.idle();
    a.dispatch('pointerdown', { isTrusted: true, button: 0 }); c.view.tick(); await c.view.idle();
    assert.deepEqual([menu.hidden, menu.dataset.state, item.hidden, item.textContent], [false, 'open-hold', false, 'Pin'], 'press-and-hold: Pin for the unpinned row');
  } finally { await finish(f); }
});

test('AC1 ArrowUp / ArrowDown / Home / End move through BOTH menus\' items in order and wrap (one owner: Edit is reachable again)', async () => {
  const { f } = await seeded();
  try {
    const c = await pinning(f);
    await c.enter(ALICE);
    await c.asked('opened');
    const at = () => c.view.focused()?.id ?? '';
    const own = c.row('i answer'), edit = c.view.by('message-menu');
    own.children.find((n) => n.className === 'msg-actions').dispatch('click', { isTrusted: true }); await c.view.idle();
    const walk = (menu, keys) => keys.map((key) => { menu.dispatch('keydown', { key }); return at(); });
    assert.equal(at(), 'message-menu-edit');
    assert.deepEqual(walk(edit, ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'End', 'Home']),
      ['message-menu-pin', 'message-menu-edit', 'message-menu-pin', 'message-menu-edit', 'message-menu-pin', 'message-menu-edit']);
    edit.dispatch('keydown', { key: 'Escape' }); await c.view.idle();
    const quoteMenu = c.view.by('quote-menu');
    c.row('alice asks').dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 }); await c.view.idle();
    assert.equal(at(), 'quote-menu-reply');
    assert.deepEqual(walk(quoteMenu, ['ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'Home']),
      ['quote-menu-pin', 'quote-menu-reply', 'quote-menu-pin', 'quote-menu-pin', 'quote-menu-reply']);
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
    // aria-modal: Tab and Shift+Tab stay inside (Cancel <-> Replace), as the reaction picker and the viewer keep it.
    const tabs = [{ key: 'Tab' }, { key: 'Tab' }, { key: 'Tab', shiftKey: true }].map((k) => { const e = dialog.dispatch('keydown', k); return [c.view.focused()?.id, e.defaultPrevented]; });
    assert.deepEqual(tabs, [['pin-replace-confirm', true], ['pin-replace-cancel', true], ['pin-replace-confirm', true]], 'Tab kept inside the dialog');
    const replyOf = (row) => row.children.find((n) => n.className === 'msg-reply');
    c.view.by('pin-replace-cancel').click();
    assert.deepEqual([dialog.hidden, dialog.dataset.state, c.calls('messages.pin').length], [true, 'cancelled', 1], 'Cancel sends nothing');
    assert.equal(c.view.focused(), replyOf(c.row('alice asks')), 'focus goes back to where the action started (the row\'s Reply action, as the menu hands it back), not the composer');
    c.row('alice asks').dispatch('contextmenu', { isTrusted: true, clientX: 10, clientY: 10 });
    item.dispatch('click', { isTrusted: true });
    await c.view.until(() => dialog.dataset.state === 'open', 'asked again', STALL_MS);
    c.view.by('pin-replace-confirm').click();
    assert.equal(c.calls('messages.pin').length, 2, 'an untrusted Replace sends nothing');
    const answers = Number(live.dataset.answers);
    c.view.by('pin-replace-confirm').dispatch('click', { isTrusted: true });
    assert.equal(c.view.focused(), replyOf(c.row('alice asks')), 'Replace also hands focus back where the action started');
    await c.view.until(() => Number(live.dataset.answers) > answers, 'replace answered', STALL_MS); await c.view.idle();
    assert.deepEqual(c.calls('messages.pin').at(-1).replace, true, 'only the trusted Replace replaces');
    await c.asked('replaced');
    assert.deepEqual(c.shown(), { hidden: false, text: 'alice asks', count: '1 of 3' }, 'the new pin first; three in all');
    const texts = [];
    for (let index = 0; index < 3; index++) texts.push((await f.call('messages.pins', { ref, index })).text);
    assert.deepEqual(texts, ['alice asks', 'three', 'two'], 'the oldest (one) was released explicitly');
  } finally { await finish(f); }
});

test('MSGR-11.110 N4/N5 index.html: the whole banner button, menus and always-present live region use shared token styles', async () => {
  const read = (p) => readFile(new URL(`../src/renderer/${p}`, import.meta.url), 'utf8');
  const [html, css] = await Promise.all([read('index.html'), read('workspace.css')]);
  assert.match(html, /<div id="conversation-pinned" class="pinned" data-region="pinned" role="note" aria-label="Pinned messages" hidden><button id="conversation-pinned-open" class="pinned-open" type="button"><svg[^>]*>.*?<\/svg><span id="conversation-pinned-text" class="pinned-text"><\/span><span id="conversation-pinned-count" class="pinned-count"><\/span><\/button><\/div>/);
  assert.match(html, /<button id="quote-menu-pin" class="folder-menu-item" type="button" role="menuitem" tabindex="-1" hidden>Pin<\/button>/);
  assert.match(html, /<button id="message-menu-pin" class="folder-menu-item" type="button" role="menuitem" tabindex="-1" hidden>Pin<\/button>/);
  assert.match(html, /<div id="pin-replace" class="folder-confirm pin-replace" role="alertdialog" aria-modal="true"[^>]*hidden>.*<button id="pin-replace-cancel" class="devices-button" type="button">Cancel<\/button><button id="pin-replace-confirm"/);
  assert.match(html, /<p id="pin-live" class="pin-live" role="status" aria-live="polite" aria-atomic="true"><\/p>/);
  assert.match(html, /Named gap: the design of record has no message-menu or replace-confirm artboard/);
  const block = css.slice(css.indexOf('/* MSGR-14.8-DESKTOP'), css.indexOf('/* Bottom-anchored'));
  assert.ok(block.length > 0);
  assert.doesNotMatch(block.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b|\d+px|rgb\(/i, 'no raw colour or pixel value: tokens and --ws- names only');
  assert.match(css, /\.folder-undo-live, \.reaction-live, \.timer-live, (?:\.[a-z-]+-live, )*\.pin-live \{ position: absolute;[^}]*overflow: hidden; clip-path: inset\(50%\);/, 'one shared visually-hidden declaration');
  assert.equal((css.match(/\.pin-live\s*\{/g) ?? []).length, 1);
  assert.match(css, /\.pinned-open \{[^}]*padding: 0 var\(--space-4\)/, 'painted side padding belongs to the button');
});
