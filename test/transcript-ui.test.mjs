// MSGR-13.10-DESKTOP AC1 (and the column-independence clause of AC2) through the production UI: the verbatim renderer
// scripts (ui.js + chats.js + search.js [+ multichat.js] + transcript.js, fixtures/transcript/transcript-ui.mjs) over the
// production dispatcher, search-boundary.ts and search.ts, with every message (the history, a receive, a send) written only
// by the production writer recordMessageHistory() and surfaced by the renderer's own re-derive. Position is MEASURED on
// the harness's scroll geometry (scrollTop, scrollHeight - clientHeight, each message's offset from the transcript's top
// edge), never inferred from element presence. The real-browser before/after measurements (composer growth, resize, image
// load, multi-chat relayout) are test/layout/anchor.mjs, gated by workspace-layout.test.mjs.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { T, day } from './fixtures/search/state.mjs';
import { ids, loadMultiTranscriptUi, loadTranscriptUi, multiTranscriptFixture, transcriptFixture } from './fixtures/transcript/transcript-ui.mjs';

import { useTimeGaps } from './fixtures/chats/chats-ui.mjs';
useTimeGaps(); // MSGR-34.3-DESKTOP: the production time-gaps.js (its separators are in this suite's scroll geometry)
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const MARA = 'Mara Okafor', PRIYA = 'Priya Lal';
/** Mara's chat: 3 seeded + 20 long lines = 23 one-line (40 px) bubbles: 24 + 23*40 + 22*12 + 24 = 1232 px in a 300 px viewport. */
/** MSGR-34.3-DESKTOP: two time-gap separators (the chat's first message and the one two days later, each one 40 px box + the 12 px gap, the
 * second with the artboard's 8 px margin: harness `transcriptLayout.sepMargin`) are in the scroll height, not in `count`. */
const maraMax = 1232 + 2 * (40 + 12) + 8 - 300;

test('AC1 at the bottom: a receive reveals the newest, in place (no bubble re-created), and no pill shows', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    const loaded = await view.open(MARA);
    assert.equal(loaded.state, 'loaded'); assert.equal(loaded.messages.length, 23);
    assert.deepEqual(view.geometry(), { top: maraMax, max: maraMax, atNewest: true, pill: null, newest: loaded.messages.at(-1).ref, count: 23 }, 'a fresh load starts at the newest');
    const kept = [...view.t.children];
    const ref = await f.receive('Fresh news from the cabin');
    await view.poll();
    assert.deepEqual(view.geometry(), { top: maraMax + 52, max: maraMax + 52, atNewest: true, pill: null, newest: ref, count: 24 }, 'the newest is in view');
    assert.ok(kept.every((n, i) => view.t.children[i] === n), 'every shown bubble is the same node: reconciled in place, not replaced');
    assert.equal(view.showTranscript().messages.at(-1).text, 'Fresh news from the cabin');
    assert.equal(view.signals.transcript.length, 1, 'a re-derive is not a new load');
  } finally { await f.cleanup(); }
});

test('AC1 at the bottom: a send reveals the newest', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const ref = await f.send('On my way');
    await view.poll();
    const g = view.geometry();
    assert.deepEqual([g.newest, g.atNewest, g.top, g.pill], [ref, true, maraMax + 52, null]);
    assert.equal(view.showTranscript().messages.at(-1).own, true, 'the newest is the outgoing bubble');
  } finally { await f.cleanup(); }
});

test('AC1 scrolled up: a receive keeps the anchored message at the same offset and shows the "New messages" pill', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    await view.scrollTo(300);
    assert.equal(view.t.dataset.position, 'anchored');
    const anchor = view.anchorOf(), top = view.t.scrollTop;
    assert.equal(view.geometry().pill, null, 'scrolling up alone shows no pill');
    const ref = await f.receive('Something new while you read');
    await view.poll();
    assert.equal(view.offset(anchor.ref), anchor.at, 'the anchored message did not move (measured offset)');
    const g = view.geometry();
    assert.deepEqual([g.top, g.atNewest, g.newest, g.pill], [top, false, ref, 'New messages'], 'not scrolled away; the pill names what arrived');
    // A second receive keeps the anchor too, and the pill stays.
    await f.receive('And another one');
    await view.poll();
    assert.equal(view.offset(anchor.ref), anchor.at); assert.equal(view.geometry().pill, 'New messages');
  } finally { await f.cleanup(); }
});

test('AC1 the pill moves to the newest and hides; reaching the bottom by scrolling hides it too', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    await view.scrollTo(200);
    const ref = await f.receive('Jump to me');
    await view.poll();
    assert.equal(view.geometry().pill, 'New messages');
    view.jump.focus(); view.jump.click();
    await view.until(() => view.t.dataset.position === 'newest', 'pill jump measured');
    // The activated pill hides; focus moves to the transcript first (focusable, tabindex -1), so a keyboard or screen-reader
    // user is not dropped on <body>.
    assert.deepEqual([view.focused() === view.t, view.t.tabIndex], [true, -1], 'focus moved to the transcript as the pill hid');
    assert.deepEqual(view.geometry(), { top: maraMax + 52, max: maraMax + 52, atNewest: true, pill: null, newest: ref, count: 24 });
    // Again scrolled up with the pill showing, then the reader scrolls to the end: the pill hides.
    await view.scrollTo(100);
    await f.receive('One more');
    await view.poll();
    assert.equal(view.geometry().pill, 'New messages');
    await view.scrollTo(view.max());
    assert.equal(view.geometry().pill, null, 'never shown at the bottom');
  } finally { await f.cleanup(); }
});

test('AC1/AC2 scrolled up: a relayout above the anchor (an image loading, a re-wrap) or a shorter viewport keeps the anchor', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    await view.scrollTo(400);
    const anchor = view.anchorOf(), top = view.t.scrollTop;
    // The second message (above the anchor, off-screen) grows by 120 px: an image in it finished loading.
    view.t.children[1].height += 120; view.relayout(); await view.settled('image above the anchor');
    assert.equal(view.offset(anchor.ref), anchor.at, 'the anchor stays where the reader saw it'); assert.equal(view.t.scrollTop, top + 120);
    // The composer grows by 48 px: the viewport shrinks from the bottom; the anchor (measured from the top) holds.
    view.t.clientHeight = 252; view.relayout(); await view.settled('composer growth');
    assert.equal(view.offset(anchor.ref), anchor.at);
    assert.equal(view.geometry().pill, null, 'a relayout is not a new message');
  } finally { await f.cleanup(); }
});

test('AC1/AC2 at the bottom: a viewport or content change keeps the newest in view', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    view.t.children.at(-1).height += 200; view.relayout(); await view.settled('image in the newest message');
    assert.equal(view.geometry().atNewest, true);
    view.t.clientHeight = 200; view.relayout(); await view.settled('composer growth at the bottom');
    assert.equal(view.geometry().atNewest, true);
  } finally { await f.cleanup(); }
});

// MSGR-14.26-DESKTOP: the message arrived but the transcript did not follow it. transcript.js pins the newest by a scrollTop
// write, and the platform dispatches that write's scroll event at its next frame; a layout change in between (a re-wrap, a web
// font, a card or thumbnail painted into a bubble) left the end further down, and the event was measured as the reader
// scrolling away, so the keeper held an anchor from then on. Arrival (the bubble is there) and scroll (it is inside the
// viewport) are asserted separately.
test('MSGR-14.26 AC1 at the bottom: an incoming message is scrolled fully into view even when the bubble re-wraps before the pin\'s scroll event', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const before = view.geometry();
    assert.deepEqual([before.atNewest, view.visible(before.newest)], [true, true], 'precondition, measured: at the bottom, the newest fully visible');
    const frame = view.holdScrollEvents();
    const ref = await f.receive('A message from the other side of the lake that wraps onto more lines once laid out');
    await view.poll();
    await frame.held();
    // Arrival: the new message is the newest bubble (asserted before any scroll is judged).
    assert.deepEqual([view.geometry().newest, view.geometry().count], [ref, 24], 'arrival: the new message is the newest bubble');
    // Before the next frame the new bubble re-wraps 60 px taller (two more lines once its font / content laid out).
    view.t.children.at(-1).height += 60;
    frame.release(); await view.settled('the next frame after the re-wrap');
    const g = view.geometry();
    assert.deepEqual([g.top, g.atNewest, g.pill, view.t.dataset.position], [g.max, true, null, 'newest'], 'scroll: still following the newest, no pill');
    assert.equal(view.visible(ref), true, 'the new bubble is fully inside the viewport, with no user interaction');
    // The next incoming message is followed too.
    const next = await f.receive('And a second one');
    await view.poll();
    const h = view.geometry();
    assert.deepEqual([h.newest, h.atNewest, h.pill], [next, true, null]);
    assert.equal(view.visible(next), true);
  } finally { await f.cleanup(); }
});

test('MSGR-14.26 AC1 a 1:1 chat opened at the bottom follows an incoming message even when its newest bubble re-wrapped before the open\'s scroll event', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    const frame = view.holdScrollEvents();
    await view.open(MARA);
    await frame.held();
    // Before the next frame the newest bubble re-wraps 60 px taller (a web font arriving after the first layout).
    view.t.children.at(-1).height += 60;
    frame.release(); await view.settled('the next frame after the re-wrap');
    const before = view.geometry();
    assert.deepEqual([before.atNewest, view.visible(before.newest), before.pill], [true, true, null], 'opened at the bottom, the newest fully visible');
    const ref = await f.receive('Are you there?');
    await view.poll();
    const g = view.geometry();
    assert.deepEqual([g.newest, g.count], [ref, 24], 'arrival');
    assert.deepEqual([g.top, g.atNewest, g.pill], [g.max, true, null], 'scroll: followed, no pill');
    assert.equal(view.visible(ref), true, 'the new bubble is fully inside the viewport');
  } finally { await f.cleanup(); }
});

test('MSGR-14.26 regression: a reader who scrolled up while a pin was pending is not pulled back to the newest', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    // A message arrives and is pinned; before that pin's scroll event is dispatched (the next frame) the reader scrolls up
    // and the bubble re-wraps: scrollTop is no longer what the pin left, so this is a real scroll away, measured as it is.
    const frame = view.holdScrollEvents();
    await f.receive('Pinned, then scrolled away from');
    await view.poll();
    await frame.held();
    view.t.children.at(-1).height += 60;
    view.t.scrollTop = 300;
    frame.release();
    await view.until(() => view.t.dataset.position === 'anchored', 'the reader\'s scroll measured');
    const anchor = view.anchorOf();
    assert.equal(view.t.scrollTop, 300, 'not pulled back to the newest');
    // The next message keeps the anchor and shows the pill.
    const ref = await f.receive('While you read');
    await view.poll();
    assert.equal(view.offset(anchor.ref), anchor.at, 'the anchor holds');
    const g = view.geometry();
    assert.deepEqual([g.top, g.atNewest, g.newest, g.pill], [300, false, ref, 'New messages']);
  } finally { await f.cleanup(); }
});

test('failure boundary: a receive in ANOTHER chat changes nothing in the open transcript (no refreshed signal, no scroll write)', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    await view.scrollTo(300);
    const before = view.geometry(), anchor = view.anchorOf(), nodes = [...view.t.children];
    const refreshed = view.t.dataset.refreshed, writes = view.scrollWrites.length;
    await f.receive('Priya here', ids.priya);
    await view.pollUnchanged();
    // An unchanged re-derive must not wake transcript.js (data-refreshed is in its observer filter): no layout read, no scrollTop write.
    assert.equal(view.t.dataset.refreshed, refreshed, 'nothing changed, so nothing is signalled');
    assert.equal(view.scrollWrites.length, writes, 'and no scrollTop was written');
    assert.deepEqual(view.geometry(), before, 'same position, same newest, no pill');
    assert.equal(view.offset(anchor.ref), anchor.at);
    assert.ok(nodes.length === view.t.children.length && nodes.every((n, i) => view.t.children[i] === n));
  } finally { await f.cleanup(); }
});

test('steady cost: an unchanged open chat of 200+ messages re-derives with ONE messages.open per tick and no messages.list', async () => {
  const f = await transcriptFixture();
  try {
    // 190 older lines in ONE production write (before the 23 the fixture seeds): 213 messages, a full 200-message window.
    await f.search.recordMessageHistory(Array.from({ length: 190 }, (_, i) => ({ conversationId: ids.mara, id: `older${i}`, at: T - 2 * day - (i + 1) * 1000,
      outgoing: i % 2 === 0, text: `Older line ${i + 1}`, expiresAt: null })));
    const view = await loadTranscriptUi(f);
    const lists = () => view.calls.filter((c) => c.channel === 'messages.list').length;
    const loaded = await view.open(MARA);
    assert.equal(loaded.messages.length, 200, 'the newest window is full');
    const afterLoad = lists();
    assert.equal(afterLoad, 200, 'the load itself reads the window once');
    for (let i = 0; i < 3; i++) await view.pollUnchanged();
    assert.equal(lists() - afterLoad, 0, 'an unchanged revision skips the messages.list fan-out on every tick');
    // A message newly recorded through the production writer is a new revision: the next tick shows it.
    const ref = await f.receive('After the quiet ticks');
    await view.poll();
    assert.equal(view.geometry().newest, ref, 'the newest is the new message');
    assert.equal(lists() - afterLoad, 200, 'fetched once, for the changed revision');
  } finally { await f.cleanup(); }
});

// MSGR-11.76-DESKTOP nit 5: in a chat past 200 messages, a reader anchored on the oldest shown message saw the content jump
// when a receive evicted that message from the newest window (the keeper re-anchored on whatever showed after the shift).
test('MSGR-11.76 N5 scrolled up at the window\'s oldest row: a receive that evicts the anchored message keeps the next shown message at its offset', async () => {
  const f = await transcriptFixture();
  try {
    await f.search.recordMessageHistory(Array.from({ length: 190 }, (_, i) => ({ conversationId: ids.mara, id: `older${i}`, at: T - 2 * day - (i + 1) * 1000,
      outgoing: i % 2 === 0, text: `Older line ${i + 1}`, expiresAt: null })));
    const view = await loadTranscriptUi(f);
    const loaded = await view.open(MARA);
    assert.equal(loaded.messages.length, 200, 'precondition: the newest window is full');
    // 60 px down: the oldest shown message (24..64 px) is the anchor, 4 px of it still showing; the second shows below it.
    await view.scrollTo(60);
    const oldest = view.t.children[0].dataset.messageRef, second = view.t.children[1].dataset.messageRef;
    assert.equal(view.anchorOf().ref, oldest, 'precondition: anchored on the oldest shown message');
    const kept = view.offset(second);
    const ref = await f.receive('Evicts the oldest shown line');
    await view.poll();
    assert.equal(view.t.children.some((n) => n.dataset.messageRef === oldest), false, 'the anchored message left the newest window');
    assert.deepEqual([view.t.children.length, view.geometry().newest], [200, ref]);
    assert.equal(view.offset(second), kept, 'the next shown message did not move (measured offset)');
    const g = view.geometry();
    assert.deepEqual([g.atNewest, g.pill, view.t.dataset.position], [false, 'New messages', 'anchored'], 'still reading, the pill names what arrived');
    assert.equal(view.anchorOf().ref, second, 'the surviving message is the anchor now');
  } finally { await f.cleanup(); }
});

test('steady cost: a hidden page polls nothing; becoming visible re-derives once at once', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const opens = () => view.calls.filter((c) => c.channel === 'messages.open').length;
    view.setHidden(true);
    const before = opens();
    const ref = await f.receive('Arrived while minimized');
    for (let i = 0; i < 3; i++) {
      await view.until(() => view.timers.length >= 2, 'polls armed while hidden'); view.tick();
      await view.until(() => view.timers.length >= 2, 'the hidden tick re-armed the polls');
    }
    assert.equal(opens(), before, 'no messages.open while the page is hidden');
    assert.notEqual(view.geometry().newest, ref, 'and nothing changed in the transcript');
    const refreshed = Number(view.t.dataset.refreshed ?? 0);
    view.setHidden(false);
    await view.until(() => Number(view.t.dataset.refreshed ?? 0) > refreshed, 'the re-derive on becoming visible applied');
    await view.settled('visible again');
    assert.equal(opens(), before + 1, 'exactly one re-derive, with no timer tick');
    assert.equal(view.geometry().newest, ref, 'the message that arrived while hidden shows');
  } finally { await f.cleanup(); }
});

test('steady cost: a relative time label that changes (a new local day) shows on the next tick with no new message', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const label = () => { const n = view.t.children.at(-1); return (n.className === 'msg-own' ? n : n.children[0]).children[1].textContent; };
    const was = label();
    await view.pollUnchanged();
    assert.equal(label(), was);
    // Mara's newest is two days old (a weekday label); five days later it is a date.
    f.clock.now += 5 * 86_400_000;
    await view.poll();
    assert.notEqual(label(), was, 'the label moved with the day');
    assert.match(label(), /^[A-Z][a-z]{2} \d{1,2}$/, 'a 7+ day label is "Mon D" (MSGR-34.4-DESKTOP)');
  } finally { await f.cleanup(); }
});

test('failure boundary: messages.open failing shows the transcript unavailable with no pill; a failed re-derive keeps what shows', async () => {
  const f = await transcriptFixture();
  try {
    let down = true;
    const view = await loadChatsUi(async (channel, payload) => { if (down && channel === 'messages.open') throw new Error('ipc down'); return f.call(channel, payload); }, { search: true });
    await view.rendered(1);
    const t = view.by('transcript'), jump = view.by('transcript-jump');
    view.row(MARA).click();
    await view.until(() => view.signals.transcript.length >= 1, 'transcript load 1');
    assert.equal(view.signals.transcript[0].state, 'unavailable');
    await view.until(() => t.dataset.settled === `${t.dataset.load}:`, 'unavailable load settled');
    assert.deepEqual([jump.hidden, t.children.length], [true, 0]);
    // A working load, then the bridge fails during the re-derive: the shown bubbles stay, untouched, and no pill.
    down = false; view.row(MARA).click();
    await view.until(() => view.signals.transcript.length >= 2, 'transcript load 2');
    assert.equal(view.signals.transcript[1].state, 'loaded');
    await view.until(() => t.dataset.settled === `${t.dataset.load}:`, 'Mara load settled');
    const nodes = [...t.children], top = t.scrollTop;
    await f.receive('Unseen while the bridge is down');
    down = true;
    const calls = view.calls.filter((c) => c.channel === 'messages.open').length;
    await view.until(() => view.timers.length >= 2, 'polls armed'); view.tick();
    await view.until(() => view.calls.filter((c) => c.channel === 'messages.open').length > calls && view.timers.length >= 2, 'the failed re-derive ran and the poll re-armed');
    assert.equal(t.dataset.refreshed, undefined, 'nothing applied');
    assert.ok(nodes.length === t.children.length && nodes.every((n, i) => t.children[i] === n)); assert.deepEqual([t.scrollTop, jump.hidden], [top, true]);
  } finally { await f.cleanup(); }
});

test('AC2 independently scrolled columns: each keeps its own position; a kept column returns where it was', async () => {
  const f = await multiTranscriptFixture();
  try {
    const view = await loadMultiTranscriptUi(f);
    await view.open(MARA);
    await view.scrollTo(300);
    const maraAnchor = view.anchorOf();
    view.toggle();
    const n = view.signals.transcript.length;
    view.add(PRIYA);
    await view.until(() => view.signals.transcript.length > n, 'Priya loaded'); await view.settled('Priya load');
    const maraLog = view.column(MARA).children[1];
    assert.equal(maraLog.scrollTop, 300, 'the Mara preview column kept its scroll position');
    assert.equal(view.offset(maraAnchor.ref, maraLog), maraAnchor.at, 'and shows the same anchored message at the same offset');
    assert.equal(view.geometry().atNewest, true, 'Priya (the active column) opened at its newest');
    // Scrolling the active column (Priya) leaves the Mara column alone; scrolling the Mara column leaves Priya alone.
    await view.scrollTo(100);
    assert.equal(maraLog.scrollTop, 300);
    await view.scrollTo(250, maraLog);
    assert.equal(view.t.scrollTop, 100);
    // Activating Mara hands its kept transcript back at ITS position (250); Priya's column keeps 100.
    const priyaAnchor = view.anchorOf(), m = view.signals.transcript.length;
    view.column(MARA).click();
    await view.until(() => view.signals.transcript.length > m, 'Mara handed back'); await view.settled('kept hand-back');
    assert.equal(view.signals.transcript.at(-1).state, 'kept');
    assert.equal(view.t.scrollTop, 250, 'the kept column returns at its own position, not reset to the top');
    assert.equal(view.t.dataset.position, 'anchored');
    const priyaLog = view.column(PRIYA).children[1];
    assert.equal(priyaLog.scrollTop, 100); assert.equal(view.offset(priyaAnchor.ref, priyaLog), priyaAnchor.at);
    // A relayout of the PREVIEW (its column narrowed: a message above its anchor re-wraps taller) keeps the preview's own
    // anchor, and moves nothing in the active column.
    const before = { top: view.t.scrollTop, anchor: view.anchorOf() };
    priyaLog.children[0].height += 60; view.relayout();
    await view.until(() => priyaLog.scrollTop === 160, 'preview anchor held after its relayout');
    assert.equal(view.offset(priyaAnchor.ref, priyaLog), priyaAnchor.at);
    assert.deepEqual({ top: view.t.scrollTop, anchor: view.anchorOf() }, before, 'the active column is untouched');
  } finally { await f.cleanup(); }
});

test('the markup holds the pill and transcript.js; the script has no authority, no HTML sink and adds no global', async () => {
  const html = await read('src/renderer/index.html');
  assert.match(html, /<div id="transcript" class="transcript"[^>]*><\/div>\n<!-- Named gap \(MSGR-13\.10-DESKTOP\)[^\n]*-->\n<button id="transcript-jump" class="button-accent transcript-jump" type="button" aria-controls="transcript" hidden>New messages<\/button>/);
  assert.match(html, /<script src="\.\/multichat\.js" defer><\/script><script src="\.\/folders\.js" defer><\/script><script src="\.\/transcript\.js" defer><\/script>/);
  const source = await read('src/renderer/transcript.js');
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  assert.doesNotMatch(source, /invoke|msgr|fetch\(|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function|style\./);
  const css = await read('src/renderer/workspace.css');
  assert.match(css, /\.transcript \{ overflow-anchor: none; \}/);
  assert.match(css, /\.transcript-jump \{[^}]*margin: calc\(-1 \* \(var\(--size-control\) \+ var\(--space-3\)\)\) auto var\(--space-3\);/, 'outer height zero: the pill never resizes the transcript');
  assert.match(css, /\.transcript \{ flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column;\n  gap: var\(--space-3\); padding: var\(--space-6\); \}/, 'the artboard\'s 12 px gap and 24 px padding, one rule for every column');
});
