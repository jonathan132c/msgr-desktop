// MSGR-13.8-DESKTOP through the production UI: the verbatim renderer scripts ui.js + chats.js + search.js + multichat.js
// (fixtures/multichat/multichat-ui.mjs) over the production dispatcher, chats-boundary.ts, search-boundary.ts and
// chat-layout-boundary.ts on state written only by production writers. The assertions read what the workspace SHOWS: the
// columns in order, which one is active (accent line) and its filled number, the close controls, the row badges, the hint,
// the selected row and the open header. The width limit is driven through matchMedia (a resize across 1600 px); the
// MEASURED column widths, the accent line and the filled number are test/layout/probe.mjs, gated by workspace-layout.test.mjs.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { layoutNamespace, layoutRecordId } from '../dist/main/chat-layout.js';
import { chatRef } from '../dist/main/chats.js';
import { T, hour, snapshot } from './fixtures/chats/state.mjs';
import { loadMultichatUi, multichatFixture } from './fixtures/multichat/multichat-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const MARA = 'Mara Okafor', SELF = 'Note to Self', JONAS = 'Jonas Reyes', PRIYA = 'Priya Lal', QUIET = 'Unknown';
const titles = (s) => s.columns.map((c) => c.title);
const activeOf = (s) => s.columns.filter((c) => c.real).map((c) => c.title);
/** A UI over a seeded fixture, with its first list rendered and the launch restore settled. */
async function ready(f, options) {
  const view = await loadMultichatUi(f, options);
  await view.rendered(1); await view.restored();
  return view;
}
/** Runs `act` and waits for the transcript load it starts. */
async function loading(view, act) { const n = view.signals.transcript.length; act(); return view.loaded(n + 1); }
const unique = (s) => assert.equal(new Set(titles(s)).size, s.columns.length, `no chat is open twice: ${titles(s)}`);

test('AC1: Multi on makes the active chat column 1; a badge opens the next column, a row replaces the active one, an open chat focuses its column', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f);
    let s = view.show();
    assert.equal(s.multi, false); assert.equal(s.hint, null);
    assert.ok(Object.values(s.badges).every((b) => b === null), 'no badge before Multi');
    await loading(view, () => view.rowOf(MARA).click());
    view.toggle();
    s = view.show();
    assert.equal(s.multi, true);
    assert.deepEqual(s.columns, [{ title: MARA, active: false, real: true, slot: null, filled: false, close: false, label: 'Conversation' }],
      'the active chat is column 1; one column shows no number, line or close');
    assert.deepEqual(s.badges, { [MARA]: null, [SELF]: '+2', [JONAS]: '+2', [PRIYA]: '+2', [QUIET]: '+2' });
    assert.equal(s.hint, 'Click a chat to replace the active window. Use +2 to open it beside the others.');

    // The badge opens Jonas as column 2, which becomes the active one (accent line + filled number).
    await loading(view, () => view.add(JONAS));
    s = view.show();
    assert.deepEqual(s.columns, [
      { title: MARA, active: false, real: false, slot: '1', filled: false, close: true, label: `Window 1: ${MARA}` },
      { title: JONAS, active: true, real: true, slot: '2', filled: true, close: true, label: `Window 2: ${JONAS}` }]);
    assert.equal(s.header, JONAS); assert.deepEqual(s.selected, [JONAS]);
    assert.deepEqual(s.badges, { [MARA]: '1', [SELF]: '+3', [JONAS]: '2', [PRIYA]: '+3', [QUIET]: '+3' });

    // A row click replaces the ACTIVE column's chat (Jonas), never adds one.
    await loading(view, () => view.rowOf(PRIYA).click());
    s = view.show();
    assert.deepEqual(titles(s), [MARA, PRIYA]); assert.deepEqual(activeOf(s), [PRIYA]); assert.equal(s.header, PRIYA);
    assert.equal(s.badges[JONAS], '+3', 'the replaced chat is unopened again');

    // A row of an already-open chat focuses its column: same columns, no duplicate.
    await loading(view, () => view.rowOf(MARA).click());
    s = view.show(); unique(s);
    assert.deepEqual(titles(s), [MARA, PRIYA]); assert.deepEqual(activeOf(s), [MARA]); assert.equal(s.header, MARA);
    assert.deepEqual(s.columns.map((c) => [c.active, c.filled]), [[true, true], [false, false]], 'the marker moved to column 1');
    // An open chat offers no "+N" button (its number is not a control: a click on the row there is the row's).
    assert.equal(view.addOf(PRIYA).hidden, true);
    await loading(view, () => view.rowOf(PRIYA).click());
    s = view.show(); unique(s);
    assert.deepEqual(titles(s), [MARA, PRIYA]); assert.deepEqual(activeOf(s), [PRIYA]); assert.deepEqual(s.selected, [PRIYA]);
  } finally { await f.cleanup(); }
});

test('AC1: "+N" is its own labelled button beside the row (never inside it), so the keyboard can open the next column', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f);
    await loading(view, () => view.rowOf(MARA).click());
    view.toggle();
    const add = view.addOf(JONAS);
    assert.equal(add.tagName, 'BUTTON'); assert.equal(add.type, 'button'); assert.equal(add.hidden, false); assert.equal(view.adds.hidden, false);
    assert.equal(add.getAttribute('aria-label'), `Open ${JONAS} in window 2`); assert.equal(add.title, 'Open as window 2'); assert.equal(add.textContent, '+2');
    assert.equal(add.closest('[role="option"]'), null, 'not nested in the row button');
    for (let e = add; e; e = e.parentNode) assert.notEqual(e, view.rows, 'outside the Chats listbox');
    // A row carries no control of multichat's: chats.js's own children only.
    assert.ok(view.rows.children.every((r) => r.children.length === 2), 'nothing appended into a row');
    // Enter or Space on the focused button is its click: Jonas opens as column 2 (the row itself would replace column 1).
    await loading(view, () => add.click());
    let s = view.show();
    assert.deepEqual(titles(s), [MARA, JONAS]); assert.deepEqual(activeOf(s), [JONAS]); assert.equal(s.header, JONAS); assert.deepEqual(s.selected, [JONAS]);
    // Open rows say their window to assistive technology and are tinted (design: surface-2) while not the active one.
    assert.equal(view.rowOf(MARA).getAttribute('aria-description'), 'Open in window 1');
    assert.equal(view.rowOf(JONAS).getAttribute('aria-description'), 'Open in window 2');
    assert.equal(view.rowOf(MARA).dataset.openSlot, '1'); assert.equal(view.rowOf(JONAS).dataset.openSlot, '2');
    assert.equal(view.rowOf(PRIYA).dataset.openSlot, undefined); assert.equal(view.rowOf(PRIYA).getAttribute('aria-description'), null);
    assert.equal(view.addOf(PRIYA).getAttribute('aria-label'), `Open ${PRIYA} in window 3`);
    // Multi off: no button, no number, no tint, no description.
    view.toggle();
    s = view.show();
    assert.equal(view.adds.hidden, true); assert.ok(Object.values(s.badges).every((b) => b === null));
    assert.ok(view.rows.children.every((r) => r.dataset.openSlot === undefined && r.getAttribute('aria-description') === null));
  } finally { await f.cleanup(); }
});

test('AC1: a click inside a column activates it, and the columns keep the transcript each chat showed', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f);
    const mara = await loading(view, () => view.rowOf(MARA).click());
    assert.equal(mara.state, 'loaded'); assert.equal(mara.messages.length, 3);
    view.toggle();
    const priya = await loading(view, () => view.add(PRIYA));
    assert.equal(priya.messages.length, 2);
    // Mara's column (now a preview) still shows Mara's messages; nothing was refetched for it.
    const preview = view.column(MARA);
    assert.notEqual(preview, view.conversation);
    // Its composer has the active column's shape (the design's identical panes): Add attachment, the field, Send.
    const [attach, field, send] = preview.children[2].children;
    assert.deepEqual([attach.tagName, attach.type, attach.getAttribute('aria-label'), attach.disabled], ['BUTTON', 'button', 'Add attachment', true]);
    assert.deepEqual([field.className, field.textContent, field.getAttribute('role'), field.getAttribute('aria-label')], ['composer-field', `Message ${MARA}`, 'textbox', `Message ${MARA}`]);
    assert.deepEqual([send.tagName, send.type, send.className, send.textContent, send.disabled], ['BUTTON', 'button', 'button-accent', 'Send', true]);
    assert.equal(preview.children[2].children.length, 3);
    assert.deepEqual(preview.children[1].children.map((m) => m.dataset.messageRef), mara.messages.map((m) => m.ref));
    // A click anywhere inside it makes it active: the previous one loses the marker and keeps ITS transcript, and the
    // activated column shows the transcript it kept (the same nodes, moved back), with no messages.open / messages.list.
    // (messages.read, MSGR-14.2-DESKTOP, marks the activated chat read: it fetches nothing.)
    const keptNodes = [...preview.children[1].children], fetches = () => view.calls.filter((c) => c.channel.startsWith('messages.') && c.channel !== 'messages.read').length;
    const fetched = fetches(), loads = view.signals.transcript.length;
    preview.children[1].children[0].click();
    const again = await view.loaded(loads + 1);
    const s = view.show();
    assert.deepEqual(activeOf(s), [MARA]); assert.deepEqual(s.columns.map((c) => c.active), [true, false]);
    assert.equal(s.header, MARA); assert.deepEqual(s.selected, [MARA]);
    assert.equal(again.state, 'kept'); assert.deepEqual(again.messages.map((m) => m.ref), mara.messages.map((m) => m.ref));
    assert.ok(view.by('transcript').children.every((m, i) => m === keptNodes[i]), 'the kept nodes themselves');
    assert.equal(fetches(), fetched, 'nothing was refetched');
    assert.deepEqual(view.column(PRIYA).children[1].children.map((m) => m.dataset.messageRef), priya.messages.map((m) => m.ref));
    // A click inside the active column changes nothing.
    const before = JSON.stringify(view.show());
    view.by('transcript').click();
    assert.equal(JSON.stringify(view.show()), before);
  } finally { await f.cleanup(); }
});

test('AC1: closing never removes the last column; closing the active one activates its left neighbour', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f);
    await loading(view, () => view.rowOf(MARA).click());
    view.toggle();
    await loading(view, () => view.add(JONAS));
    await loading(view, () => view.add(PRIYA));
    assert.deepEqual(titles(view.show()), [MARA, JONAS, PRIYA]);
    // Closing the active (rightmost) column: Jonas, on its left, becomes active and loads.
    await loading(view, () => view.closeOf(PRIYA).click());
    let s = view.show();
    assert.deepEqual(titles(s), [MARA, JONAS]); assert.deepEqual(activeOf(s), [JONAS]); assert.equal(s.header, JONAS);
    assert.equal(s.badges[PRIYA], '+3', 'the closed chat is still listed and can be reopened');
    // Closing a non-active column leaves the active one as it is.
    view.closeOf(MARA).click();
    s = view.show();
    assert.deepEqual(titles(s), [JONAS]); assert.deepEqual(activeOf(s), [JONAS]);
    assert.deepEqual(s.columns, [{ title: JONAS, active: false, real: true, slot: null, filled: false, close: false, label: 'Conversation' }],
      'the last column shows no close control');
    // Failure boundary: a close dispatched on the last column anyway is inert.
    view.by('column-close').click();
    s = view.show();
    assert.deepEqual(titles(s), [JONAS]); assert.equal(s.header, JONAS);
  } finally { await f.cleanup(); }
});

test('AC1: turning Multi off keeps only the active chat, its selection and its header', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f);
    await loading(view, () => view.rowOf(MARA).click());
    view.toggle();
    await loading(view, () => view.add(JONAS));
    await loading(view, () => view.add(PRIYA));
    await loading(view, () => view.column(JONAS).children[0].click());
    assert.deepEqual(activeOf(view.show()), [JONAS]);
    view.toggle();
    const s = view.show();
    assert.equal(s.multi, false);
    assert.deepEqual(s.columns, [{ title: JONAS, active: false, real: true, slot: null, filled: false, close: false, label: 'Conversation' }]);
    assert.equal(s.header, JONAS); assert.deepEqual(s.selected, [JONAS]); assert.equal(s.hint, null);
    assert.ok(Object.values(s.badges).every((b) => b === null));
    assert.equal(view.columns.children.length, 1, 'no preview column is left behind');
  } finally { await f.cleanup(); }
});

test('layout saves coalesce: changes made while one is in flight are sent once, as the latest layout', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f);
    const sends = () => view.calls.filter((c) => c.channel === 'chats.setLayout').map((c) => JSON.parse(c.payload));
    await loading(view, () => view.rowOf(MARA).click());
    await view.saved(1);
    assert.equal(sends().length, 1);
    // Four changes in one burst: the first is sent at once, the other three collapse into the latest (Multi off).
    view.toggle(); view.toggle(); view.toggle(); view.toggle();
    assert.equal(sends().length, 2, 'nothing more is sent while a save is in flight');
    await view.saved(3);
    assert.deepEqual(sends().slice(1).map((l) => l.multi), [true, false], 'the in-flight save, then only the latest');
    await view.until(() => f.h.store().get(layoutNamespace, layoutRecordId)?.multi === false, 'latest layout persisted');
    assert.equal(sends().length, 3);
  } finally { await f.cleanup(); }
});

test('AC2: below 1600 px the limit is 3: at the limit the badges hide and the hint explains; at 1600 px the limit is 4', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f, { max4: false });
    await loading(view, () => view.rowOf(MARA).click());
    view.toggle();
    await loading(view, () => view.add(JONAS));
    await loading(view, () => view.add(PRIYA));
    let s = view.show();
    assert.equal(s.columns.length, 3);
    assert.deepEqual(s.badges, { [MARA]: '1', [SELF]: null, [JONAS]: '2', [PRIYA]: '3', [QUIET]: null }, 'no +N badge at the limit');
    assert.equal(s.full, true);
    assert.equal(s.hint, 'All 3 windows are open. Close one to add another, or click a chat to replace the active window.');
    assert.throws(() => view.add(SELF), /no \+N badge/);
    // A row still replaces the active column at the limit.
    await loading(view, () => view.rowOf(SELF).click());
    assert.deepEqual(titles(view.show()), [MARA, JONAS, SELF]);
    // Crossing to >= 1600 px: the 4th badge returns.
    view.resize(true);
    s = view.show();
    assert.deepEqual(s.badges, { [MARA]: '1', [SELF]: '3', [JONAS]: '2', [PRIYA]: '+4', [QUIET]: '+4' });
    assert.equal(s.hint, 'Click a chat to replace the active window. Use +4 to open it beside the others.');
    await loading(view, () => view.add(QUIET));
    s = view.show();
    assert.equal(s.columns.length, 4); assert.equal(s.full, true);
    assert.equal(s.hint, 'All 4 windows are open. Close one to add another, or click a chat to replace the active window.');
    assert.equal(s.badges[PRIYA], null);
  } finally { await f.cleanup(); }
});

test('AC2: a 4-to-3 resize closes the rightmost non-active column only; the active chat and every conversation\'s state survive', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    // Priya's draft, through the production outbox writer: conversation state that must outlive her column.
    await f.h.mailbox.saveDraft('conv-priya', 'I can cover Thursday if\nyou still need someone', T - hour);
    const view = await ready(f, { max4: true });
    await loading(view, () => view.rowOf(MARA).click());
    view.toggle();
    await loading(view, () => view.add(JONAS));
    await loading(view, () => view.add(PRIYA));
    await loading(view, () => view.add(SELF));
    // The rightmost column is the active one: the constraint closes the rightmost NON-active column (Priya) instead.
    const before = view.show(), rowsBefore = JSON.stringify(view.showRows().rows.map(({ selected, ...r }) => r));
    assert.deepEqual(titles(before), [MARA, JONAS, PRIYA, SELF]); assert.deepEqual(activeOf(before), [SELF]);
    const header = view.by('conversation-name').textContent, transcript = view.by('transcript').children.map((m) => m.dataset.messageRef);
    view.resize(false);
    const s = view.show();
    assert.deepEqual(titles(s), [MARA, JONAS, SELF]); assert.deepEqual(activeOf(s), [SELF]);
    assert.equal(view.by('conversation-name').textContent, header); assert.deepEqual(s.selected, [SELF]);
    assert.deepEqual(view.by('transcript').children.map((m) => m.dataset.messageRef), transcript, 'the active column was not reloaded');
    assert.deepEqual(view.column(MARA).children[1].children.length, 3, 'a kept preview keeps its transcript');
    // Priya's conversation is untouched: still listed with its draft, its history and its stored draft record.
    assert.equal(JSON.stringify(view.showRows().rows.map(({ selected, ...r }) => r)), rowsBefore);
    assert.equal(view.showRows().rows.find((r) => r.title === PRIYA).preview, 'Draft: I can cover Thursday if');
    assert.ok(f.chats.rows().some((r) => r.title === PRIYA && r.draft.startsWith('I can cover Thursday')));
    assert.equal(s.badges[PRIYA], null, 'at the limit of 3 no +N badge shows');
    // The user-driven close of a column is the same path as before (distinct from the constraint): Priya reopens fine.
    view.closeOf(JONAS).click();
    await loading(view, () => view.add(PRIYA));
    assert.deepEqual(titles(view.show()), [MARA, SELF, PRIYA]);
  } finally { await f.cleanup(); }
});

// A call-recording proof, not measured geometry: the vm DOM has no layout engine, so the fixture records each
// scrollIntoView() (view.scrolls); the strip's sideways scroll itself is workspace.css's (columns keep --ws-column-min).
test('MSGR-11.74 N2: at 1600 px the 4th (active) column is scrolled into view; a single column or an unchanged repaint scrolls nothing', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const view = await ready(f, { max4: true });
    const strip = () => view.scrolls.filter((s) => s.node === view.conversation).map((s) => ({ ...s.options }));
    await loading(view, () => view.rowOf(MARA).click());
    view.toggle();
    assert.deepEqual(strip(), [], 'one column shows: nothing to scroll');
    await loading(view, () => view.add(JONAS));
    await loading(view, () => view.add(PRIYA));
    await loading(view, () => view.add(SELF));
    const s = view.show();
    assert.equal(s.columns.length, 4); assert.deepEqual(activeOf(s), [SELF]);
    assert.deepEqual(strip().at(-1), { inline: 'nearest', block: 'nearest' }, 'the active 4th column was scrolled into view');
    const calls = strip().length;
    view.resize(true);
    assert.equal(strip().length, calls, 'a repaint with the same columns leaves the strip where the user scrolled it');
    await loading(view, () => view.column(MARA).children[0].click());
    assert.equal(strip().length, calls + 1, 'activating another column scrolls it into view');
  } finally { await f.cleanup(); }
});

test('AC3: column order, open chats and the active column restore on the next launch', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const first = await ready(f, { max4: true });
    await loading(first, () => first.rowOf(JONAS).click());
    first.toggle();
    await loading(first, () => first.add(MARA));
    await loading(first, () => first.add(PRIYA));
    await loading(first, () => first.column(MARA).children[0].click());
    const saved = first.show();
    assert.deepEqual(titles(saved), [JONAS, MARA, PRIYA]); assert.deepEqual(activeOf(saved), [MARA]);
    await first.until(() => {
      const r = f.h.store().get(layoutNamespace, layoutRecordId);
      return r !== undefined && r.refs.join(' ') === [JONAS, MARA, PRIYA].map((t) => first.rowOf(t).dataset.ref).join(' ') && r.activeIndex === 1;
    }, 'layout persisted');
    assert.deepEqual(f.h.store().get(layoutNamespace, layoutRecordId), { format: 'msgr-chat-layout/1', multi: true,
      refs: ['conv-jonas', 'conv-mara', 'conv-priya'].map(chatRef), activeIndex: 1 });
    // A fresh renderer (the next launch) over the same store restores exactly that.
    const second = await loadMultichatUi(f, { max4: true });
    await second.rendered(1);
    assert.equal(await second.restored(), 'restored');
    const s = second.show();
    assert.deepEqual(titles(s), [JONAS, MARA, PRIYA]); assert.deepEqual(activeOf(s), [MARA]);
    assert.equal(s.header, MARA); assert.deepEqual(s.selected, [MARA]); assert.equal(s.multi, true);
    assert.deepEqual(s.columns.map((c) => [c.slot, c.filled]), [['1', false], ['2', true], ['3', false]]);
  } finally { await f.cleanup(); }
});

test('AC3: a restored chat that is no longer accessible is removed safely; a narrower window restores at most 3', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    const refs = ['conv-mara', 'conv-jonas', 'conv-priya', 'conv-self'].map(chatRef);
    await f.call('chats.setLayout', { multi: true, activeIndex: 2, refs: refs.join(' ') });
    // Priya's conversation becomes a message request on the phone: it is no longer listed, so its column cannot return.
    await f.apply({ ...snapshot, conversations: snapshot.conversations.map((c) => (c.id === 'conv-priya' ? { ...c, requestState: 'pending' } : c)) });
    const view = await loadMultichatUi(f, { max4: true });
    await view.rendered(1);
    assert.equal(await view.restored(), 'restored');
    let s = view.show();
    assert.deepEqual(titles(s), [MARA, JONAS, SELF]); assert.deepEqual(activeOf(s), [JONAS], 'the active column moved to its left neighbour');
    assert.equal(s.header, JONAS);
    // Below 1600 px a stored 4-column layout restores 3, keeping the active column.
    await f.call('chats.setLayout', { multi: true, activeIndex: 3, refs: ['conv-mara', 'conv-jonas', 'conv-self', 'conv-quiet'].map(chatRef).join(' ') });
    const narrow = await loadMultichatUi(f, { max4: false });
    await narrow.rendered(1);
    assert.equal(await narrow.restored(), 'restored');
    s = narrow.show();
    assert.deepEqual(titles(s), [MARA, JONAS, QUIET]); assert.deepEqual(activeOf(s), [QUIET]);
  } finally { await f.cleanup(); }
});

test('AC3: an unlinked computer restores nothing and lists no column', async () => {
  const f = await multichatFixture();
  try {
    await f.seed();
    await f.call('chats.setLayout', { multi: true, activeIndex: 0, refs: chatRef('conv-mara') });
    f.link.linked = false;
    const view = await loadMultichatUi(f);
    const shown = await view.rendered(1);
    assert.equal(shown.state, 'unlinked'); assert.deepEqual(shown.rows, []);
    const s = view.show();
    assert.deepEqual(s.columns, []); assert.equal(s.multi, false);
    assert.equal(view.columns.dataset.state, undefined, 'no row, so no restore was attempted');
    assert.ok(!view.calls.some((c) => c.channel === 'chats.layout'));
  } finally { await f.cleanup(); }
});

test('the markup holds the design\'s Multi toggle, hint and column strip; multichat.js adds no global, network, storage or HTML sink', async () => {
  const html = await read('src/renderer/index.html');
  assert.match(html, /<button id="multi-toggle" class="multi-toggle" type="button" aria-pressed="false" aria-label="Multi-chat"[^>]*>[\s\S]*?Multi<\/button><button id="new-message"/);
  assert.match(html, /<\/label>\n<p id="multi-hint" class="multi-hint" role="status" aria-live="polite" hidden><\/p>/);
  assert.match(html, /<div id="columns" class="columns" data-region="columns" role="group" aria-label="Open chats">\n<section id="conversation" class="conversation column" data-region="conversation"/);
  // As the design's pane header: avatar, name, the window number right after the name, the actions, then the close.
  assert.match(html, /<span id="conversation-timer"><\/span><\/span><\/div>\n<span id="column-slot" class="column-slot" hidden><\/span><div class="conversation-actions">/);
  assert.match(html, /aria-label="Details" aria-controls="details" aria-expanded="true">[^\n]*?<\/button><\/div>\n<button id="column-close" class="column-close" type="button" data-column="close" aria-label="Close window" hidden>/);
  // The "+N" buttons sit beside the rows, outside the Chats listbox (no control nested in a row button).
  assert.match(html, /<div class="chat-rows-wrap"><div id="chat-rows" class="chat-rows" role="listbox" aria-label="Chats"><\/div><div id="chat-row-adds" class="chat-row-adds" role="group" aria-label="Open in a new window" hidden><\/div><\/div>/);
  assert.match(html, /<script src="\.\/search\.js" defer><\/script><script src="\.\/multichat\.js" defer><\/script>/);
  const source = await read('src/renderer/multichat.js');
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  assert.deepEqual([...source.matchAll(/invoke\('([a-zA-Z.]+)'/g)].map((m) => m[1]), ['chats.setLayout', 'chats.layout'], 'only the two layout channels');
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB|cookie/);
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|import\(/);
  const css = await read('src/renderer/workspace.css');
  assert.match(css, /--ws-column-min: 320px;/);
  assert.match(css, /\.workspace\[data-multi\] \.column \{ flex: 1 1 0; min-width: var\(--ws-column-min\);/);
  assert.match(css, /\.workspace\[data-multi\] \.column\[data-active\] \{ box-shadow: inset 0 var\(--ws-active-line\) 0 var\(--color-accent\); \}/);
  assert.match(css, /\.column-slot\[data-filled\] \{ background: var\(--color-accent\); color: var\(--color-on-accent\); \}/);
  assert.match(css, /\.chat-row-add \{[^}]*border: var\(--ws-line\) dashed var\(--color-accent\);/);
  assert.match(css, /\.workspace\[data-multi\] \.chat-row\[data-open-slot\]:not\(\[aria-selected="true"\]\) \{ background: var\(--color-surface-2\); \}/);
});

// Rule-text pins (the vm DOM has no layout engine); the visual reference is design/exports/DesktopMultiChat.dc.html.
test('MSGR-11.74 N3: a 320 px preview and active header never wrap: the design pane header\'s padding, the title shrinking first', async () => {
  const css = await read('src/renderer/workspace.css');
  assert.match(css, /--ws-pane-head-end: 14px;/, 'the named reference value of the pane header end padding');
  assert.match(css, /\n\.column-preview \.conversation-head,\n\.workspace\[data-multi\] \.column\[data-active\] \.conversation-head \{ flex-wrap: nowrap; padding: var\(--space-3\) var\(--ws-pane-head-end\) var\(--space-3\) var\(--space-4\); \}/,
    'a preview header and the active column\'s header in Multi never wrap');
  assert.match(css, /\n\.column-preview \.conversation-title,\n\.workspace\[data-multi\] \.column\[data-active\] \.conversation-title \{ flex: 1 1 0; \}/,
    'a preview title and the active column\'s title in Multi shrink first');
  assert.match(css, /\n\.column-preview \.conversation-name,\n\.workspace\[data-multi\] \.column\[data-active\] \.conversation-name \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/,
    'the active column\'s name ellipsizes in Multi as a preview\'s does');
  assert.match(css, /\n\.workspace\[data-multi\] \.column\[data-active\] \.conversation-actions \{ flex-shrink: 0; \}/,
    'the active column\'s actions never shrink');
  // Control: the single-column header keeps its wrapping rule and wider padding.
  assert.match(css, /\n\.conversation-head \{ display: flex; flex-wrap: wrap; align-items: center; gap: var\(--space-3\); padding: var\(--space-3\) var\(--space-6\);/,
    'outside Multi the header keeps its base rule');
  assert.match(css, /\n\.conversation-title \{ flex: 1 1 200px; /, 'outside Multi the title keeps its 200 px basis');
});

test('MSGR-11.74 N4: in Multi the active chat\'s row carries the design\'s 2 px accent ring', async () => {
  const css = await read('src/renderer/workspace.css'), design = await read('design/exports/DesktopMultiChat.dc.html');
  assert.match(design, /ring: isActive \? 'inset 0 0 0 2px var\(--accent\)'/, 'the reference value');
  assert.match(css, /--ws-active-ring: 2px;/, 'the named reference value of the active row ring');
  assert.match(css, /\n\.workspace\[data-multi\] \.chat-row\[aria-selected="true"\] \{ box-shadow: inset 0 0 0 var\(--ws-active-ring\) var\(--color-accent\); \}/,
    'the active row carries the accent ring');
});
