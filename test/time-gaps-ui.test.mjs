// MSGR-34.3-DESKTOP AC3 (separator presence, role, aria-label, placement) and its named regressions through the production UI: the
// verbatim ui.js + chats.js + time-gaps.js + search.js + transcript.js (+ compose.js) over the production dispatcher,
// search-boundary.ts, time-gaps.ts and search.ts, every message written only by the production writer recordMessageHistory()
// (fixtures/transcript/transcript-ui.mjs, fixtures/search/search-ui.mjs). This file proves PRESENCE and PLACEMENT in the DOM, never
// pixels: the measured gaps and the separator's computed style are test/layout/time-gaps.mjs, re-derived by time-gaps-layout.test.mjs.
// The renderer's timers run only on tick(), and every wait is a named, bounded signal (view.until).
process.env.TZ = 'America/New_York';
import test from 'node:test';
import assert from 'node:assert/strict';
import { messageRef } from '../dist/main/search.js';
import { useTimeGaps } from './fixtures/chats/chats-ui.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { searchFixture } from './fixtures/search/state.mjs';
import { loadTranscriptUi, transcriptFixture } from './fixtures/transcript/transcript-ui.mjs';

useTimeGaps(); // the production time-gaps.js, not the harness's pass-through
const MARA = 'Mara Okafor', minute = 60_000, hour = 3_600_000, day = 24 * hour;
const isSep = (n) => n.className === 'msg-separator';
const seps = (view) => view.t.children.filter(isSep);
/** The transcript as the reader sees it, in order: a separator is "sep:<label>", a message row its text. */
const shape = (view) => view.t.children.map((n) => (isSep(n) ? `sep:${n.textContent}` : n.dataset.gap ? `${n.dataset.gap}:${n.dataset.messageRef.slice(0, 4)}` : n.dataset.messageRef.slice(0, 4)));

test('MSGR-34.3 AC3 separators: the first message and each pause have one (role, aria-label and text = the formatted day and time); data-gap tags wide and pause rows', async () => {
  const f = await transcriptFixture({ long: 0 });
  try {
    const at = f.clock.now;
    // Seeded Mara: m1 (T-3d, incoming), m2 (+1 min, outgoing), m3 (T-2d, incoming). Added: n1 (+25 min after m3, outgoing), n2 (+3 h, incoming).
    await f.search.recordMessageHistory([
      { conversationId: 'conv-mara', id: 'n1', at: at - 2 * day + 25 * minute, outgoing: true, text: 'Twenty-five minutes later', expiresAt: null },
      { conversationId: 'conv-mara', id: 'n2', at: at - 2 * day + 25 * minute + 3 * hour, outgoing: false, text: 'Three hours after that', expiresAt: null }]);
    const view = await loadTranscriptUi(f);
    const shown = await view.open(MARA);
    const refs = ['m1', 'm2', 'm3', 'n1', 'n2'].map((id) => messageRef('conv-mara', id));
    const sepsNow = seps(view), labels = ['Tuesday · 03:15', 'Wednesday · 03:15', 'Wednesday · 06:40'];
    assert.deepEqual(shown.messages.map((m) => m.ref), refs, 'the message rows, in order, unchanged by the separators');
    assert.deepEqual(view.t.children.map((n) => (isSep(n) ? `sep:${n.dataset.separatorFor}` : n.dataset.messageRef)),
      [`sep:${refs[0]}`, refs[0], refs[1], `sep:${refs[2]}`, refs[2], refs[3], `sep:${refs[4]}`, refs[4]], 'a separator directly above the first message and above each message more than 2 h after the one before');
    assert.deepEqual(sepsNow.map((s) => [s.getAttribute('role'), s.getAttribute('aria-label'), s.textContent]), labels.map((l) => ['separator', l, l]),
      'role separator, aria-label = text = the formatted day and time (the pinned clock, in the pinned zone)');
    for (const s of sepsNow) assert.deepEqual([s.dataset.messageRef, s.dataset.kind, s.children.length], [undefined, undefined, 0], 'no message ref, no kind, no element children');
    const gapOf = (ref) => view.t.children.find((n) => n.dataset.messageRef === ref).dataset.gap;
    assert.deepEqual(refs.map(gapOf), ['pause', undefined, 'pause', 'wide', 'pause'], 'data-gap: pause / default (absent) / pause / wide / pause');
    assert.deepEqual(shown.separators.map((s) => [s.for, s.role]), [[refs[0], 'separator'], [refs[2], 'separator'], [refs[4], 'separator']]);
    // Incoming and outgoing alternate in the seeded data, so the separator does not depend on the direction.
    assert.deepEqual(view.showTranscript().messages.map((m) => m.own), [false, true, false, true, false]);
  } finally { await f.cleanup(); }
});

test('MSGR-34.3 R1 the steady re-derive with nothing changed keeps every node, separators included, and writes nothing', async () => {
  const f = await transcriptFixture({ long: 0 });
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const kept = [...view.t.children], before = shape(view), refreshed = view.t.dataset.refreshed;
    assert.equal(seps(view).length, 2);
    await view.pollUnchanged(); await view.pollUnchanged();
    assert.deepEqual([...view.t.children], kept, 'the same nodes in the same order (the separator re-pointed, not rebuilt)');
    assert.deepEqual(shape(view), before);
    assert.equal(view.t.dataset.refreshed, refreshed, 'no applied re-derive: transcript.js was told nothing');
  } finally { await f.cleanup(); }
});

test('MSGR-34.3 R2 a received message more than 2 h after the last adds exactly one separator in place; one closer adds none', async () => {
  const f = await transcriptFixture({ long: 0 });
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const kept = [...view.t.children];
    await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'near', at: f.clock.now - 2 * day + 10 * minute, outgoing: false, text: 'ten minutes on', expiresAt: null }]);
    await view.poll();
    assert.equal(seps(view).length, 2, 'ten minutes after the last: the default gap, no separator');
    assert.deepEqual(kept, view.t.children.slice(0, kept.length), 'every shown node is the same node');
    const near = view.t.children.length;
    await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'far', at: f.clock.now - hour, outgoing: false, text: 'much later', expiresAt: null }]);
    await view.poll();
    assert.equal(seps(view).length, 3, 'exactly one new separator');
    assert.deepEqual(view.t.children.slice(0, near), [...kept, ...view.t.children.slice(kept.length, near)]);
    const [sep, row] = view.t.children.slice(-2);
    assert.deepEqual([isSep(sep), sep.dataset.separatorFor, sep.textContent, row.dataset.gap], [true, row.dataset.messageRef, 'Today · 02:15', 'pause']); // 07:15 UTC in the pinned America/New_York
  } finally { await f.cleanup(); }
});

test('MSGR-34.3 R3 advancing the clock past local midnight relabels Today to Yesterday on the SAME separator node', async () => {
  const f = await transcriptFixture({ long: 0 });
  try {
    await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'today', at: f.clock.now - hour, outgoing: false, text: 'this morning', expiresAt: null }]);
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const sep = seps(view).at(-1), kept = [...view.t.children];
    assert.equal(sep.textContent, 'Today · 02:15');
    f.clock.now += day;
    await view.poll();
    assert.deepEqual([...view.t.children], kept, 'relabelled in place: no node replaced');
    assert.deepEqual([sep.textContent, sep.getAttribute('aria-label')], ['Yesterday · 02:15', 'Yesterday · 02:15']);
  } finally { await f.cleanup(); }
});

test('MSGR-34.3 R4 opening a search result highlights, scrolls to and targets the MESSAGE, not a separator in its place (focus by ref)', async () => {
  const f = await searchFixture();
  try {
    await f.seed();
    const view = await loadSearchUi(f);
    await view.rendered(1);
    view.search('lantern');
    await view.searched(1);
    view.key(view.by('search-field'), 'ArrowDown'); view.key(view.by('search-field'), 'ArrowDown');
    view.key(view.by('search-field'), 'Enter'); // the third result: Mara's m1, the first message of the chat
    const first = await view.loaded(1), m1 = messageRef('conv-mara', 'm1'), m2 = messageRef('conv-mara', 'm2');
    assert.deepEqual([first.state, first.target, first.messages.filter((m) => m.highlighted).map((m) => m.ref)], ['navigated', m1, [m1]]);
    assert.equal(first.separators.length, 2, 'the transcript has its separators');
    assert.equal(view.by('transcript').children[0].className, 'msg-separator', 'a separator sits where the focus INDEX 0 points');
    assert.equal(view.scrolls.at(-1).node.dataset.messageRef, m1, 'the message is scrolled into view, not the separator');
    // m2 is index 1 of the answers but child 2 of the transcript: an index-based target would pick m1.
    view.by('search-results').children[1].click();
    const second = await view.loaded(2);
    assert.deepEqual([second.state, second.target, second.messages.filter((m) => m.highlighted).map((m) => m.ref)], ['navigated', m2, [m2]]);
    assert.equal(view.scrolls.at(-1).node.dataset.messageRef, m2);
  } finally { await f.cleanup(); }
});

test('MSGR-34.3 R5 an optimistic own send shows no separator until answered, then gets one in place without re-creating its bubble', async () => {
  const f = await transcriptFixture({ long: 0 });
  try {
    let view = null, release = null;
    const gate = new Promise((resolve) => { release = resolve; });
    // messages.send answered as the main process does, but only once the test lets it: a pause (30 min ago, 2 days after the last) message.
    const call = async (channel, payload) => {
      if (channel !== 'messages.send') return f.call(channel, payload);
      await gate;
      await f.search.recordMessageHistory([{ conversationId: 'conv-mara', id: 'sent', at: f.clock.now - 30 * minute, outgoing: true, text: payload.text, expiresAt: null }]);
      return { schemaVersion: 1, sent: true, state: 'queued', messageRef: messageRef('conv-mara', 'sent') };
    };
    view = await loadTranscriptUi({ call }, { composer: true });
    await view.open(MARA);
    const field = view.by('composer-field'), before = seps(view).length;
    field.value = 'On my way'; field.dispatch('input');
    field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => view.t.dataset.pendingSends === '1', 'the optimistic bubble was inserted');
    const bubble = view.t.children.at(-1);
    assert.deepEqual([seps(view).length, isSep(view.t.children.at(-2))], [before, false], 'an unanswered send has no separator above it');
    release();
    await view.until(() => view.t.dataset.pendingSends === '0' && seps(view).length === before + 1, 'the answered send got its separator');
    await view.settled('the answered send');
    assert.equal(view.t.children.at(-1), bubble, 'the same bubble node, not re-created');
    const sep = view.t.children.at(-2);
    assert.deepEqual([isSep(sep), sep.dataset.separatorFor, sep.textContent, bubble.dataset.gap], [true, messageRef('conv-mara', 'sent'), 'Today · 02:45', 'pause']);
  } finally { await f.cleanup(); }
});

test('MSGR-34.3 R7 transcript.js never takes a separator as its anchor or a row kept below it', async () => {
  const f = await transcriptFixture({ long: 0 });
  try {
    const view = await loadTranscriptUi(f);
    await view.open(MARA);
    const log = view.t;
    for (const top of [0, 10, 30]) {
      await view.scrollTo(top);
      const a = view.anchorOf();
      assert.ok(!isSep(log.children.find((n) => n.dataset.messageRef === a.ref)), `scrolled to ${top}: the anchor is a message`);
      assert.notEqual(a.ref, undefined);
    }
  } finally { await f.cleanup(); }
});
