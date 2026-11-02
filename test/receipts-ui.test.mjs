// MSGR-14.2-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js (+ multichat.js) + transcript.js
// (fixtures/transcript/transcript-ui.mjs) over the production dispatcher and search-boundary.ts / search.ts, every message
// written only by the production writer recordMessageHistory(). Two seams are injected at the boundary, nothing in the
// renderer: messages.read is a spy handler (WHEN and for WHICH chat the renderer asks to mark read; what the main process
// then does is test/receipts.test.mjs over the real receipts.ts), and search-boundary.ts gets a receipts port whose states and
// revision the test moves (what the renderer shows for a state and when it repaints; the real port's state comes from peer
// receipts in test/receipts.test.mjs). Time is controlled: polls run only on tick().
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatRef } from '../dist/main/chats.js';
import { messageRef } from '../dist/main/search.js';
import { searchBoundary } from '../dist/main/search-boundary.js';
import { ids, loadMultiTranscriptUi, loadTranscriptUi, multiTranscriptFixture, transcriptFixture } from './fixtures/transcript/transcript-ui.mjs';

const MARA = 'Mara Okafor', PRIYA = 'Priya Lal';

/** Serves messages.read through a spy and gives search-boundary.ts a controllable receipts port. */
function instrument(f) {
  const reads = [], states = new Map();
  let revision = 0;
  const port = { states: (list) => list.map((id) => states.get(messageRef(ids.mara, id)) ?? 'sent'), revision: () => revision };
  f.handlers = { ...f.handlers, ...searchBoundary(() => f.search, () => f.chats, () => f.clock.now, () => port),
    'messages.read': ({ chatRef: ref }) => { reads.push(ref); return { schemaVersion: 1, done: true }; } };
  return { reads, set: (ref, state) => { states.set(ref, state); revision++; } };
}
/** What an own bubble shows: its state attribute and its meta line. */
const own = (node) => ({ state: node.dataset.state, meta: node.children[1].textContent });

test('the ACTIVE chat is marked read on load and on a re-derive that brought a message, never on an unchanged tick', async () => {
  const f = await transcriptFixture();
  try {
    const spy = instrument(f), view = await loadTranscriptUi(f);
    await view.open(MARA);
    assert.deepEqual(spy.reads, [chatRef(ids.mara)], 'the load marks the shown, selected chat');
    for (let i = 0; i < 3; i++) await view.pollUnchanged();
    assert.equal(spy.reads.length, 1, 'an unchanged re-derive asks nothing');
    await f.receive('Fresh news');
    await view.poll();
    assert.deepEqual(spy.reads, [chatRef(ids.mara), chatRef(ids.mara)], 'the re-derive that showed a new message marks again');
  } finally { await f.cleanup(); }
});

test('a hidden page marks nothing; showing it again marks the active chat once', async () => {
  const f = await transcriptFixture();
  try {
    const spy = instrument(f), view = await loadTranscriptUi(f);
    view.setHidden(true);
    view.row(MARA).click();
    await view.until(() => view.signals.transcript.length >= 1, 'hidden load');
    await f.receive('Arrived while minimized');
    for (let i = 0; i < 2; i++) { await view.until(() => view.timers.length >= 2, 'polls armed'); view.tick(); await view.until(() => view.timers.length >= 2, 're-armed'); }
    assert.deepEqual(spy.reads, [], 'loaded and polled while hidden: nothing marked');
    view.setHidden(false);
    await view.until(() => spy.reads.length >= 1, 'marked once visible');
    assert.deepEqual(spy.reads, [chatRef(ids.mara)]);
  } finally { await f.cleanup(); }
});

test('a navigated window around an older message marks nothing: only the newest window is "read"', async () => {
  const f = await transcriptFixture();
  try {
    const spy = instrument(f), view = await loadTranscriptUi(f);
    view.search('lantern');
    const found = await view.searched(1);
    assert.equal(found.state, 'results');
    view.key(view.by('search-field'), 'Enter');
    await view.until(() => view.signals.transcript.length >= 1, 'navigated load');
    assert.equal(view.signals.transcript[0].state, 'navigated');
    assert.deepEqual(spy.reads, []);
  } finally { await f.cleanup(); }
});

test('the newest own bubble names its receipt state after the time; a state change repaints in place, only on a moved revision', async () => {
  const f = await transcriptFixture();
  try {
    const spy = instrument(f), view = await loadTranscriptUi(f);
    await view.open(MARA);
    const first = await f.send('On my way'), second = await f.send('Almost there');
    await view.poll();
    const nodes = view.t.children.filter((n) => n.className === 'msg-own'), newest = nodes.at(-1), older = nodes.at(-2);
    assert.equal(newest.dataset.messageRef, second);
    assert.deepEqual(own(newest).state, 'sent');
    assert.doesNotMatch(own(newest).meta, /·/, 'sent adds nothing to the time');
    const time = own(newest).meta;
    const lists = () => view.calls.filter((c) => c.channel === 'messages.list').length, before = lists();
    await view.pollUnchanged();
    assert.equal(lists(), before, 'no state change: no rows fetched');
    spy.set(second, 'delivered'); spy.set(first, 'read');
    await view.poll();
    assert.equal(view.t.children.filter((n) => n.className === 'msg-own').at(-1), newest, 'the same node, repainted in place');
    assert.deepEqual(own(newest).state, 'delivered');
    assert.equal(own(newest).meta, `${time} · Delivered`, 'as Desktop.dc.html draws it: "13:44 · Delivered"');
    assert.deepEqual([own(older).state, /·/.test(own(older).meta)], ['read', false], 'an older own bubble carries the state, not the label');
    spy.set(second, 'read');
    await view.poll();
    assert.equal(own(newest).meta, `${time} · Read`);
    assert.ok(view.t.children.filter((n) => n.className === 'msg').every((n) => n.dataset.state === undefined), 'incoming bubbles carry no state');
  } finally { await f.cleanup(); }
});

test('a multi-chat PREVIEW column never marks its chat read, even when a message arrives in it; activating it does', async () => {
  const f = await multiTranscriptFixture();
  try {
    const spy = instrument(f), view = await loadMultiTranscriptUi(f);
    await view.open(MARA);
    view.toggle();
    const n = view.signals.transcript.length;
    view.add(PRIYA);
    await view.until(() => view.signals.transcript.length > n, 'Priya loaded'); await view.settled('Priya load');
    assert.deepEqual(spy.reads, [chatRef(ids.mara), chatRef(ids.priya)], 'each chat marked when it was the active one');
    // Mara is now a preview column: a message arrives in Mara's chat.
    await f.receive('Unseen in the preview', ids.mara);
    for (let i = 0; i < 2; i++) await view.pollUnchanged();
    assert.equal(spy.reads.filter((r) => r === chatRef(ids.mara)).length, 1, 'no mark for the preview column\'s chat');
    const m = view.signals.transcript.length;
    view.column(MARA).click();
    await view.until(() => view.signals.transcript.length > m, 'Mara handed back'); await view.settled('hand-back');
    assert.equal(spy.reads.at(-1), chatRef(ids.mara), 'explicit activation marks it');
  } finally { await f.cleanup(); }
});
