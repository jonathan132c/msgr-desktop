// MSGR-21.3-DESKTOP AC1 / AC2 (message send and receive motion) through the production UI: the verbatim ui.js + chats.js +
// search.js (+ multichat.js) + transcript.js (+ compose.js) over the production dispatcher, search-boundary.ts and search.ts
// (fixtures/transcript/transcript-ui.mjs over fixtures/chats/chats-ui.mjs), every message written only by the production writer
// recordMessageHistory(). What is asserted is what search.js MARKS (data-arrived and data-arrive-delay, which the shipped
// workspace.css keyframes read: test/workspace-ui.test.mjs pins those, test/layout/anchor.mjs plays them in the real window);
// the harness has no CSS engine, so a finished animation is the platform's animationend, dispatched by the test. The renderer's
// timers run only on tick(), so a test that never ticks proves nothing waited for the 1 s re-derive.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ids, loadMultiTranscriptUi, loadTranscriptUi, multiTranscriptFixture, transcriptFixture } from './fixtures/transcript/transcript-ui.mjs';

import { useTimeGaps } from './fixtures/chats/chats-ui.mjs';
useTimeGaps(); // MSGR-34.3-DESKTOP: the production time-gaps.js (separators take no part in the arrival marks)
const MARA = 'Mara Okafor', PRIYA = 'Priya Lal';

test('MSGR-21.3 AC1 a taken send: the field is empty and the new own row exists with data-arrived in the same macrotask as the answer, with no tick', async () => {
  const f = await transcriptFixture();
  try {
    let view = null, probe = null;
    const opens = () => view.calls.filter((c) => c.channel === 'messages.open').length;
    // messages.send through the fixture's documented send seam (the production writer), answered as the main process does
    // (messages-boundary.ts: the opaque ref messages.list shows the message under).
    const call = async (channel, payload) => {
      if (channel !== 'messages.send') return f.call(channel, payload);
      const ref = await f.send(payload.text), before = opens();
      // Runs once every microtask of THIS macrotask (the answer's continuations) ran: what showed by then.
      probe = new Promise((resolve) => setImmediate(() => resolve({ ref, asked: opens() - before, field: view.by('composer-field').value,
        sends: view.by('composer').dataset.sends, timers: view.timers.length, arrived: view.arrived(), newest: view.geometry().newest,
        text: view.bubbleOf(ref)?.children[0]?.textContent ?? null })));
      return { schemaVersion: 1, sent: true, state: 'queued', messageRef: ref };
    };
    view = await loadTranscriptUi({ call }, { composer: true });
    assert.ok(view.composeLoaded, 'compose.js ran');
    await view.open(MARA);
    const field = view.by('composer-field');
    field.value = 'On my way'; field.dispatch('input');
    field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => probe !== null, 'the send answered');
    const at = await probe;
    assert.deepEqual([at.field, at.sends, at.asked], ['', '1', 1], 'in the answer\'s macrotask: the field cleared, the send counted and the re-derive ASKED (pre-fix: none until the tick)');
    assert.deepEqual([at.arrived, at.newest, at.text], [[at.ref], at.ref, 'On my way'],
      'in the answer\'s macrotask: the new own row exists at the end with data-arrived (pre-fix: only after the re-derive\'s round trips)');
    const armed = [...view.timers];
    // The re-derive asked meanwhile reconciles that same row in place: it stays the one marked row, no second node.
    await view.until(() => (view.bubbleOf(at.ref)?.children[1]?.textContent ?? '') !== '', 'the re-derive reconciled the row (its time label)');
    await view.idle();
    assert.equal(view.t.children.filter((n) => n.dataset.messageRef === at.ref).length, 1, 'one node for the sent message');
    assert.ok(armed.length > 0 && armed.every((t) => view.timers.includes(t)), 'every armed timer (the 1 s re-derive among them) is still pending: none fired');
    assert.deepEqual([view.geometry().newest, view.arrived()], [at.ref, [at.ref]], 'only the sent row carries data-arrived');
    assert.equal(view.showTranscript().messages.at(-1).own, true);
    assert.equal(view.delayOf(at.ref), '0ms', 'a lone send starts at once');
  } finally { await f.cleanup(); }
});

test('MSGR-21.3 AC1 a re-derive bringing ONE new incoming row to a live window at the bottom marks only that row', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    assert.deepEqual(view.arrived(), [], 'a chat open (data-load) marks nothing');
    const ref = await f.receive('Fresh news from the cabin');
    await view.poll();
    assert.deepEqual(view.arrived(), [ref], 'exactly the new row');
    assert.deepEqual([view.geometry().atNewest, view.geometry().pill], [true, null], 'still at the newest, no pill');
    assert.equal(view.delayOf(ref), '0ms');
  } finally { await f.cleanup(); }
});

for (const finished of [false, true]) test(`MSGR-21.3 AC1 a quoted send reconciles on the same row ${finished ? 'after' : 'during'} its entrance without replaying it`, async () => {
  const f = await transcriptFixture();
  let view = null, release;
  const reply = new Promise((resolve) => { release = resolve; });
  try {
    let sentRef = '', sentQuote = '';
    // The send uses the fixture's production history writer. Hold the authoritative open so the initially marked row
    // is observable before its quote arrives, including when a real IPC round trip crosses a painted frame.
    const call = async (channel, payload) => {
      if (channel === 'messages.send') {
        sentQuote = payload.quoteRef;
        sentRef = await f.write(ids.mara, payload.text, true, 'm1');
        return { schemaVersion: 1, sent: true, state: 'queued', messageRef: sentRef };
      }
      if (channel === 'messages.open' && sentRef !== '') await reply;
      return f.call(channel, payload);
    };
    view = await loadTranscriptUi({ call }, { composer: true, quotes: true });
    await view.open(MARA);
    // MSGR-34.3-DESKTOP: the first row of a chat has a time-gap separator above it, so the original is the first MESSAGE row.
    const original = view.t.children.find((n) => n.className !== 'msg-separator'), chip = view.by('composer-quote'), field = view.by('composer-field');
    original.children.find((n) => n.className === 'msg-reply').click();
    await view.until(() => chip.dataset.quotes === '1', 'the original was quoted');
    field.value = 'Replying to the cabin question'; field.dispatch('input');
    field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => view.by('composer').dataset.sends === '1' && view.arrived().includes(sentRef), 'the quoted send answered and its entrance row appeared');
    await view.settled('the immediate quoted send');
    // The immediate row is the MSGR-14.25 keypress bubble (no re-derive applied yet, so data-refreshed may be unset).
    const row = view.bubbleOf(sentRef), refreshed = Number(view.t.dataset.refreshed ?? 0);
    assert.equal(sentQuote, original.dataset.messageRef, 'the production composer sent the picked quote ref');
    assert.deepEqual([field.value, row.dataset.quote, view.arrived()], ['', '', [sentRef]], 'the immediate row precedes the authoritative quote');
    if (finished) view.endAnimation(row, 'send-in');
    release();
    await view.until(() => Number(view.t.dataset.refreshed ?? 0) > refreshed, 'the authoritative quoted-send re-derive applied');
    await view.settled('the authoritative quoted send');
    assert.equal(view.bubbleOf(sentRef), row, 'adding the authoritative quote keeps the animated node, so send-in and row-grow cannot restart');
    // This fixture has no quote-attribution port: the production boundary resolves its stored quote as unavailable.
    const quote = row.children.find((n) => n.className === 'msg-quote');
    assert.equal(row.dataset.quote, 'unavailable');
    assert.deepEqual([quote.dataset.state, quote.children[1].textContent], ['unavailable', 'Original message not available']);
    assert.deepEqual(view.arrived(), finished ? [] : [sentRef], 'the same entrance continues, or stays finished');
    if (!finished) view.endAnimation(row, 'send-in');
    assert.deepEqual([view.arrived(), view.delayOf(sentRef)], [[], null], 'the original node receives the entrance-end cleanup');
    const next = await f.receive('Next arrival');
    await view.poll();
    assert.deepEqual(view.arrived(), [next], 'a later re-derive never marks the quoted send again');
  } finally {
    release();
    if (view) await view.idle();
    await f.cleanup();
  }
});

test('MSGR-21.3 AC1 a refused send keeps its text and creates no arrival or immediate re-derive', async () => {
  const f = await transcriptFixture();
  try {
    let state = 'failed';
    const call = (channel, payload) => channel === 'messages.send'
      ? { schemaVersion: 1, sent: false, state, messageRef: '' } : f.call(channel, payload);
    const view = await loadTranscriptUi({ call }, { composer: true });
    await view.open(MARA);
    const field = view.by('composer-field'), composer = view.by('composer');
    const before = view.t.children.map((n) => n.dataset.messageRef);
    const opens = () => view.calls.filter((c) => c.channel === 'messages.open').length;
    const asked = opens();
    let sends = 0;
    for (state of ['failed', 'unsupported', 'unavailable']) {
      field.value = 'Keep this draft'; field.dispatch('input');
      field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
      sends++;
      await view.until(() => Number(composer.dataset.sends) === sends, `the ${state} send answered`);
      await view.idle();
      assert.equal(field.value, 'Keep this draft', state);
      assert.equal(view.t.dataset.pendingSends, '0', 'the refused send\'s optimistic row is gone');
      assert.deepEqual(view.t.children.map((n) => n.dataset.messageRef), before, state);
      assert.deepEqual(view.arrived(), [], state);
      assert.equal(opens(), asked, 'a refused send did not trigger a re-derive');
    }
  } finally { await f.cleanup(); }
});

test('MSGR-21.3 AC2 three rows in one re-derive start 0, 70 and 140 ms apart, in order', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const refs = [await f.receive('One'), await f.receive('Two'), await f.receive('Three')];
    await view.poll();
    assert.deepEqual(view.arrived(), refs);
    assert.deepEqual(refs.map((r) => view.delayOf(r)), ['0ms', '70ms', '140ms'], 'the rows\' (and so their bubbles\') delays, in order');
  } finally { await f.cleanup(); }
});

test('MSGR-21.3 AC2 the attribute goes when the entrance ends (normal and reduced motion), and a later reconcile never replays it', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const first = await f.receive('Hello'), second = await f.receive('Again');
    await view.poll();
    assert.deepEqual(view.arrived(), [first, second]);
    // The row's own row-grow ending is not the entrance ending: the mark stays.
    view.endAnimation(view.t.children.find((n) => n.dataset.messageRef === first), 'row-grow');
    assert.deepEqual(view.arrived(), [first, second], 'row-grow alone removes nothing');
    // Changing the OS motion preference cancels row-grow independently of the bubble's entrance. Keep the mark until
    // recv-in/fade-only finishes, so that cancelling growth cannot cut off the reduced-motion replacement fade.
    view.t.children.find((n) => n.dataset.messageRef === second).dispatch('animationcancel', { animationName: 'row-grow' });
    assert.deepEqual(view.arrived(), [first, second], 'cancelling row-grow alone removes nothing either');
    view.endAnimation(view.bubbleOf(first), 'recv-in');
    // Under prefers-reduced-motion the entrance is the 150 ms fade (fade-only), which ends the same way.
    view.endAnimation(view.bubbleOf(second), 'fade-only');
    assert.deepEqual([view.arrived(), view.delayOf(first), view.delayOf(second)], [[], null, null], 'both marks and delays gone');
    const third = await f.receive('Third');
    await view.poll();
    assert.deepEqual(view.arrived(), [third], 'the next re-derive marks only the new row, never the earlier ones again');
    // A send's own row ends on send-in.
    const own = await f.send('Mine');
    await view.poll();
    assert.deepEqual(view.arrived(), [third, own]);
    view.endAnimation(view.bubbleOf(own), 'send-in'); view.endAnimation(view.bubbleOf(third), 'recv-in');
    assert.deepEqual(view.arrived(), []);
    const cancelled = await f.receive('Interrupted entrance');
    await view.poll();
    assert.deepEqual(view.arrived(), [cancelled]);
    view.bubbleOf(cancelled).dispatch('animationcancel', { animationName: 'recv-in' });
    assert.deepEqual([view.arrived(), view.delayOf(cancelled)], [[], null], 'cancelling the entrance clears its mark and delay');
  } finally { await f.cleanup(); }
});

test('MSGR-21.3 AC2 never animated: an older window navigated to', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    view.search('Earlier line 5');
    const found = await view.searched(1);
    assert.equal(found.state, 'results');
    const n = view.signals.transcript.length;
    view.by('search-results').children[0].click();
    await view.until(() => view.signals.transcript.length > n, 'navigated load');
    assert.equal(view.t.dataset.state, 'navigated');
    await f.receive('While reading the past');
    await view.until(() => view.timers.length >= 2, 'polls armed'); view.tick();
    await view.until(() => view.timers.length >= 2, 'the poll re-armed');
    await view.idle();
    assert.deepEqual(view.arrived(), [], 'nothing marked in a navigated window');
  } finally { await f.cleanup(); }
});

test('MSGR-21.3 AC2 never animated: the first re-derive after the page was hidden; the next one does (positive control)', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    view.setHidden(true);
    const ref = await f.receive('Arrived while minimized');
    const refreshed = Number(view.t.dataset.refreshed ?? 0);
    view.setHidden(false);
    await view.until(() => Number(view.t.dataset.refreshed ?? 0) > refreshed, 'the re-derive on becoming visible applied');
    await view.settled('visible again');
    assert.deepEqual([view.geometry().newest, view.arrived()], [ref, []], 'shown, without motion');
    const next = await f.receive('And now while you look');
    await view.poll();
    assert.deepEqual(view.arrived(), [next], 'a normal re-derive marks its new row');
  } finally { await f.cleanup(); }
});

test('MSGR-21.3 AC2 never animated: rows arriving while scrolled up; the "New messages" pill shows as before', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    await view.scrollTo(300);
    const ref = await f.receive('Something new while you read');
    await view.poll();
    const g = view.geometry();
    assert.deepEqual([g.newest, g.atNewest, g.pill], [ref, false, 'New messages'], 'the pill shows');
    assert.deepEqual(view.arrived(), [], 'and the row appears without motion');
  } finally { await f.cleanup(); }
});

test('MSGR-21.3 AC2 never animated: a multi-chat column handing its transcript back (and a preview never matches the #transcript-scoped rules)', async () => {
  const f = await multiTranscriptFixture();
  try {
    const view = await loadMultiTranscriptUi(f);
    await view.open(MARA);
    view.toggle();
    const n = view.signals.transcript.length;
    view.add(PRIYA);
    await view.until(() => view.signals.transcript.length > n, 'Priya loaded'); await view.settled('Priya load');
    const ref = await f.receive('For Mara while previewed', ids.mara);
    const m = view.signals.transcript.length;
    view.column(MARA).click();
    await view.until(() => view.signals.transcript.length > m, 'Mara handed back'); await view.settled('kept hand-back');
    assert.equal(view.signals.transcript.at(-1).state, 'kept');
    await view.poll();
    assert.equal(view.geometry().newest, ref, 'the row that arrived meanwhile shows');
    assert.deepEqual(view.arrived(), [], 'the hand-back\'s first re-derive marks nothing');
    const priyaLog = view.column(PRIYA).children[1];
    assert.deepEqual([priyaLog.id, priyaLog.className, view.arrived(priyaLog)], [null, 'transcript', []], 'the preview transcript has no id: the CSS never matches it');
    const next = await f.receive('Now for the active Mara', ids.mara);
    await view.poll();
    assert.deepEqual(view.arrived(), [next], 'positive control: the next re-derive of the same live window marks it');
  } finally { await f.cleanup(); }
});

test('MSGR-21.3 AC2 a hand-back clears an interrupted entrance even if no animationcancel was delivered while the preview was detached', async () => {
  const f = await multiTranscriptFixture();
  try {
    const view = await loadMultiTranscriptUi(f);
    await view.open(MARA);
    const ref = await f.receive('Just before switching columns');
    await view.poll();
    assert.deepEqual(view.arrived(), [ref], 'the entrance was still running');
    const node = view.t.children.find((n) => n.dataset.messageRef === ref);
    view.toggle();
    const before = view.signals.transcript.length;
    view.add(PRIYA);
    await view.until(() => view.signals.transcript.length > before, 'Priya loaded after the active entrance');
    await view.settled('Priya load after the active entrance');
    const preview = view.column(MARA).children[1];
    assert.ok(preview.children.includes(node), 'the same row moved to the preview');
    // No CSS engine in this harness: no animationcancel has been synthesised. This is the detached-preview failure case.
    const loads = view.signals.transcript.length;
    view.column(MARA).click();
    await view.until(() => view.signals.transcript.length > loads, 'the interrupted transcript was handed back');
    await view.settled('interrupted entrance hand-back');
    assert.ok(view.t.children.includes(node), 'hand-back kept the same row');
    assert.deepEqual([view.arrived(), view.delayOf(ref)], [[], null], 'the retained mark cannot replay on hand-back');
  } finally { await f.cleanup(); }
});
