// MSGR-14.28-DESKTOP AC1 / AC2 through the production UI: the verbatim emoji-only.js + search.js (with ui.js, chats.js,
// transcript.js and, for the send, compose.js) over the production dispatcher, search-boundary.ts and search.ts
// (fixtures/transcript/transcript-ui.mjs), every message written only by the production writer recordMessageHistory() (an
// edit by search.ts editMessage()). What is asserted per message row is search.js's data-emoji-only ("1" | "2", absent for a
// regular row) and the row structure it keeps (the meta line with time and delivery state), plus the SHIPPED workspace.css
// rules that read the attribute: twice the regular text size and no bubble background. The harness has no CSS engine; the
// computed size and background are MEASURED in Electron by test/layout/text-size.mjs (test/workspace-layout.test.mjs).
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { messageRef } from '../dist/main/search.js';
import { T, day } from './fixtures/search/state.mjs';
import { ids, loadTranscriptUi, transcriptFixture } from './fixtures/transcript/transcript-ui.mjs';

const MARA = 'Mara Okafor';
const thumbs = '\u{1F44D}', joy = '\u{1F602}', heart = '❤️', family = '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}';
const rowOf = (view, ref) => view.t.children.find((n) => n.dataset.messageRef === ref) ?? null;
const boxOf = (row) => (row.className === 'msg-own' ? row : row.children[0]);

test('MSGR-14.28 AC1 / AC2 sent and received rows of 1 or 2 emoji are tagged emoji-only; 3+ emoji, mixed text and a quoted reply stay regular bubbles', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    const received = await f.receive(`${joy}${joy}`), receivedFamily = await f.receive(family), three = await f.receive(`${joy}${joy}${joy}`);
    const mixed = await f.receive(`${thumbs} ok`), quoted = await f.write(ids.mara, thumbs, true, 'm1'), sent = await f.send(`${thumbs} `);
    await view.open(MARA);
    const tag = (ref) => rowOf(view, ref)?.dataset.emojiOnly ?? null;
    assert.deepEqual([tag(sent), tag(received), tag(receivedFamily)], ['1', '2', '1'], 'own 1 emoji, received 2 emoji, a ZWJ family is one');
    assert.deepEqual([tag(three), tag(mixed), tag(quoted)], [null, null, null], '3 emoji, emoji + text and a quoted reply stay regular');
    // The rows keep their structure: a received row keeps its bubble (the CSS draws it transparent), text first then meta.
    const r = rowOf(view, received), s = rowOf(view, sent);
    assert.deepEqual([r.className, r.children[0].className, boxOf(r).children[0].textContent, boxOf(r).children[1].className], ['msg', 'msg-bubble', `${joy}${joy}`, 'msg-meta']);
    assert.equal(rowOf(view, three).children[0].className, 'msg-bubble', 'a 3-emoji row is a regular bubble');
    // Task 4: the bubble-less own row keeps its meta line (time label, plus the state name a newest own row carries) and its
    // delivery state, exactly as a regular own row: the tag changes only how the shipped CSS paints it.
    const regularOwn = view.t.children.find((n) => n.className === 'msg-own' && n.dataset.emojiOnly === undefined && n.dataset.messageRef !== quoted);
    assert.deepEqual([s.className, s.children[1].className, regularOwn.children[1].className], ['msg-own', 'msg-meta', 'msg-meta']);
    assert.notEqual(s.children[1].textContent, '', 'the time label shows');
    assert.ok(['sending', 'sent', 'delivered', 'read'].includes(s.dataset.state), s.dataset.state);
    // Older regular rows from the seed carry no tag.
    assert.equal(view.t.children.filter((n) => n.dataset.emojiOnly !== undefined).length, 3, 'exactly the three emoji-only rows are tagged');
  } finally { await f.cleanup(); }
});

test('MSGR-14.28 AC1 / AC2 an edit retags the SAME row in place: emoji-only -> mixed text drops the tag, back to 2 emoji restores it', async () => {
  const f = await transcriptFixture();
  try {
    const view = await loadTranscriptUi(f);
    const at = T - day;
    await f.search.recordMessageHistory([{ conversationId: ids.mara, id: 'e1', at, outgoing: true, text: thumbs, expiresAt: null }]);
    const ref = messageRef(ids.mara, 'e1');
    await view.open(MARA);
    const row = rowOf(view, ref);
    assert.equal(row.dataset.emojiOnly, '1');
    assert.ok(await f.search.editMessage(ids.mara, 'e1', `${thumbs} ok`, at + 1000, true), 'the production edit applied');
    await view.poll();
    assert.equal(rowOf(view, ref), row, 'the re-derive kept the node');
    assert.deepEqual([row.children[0].textContent, row.dataset.emojiOnly], [`${thumbs} ok`, undefined], 'mixed text: regular again');
    assert.ok(await f.search.editMessage(ids.mara, 'e1', `${heart}${thumbs}`, at + 2000, true));
    await view.poll();
    assert.deepEqual([rowOf(view, ref), row.children[0].textContent, row.dataset.emojiOnly], [row, `${heart}${thumbs}`, '2'], 'two emoji: tagged again on the same node');
  } finally { await f.cleanup(); }
});

test('MSGR-14.28 AC1 an optimistic send of one emoji is tagged in the frame its bubble is inserted, before any answer', async () => {
  const f = await transcriptFixture();
  try {
    // messages.send is held unanswered: what shows is the MSGR-14.25 keypress bubble alone.
    const call = (channel, payload) => (channel === 'messages.send' ? new Promise(() => {}) : f.call(channel, payload));
    const view = await loadTranscriptUi({ call }, { composer: true });
    await view.open(MARA);
    const field = view.by('composer-field');
    field.value = heart; field.dispatch('input');
    field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => view.t.children.some((n) => n.dataset.pending !== undefined), 'the provisional bubble inserted');
    const pending = view.t.children.find((n) => n.dataset.pending !== undefined);
    // Tagged as it was built: no messages.send answer exists and no re-derive applied since.
    assert.deepEqual([pending.className, pending.dataset.state, pending.dataset.emojiOnly], ['msg-own', 'sending', '1']);
    assert.equal(pending.children[1].className, 'msg-meta', 'its meta line stays');
  } finally { await f.cleanup(); }
});

test('MSGR-14.28 AC1 the shipped workspace.css draws an emoji-only row at twice the text size with no bubble background, keeping its meta visible', async () => {
  const css = (await readFile(new URL('../dist/renderer/workspace.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /--ws-emoji-scale: 2;/, 'the scale is the ticket\'s "twice the regular message text size"');
  assert.match(css, /\.msg\[data-emoji-only\] \.msg-bubble, \.msg-own\[data-emoji-only\] \{[^}]*background: none;/, 'no bubble background, sent or received');
  assert.match(css, /\.msg\[data-emoji-only\] \.msg-bubble > span:first-child, \.msg-own\[data-emoji-only\] > span:first-child \{[^}]*font-size: calc\(var\(--ws-emoji-scale\) \* 1em\);/,
    'the text span (the row\'s first child: an emoji-only row has no quote or preview ahead of it) at twice the size');
  assert.match(css, /\.msg-own\[data-emoji-only\] \{[^}]*color: var\(--color-text\);/, 'the own row\'s text leaves the on-accent colour with the accent');
  assert.match(css, /\.msg-own\[data-emoji-only\] \.msg-meta \{[^}]*color: var\(--color-muted\);/, 'the time and delivery state stay visible without the accent');
  assert.doesNotMatch(css.match(/\.msg\[data-emoji-only\][^}]*\}/g)?.join('') ?? '', /#[0-9a-f]{3,8}\b|\d+px/i, 'var()s only');
});

test('MSGR-11.193 N1 a sent emoji-only row\'s send-in entrance never paints the accent bubble: its resting fill and ink outrank the keyframes', async () => {
  const css = (await readFile(new URL('../dist/renderer/workspace.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  // send-in animates background and color (surface -> accent); only an !important author declaration outranks an animation's.
  // MSGR-11.226-DESKTOP: the 0% fill is a surface-colour gradient (same shape as the 55% fade), still a fill.
  assert.match(css, /@keyframes send-in \{[^}]*background: linear-gradient\(135deg, var\(--color-surface\) 0%, var\(--color-surface\) 100%\);/, 'the shared entrance still fills (the case this pins)');
  const rule = css.match(/#transcript > \.msg-own\[data-emoji-only\]\[data-arrived\] \{([^}]*)\}/);
  assert.ok(rule, 'an arriving emoji-only own row has its own rule');
  assert.match(rule[1], /background: none !important;/, 'no fill through the entrance');
  assert.match(rule[1], /color: var\(--color-text\) !important;/, 'the text ink, not on-accent, through the entrance');
  assert.doesNotMatch(rule[1], /animation/, 'the motion and its name stay send-in (search.js ends the arrival marks on it)');
  assert.doesNotMatch(rule[1], /#[0-9a-f]{3,8}\b|\d+px/i, 'var()s only');
});
