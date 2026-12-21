// MSGR-15.15-DESKTOP AC2 through the production UI: src/renderer/call-history.js, verbatim, in a vm context over a minimal DOM shaped like index.html's rail,
// workspace and Calls column (only what the script touches: getElementById, createElement, dataset, attributes, listeners, document events, a controlled timer
// and MutationObserver). The bridge answers from a controlled history (the production dispatcher and history are call-history-capability.test.mjs). This file
// proves PRESENCE and attributes; a MEASURED layout of the column (test/layout/call-history.mjs) does not exist: a named gap, so MSGR-11.284 N1 proves the
// data-pane attribute plus the static cascade rule, not a box below 640 px.
// MSGR-11.284-DESKTOP: the harness also emulates focus (document.activeElement, focus(), contains(); a focused subtree turning `hidden` drops focus to
// <body>, as Chromium's focus fixup does for display:none), rendering (offsetParent) and, behind `standIn`, search.js's open() and ui.js's row
// selection (pinned to the production sources by the static test). Real-Chromium focus fixup is emulated, not observed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const ref = (c) => c.repeat(32);
const focus = { el: null, body: null };

class El {
  constructor(tag, id = '') { this.tagName = tag.toUpperCase(); this.id = id; this.children = []; this.dataset = {}; this.attrs = {}; this.listeners = {}; this.hidden = false; this.disabled = false;
    this.className = ''; this.textContent = ''; this.type = ''; this.parentNode = null; this.renders = null; }
  get hidden() { return this._hidden; }
  set hidden(v) { this._hidden = v; if (v && focus.el && this.contains(focus.el)) focus.el = focus.body; }
  // Rendered (display not none, all the way up) <=> a non-null offsetParent; `renders` is an element's own rule (a media query, a pane).
  get offsetParent() { return this._hidden || (this.renders && !this.renders()) || (this.parentNode && this.parentNode.offsetParent === null) ? null : {}; }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  focus() { if (this.offsetParent !== null) focus.el = this; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; }
  append(...nodes) { for (const n of nodes) { n.parentNode = this; this.children.push(n); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  click() { for (const fn of this.listeners.click ?? []) fn({ type: 'click', target: this, isTrusted: false }); }
  dispatchEvent(event) { for (const fn of this.listeners[event.type] ?? []) fn(event); return true; }
}

/** options: view, rows; MSGR-11.284: narrow (below 640 px), chats (chatRefs listed in #chat-rows), selected (the chatRef shown in the conversation), standIn (search.js + ui.js). */
async function ui(answers, { view = 'workspace', rows = [], narrow = false, chats = [], selected = null, standIn = false } = {}) {
  const ids = {}, make = (id, tag = 'div') => (ids[id] = new El(tag, id)), calls = [], opened = [], observers = [], timers = [];
  for (const id of ['rail-calls', 'rail-chats', 'conversation-back']) make(id, 'button');
  for (const id of ['call-history', 'call-history-rows', 'call-history-empty', 'call-history-unavailable', 'workspace', 'chat-rows']) make(id);
  ids['call-history'].append(ids['call-history-rows'], ids['call-history-empty'], ids['call-history-unavailable']);
  ids['call-history'].hidden = true; ids['call-history-empty'].hidden = true; ids['call-history-unavailable'].hidden = true; ids['rail-calls'].disabled = true;
  ids.workspace.dataset.pane = 'list';
  ids['conversation-back'].renders = () => narrow;
  ids['chat-rows'].renders = () => ids.workspace.dataset.list !== 'calls' && !(narrow && ids.workspace.dataset.pane === 'conversation');
  for (const c of chats) { const r = new El('div'); r.dataset.ref = ref(c); r.setAttribute('role', 'option'); r.setAttribute('aria-selected', String(c === selected)); ids['chat-rows'].append(r); }
  if (selected !== null) { ids.workspace.dataset.selected = 'true'; ids.workspace.dataset.pane = 'conversation'; }
  // chats.js's msgr:avatar answerer on #chat-requests (the ONE avatar rule; here a stand-in that names what it was asked).
  make('chat-requests').addEventListener('msgr:avatar', (e) => { e.detail.initials = `${e.detail.title.slice(0, 1)}*`; e.detail.tint = e.detail.ref.endsWith('a') ? 'green' : ''; });
  const body = new El('body'); body.dataset.view = view; focus.el = body; focus.body = body;
  const docListeners = {};
  const document = { body, hidden: false, get activeElement() { return focus.el; }, getElementById: (id) => ids[id] ?? null, createElement: (tag) => new El(tag),
    addEventListener: (type, fn) => { (docListeners[type] ??= []).push(fn); },
    dispatchEvent: (event) => { if (event.type === 'msgr:open-message') opened.push(JSON.parse(JSON.stringify(event.detail))); for (const fn of docListeners[event.type] ?? []) fn(event); } };
  const state = { rows, status: answers };
  const bridge = { invoke: async (channel, payload) => { calls.push([channel, payload]); return state.status(channel, payload, state); } };
  const context = vm.createContext({ document, window: { msgr: bridge }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    MutationObserver: class { constructor(fn) { observers.push(fn); } observe() {} }, setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout: (n) => { timers[n - 1] = null; }, Promise, Array, Math, String, Number });
  vm.runInContext(await read('src/renderer/call-history.js'), context);
  // search.js open() + ui.js, as the static test pins them: the chat's row is clicked only when not selected (selection, pane, Back focus when stacked); none listed = nothing.
  if (standIn) document.addEventListener('msgr:open-message', (e) => {
    const chatRow = ids['chat-rows'].children.find((n) => n.dataset.ref === e.detail.chatRef);
    if (!chatRow || chatRow.getAttribute('aria-selected') === 'true') return;
    chatRow.setAttribute('aria-selected', 'true'); ids.workspace.dataset.selected = 'true'; ids.workspace.dataset.pane = 'conversation';
    if (narrow) ids['conversation-back'].focus();
  });
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  return { ids, body, calls, opened, state, flush, setView: (v) => { body.dataset.view = v; for (const fn of observers) fn(); },
    tick: async () => { const fn = timers.splice(0).filter(Boolean)[0]; fn?.(); await flush(); }, hide: (v) => { document.hidden = v; for (const fn of docListeners.visibilitychange ?? []) fn({}); } };
}
const row = (c, title, label, extra = {}) => ({ schemaVersion: 1, found: true, chatRef: ref(c), messageRef: '', title, label, timeLabel: '10:02', outcome: 'completed', direction: 'incoming', video: false, ...extra });
const answer = (rows, revision = 1) => (channel, payload) => (channel === 'callHistory.status' ? { schemaVersion: 1, state: 'ready', count: rows.length, revision }
  : { ...(rows[payload.index] ?? { schemaVersion: 1, found: false }) });

test('MSGR-15.15 AC2c the rail Calls entry is enabled once the workspace shows; it puts the Calls column in the list\'s place and lists the rows', async () => {
  const rows = [row('a', 'Alice Liddell', 'Missed voice call', { outcome: 'missed', messageRef: ref('f') }), row('b', 'Bob Stone', 'Outgoing voice call · 1:02', { direction: 'outgoing' })];
  const v = await ui(answer(rows), { view: 'link' });
  assert.equal(v.ids['rail-calls'].disabled, true, 'disabled while the link screen shows');
  v.setView('workspace');
  assert.equal(v.ids['rail-calls'].disabled, false);
  assert.deepEqual([v.ids['call-history'].hidden, v.ids.workspace.dataset.list], [true, undefined], 'closed until asked');
  v.ids['rail-calls'].click();
  await v.flush();
  assert.deepEqual([v.ids['call-history'].hidden, v.ids.workspace.dataset.list, v.ids['rail-calls'].getAttribute('aria-current'), v.ids['rail-chats'].getAttribute('aria-current')],
    [false, 'calls', 'page', 'false']);
  const shown = v.ids['call-history-rows'].children;
  assert.deepEqual(shown.map((b) => [b.tagName, b.getAttribute('aria-label'), b.dataset.ref, b.dataset.outcome, b.type]),
    [['BUTTON', 'Alice Liddell, Missed voice call, 10:02', ref('a'), 'missed', 'button'], ['BUTTON', 'Bob Stone, Outgoing voice call · 1:02, 10:02', ref('b'), 'completed', 'button']]);
  assert.deepEqual([shown[0].children[0].textContent, shown[0].children[1].children[1].textContent, v.ids['call-history'].dataset.state], ['A*', 'Missed voice call', 'ready']);
  assert.deepEqual(shown.map((b) => b.children[0].className), ['avatar tint-green', 'avatar'], 'the avatar is chats.js\'s, asked over msgr:avatar (review nit)');
  assert.deepEqual(v.calls.map((c) => c[0]), ['callHistory.status', 'callHistory.row', 'callHistory.row']);
});

test('MSGR-15.15 AC2c a click on a row returns to the chat list and opens THAT chat at the missed call\'s system row; a completed call opens the conversation at its newest', async () => {
  const rows = [row('a', 'Alice Liddell', 'Missed voice call', { outcome: 'missed', messageRef: ref('f') }), row('b', 'Bob Stone', 'Incoming voice call · Declined', { outcome: 'declined' })];
  const v = await ui(answer(rows));
  v.ids['rail-calls'].click(); await v.flush();
  v.ids['call-history-rows'].children[0].click();
  assert.deepEqual(v.opened, [{ chatRef: ref('a'), messageRef: ref('f') }]);
  assert.deepEqual([v.ids['call-history'].hidden, v.ids.workspace.dataset.list, v.ids['rail-chats'].getAttribute('aria-current')], [true, undefined, 'page']);
  v.ids['rail-calls'].click(); await v.flush();
  v.ids['call-history-rows'].children[1].click();
  assert.deepEqual(v.opened[1], { chatRef: ref('b'), messageRef: '' });
});

test('MSGR-15.15 AC2c the empty state says "No calls yet"; an unavailable history lists no rows; the Chats rail entry closes the column', async () => {
  const none = await ui(answer([]));
  none.ids['rail-calls'].click(); await none.flush();
  assert.deepEqual([none.ids['call-history'].dataset.state, none.ids['call-history-empty'].hidden, none.ids['call-history-rows'].children.length], ['empty', false, 0]);
  none.ids['rail-chats'].click();
  assert.deepEqual([none.ids['call-history'].hidden, none.ids.workspace.dataset.list], [true, undefined]);
  const off = await ui(() => ({ schemaVersion: 1, state: 'unavailable', count: 0, revision: 0 }));
  off.ids['rail-calls'].click(); await off.flush();
  assert.deepEqual([off.ids['call-history'].dataset.state, off.ids['call-history-empty'].hidden, off.ids['call-history-rows'].children.length], ['unavailable', true, 0]);
});

test('MSGR-15.15 the poll runs only while the column is shown and visible, repaints only when the revision moves, and a refused row is not shown', async () => {
  const rows = [row('a', 'Alice Liddell', 'Missed voice call', { outcome: 'missed' }), { schemaVersion: 1, found: false }, row('b', 'Bob Stone', 'x', { chatRef: 'not-a-ref' })];
  const v = await ui(answer(rows, 5));
  v.ids['rail-calls'].click(); await v.flush();
  assert.equal(v.ids['call-history-rows'].children.length, 1, 'only the valid row');
  const before = v.calls.length;
  await v.tick();
  assert.deepEqual(v.calls.slice(before).map((c) => c[0]), ['callHistory.status'], 'the same revision asks for no row');
  v.hide(true);
  const hiddenAt = v.calls.length;
  await v.tick();
  assert.equal(v.calls.length, hiddenAt, 'nothing is asked while the page is hidden');
  v.ids['rail-chats'].click();
  v.hide(false);
  await v.tick();
  assert.equal(v.calls.length, hiddenAt, 'closed: no poll');
});

test('MSGR-15.15 the shipped files: index.html carries the rail entry, the column, the stylesheet and the script; search.js opens a call\'s conversation; the style values live in ONE file', async () => {
  const html = await read('src/renderer/index.html'), search = await read('src/renderer/search.js'), css = await read('src/renderer/call-history.css'), js = await read('src/renderer/call-history.js');
  for (const needle of ['id="rail-calls"', 'id="call-history"', 'id="call-history-rows"', 'id="call-history-empty"', 'No calls yet', './call-history.css', './call-history.js']) assert.ok(html.includes(needle), needle);
  assert.match(search, /addEventListener\('msgr:open-message'/);
  assert.match(css, /--ch-width: var\(--ws-list-width\)/);
  assert.match(css, /@media \(max-width: 639\.98px\) \{\s*\.call-history \{ flex: 1 1 auto; width: auto; border-right: 0; \}\s*\.workspace\[data-pane="conversation"\] \.call-history \{ display: none; \}/,
    'below 640 px the column stacks as workspace.css\'s chat list does (review nit)');
  assert.doesNotMatch(js, /\.style\.|#[0-9a-fA-F]{3,6}\b|\bpx\b/, 'the script holds no visual value');
  assert.doesNotMatch(js, /console\.|localStorage|fetch\(|innerHTML/, 'no log, storage, network or markup injection');
});

// ---- MSGR-11.284-DESKTOP: the review nits of MSGR-15.15 ------------------------------------------------------------------------------------------------
const callsOf = (...rows) => answer(rows);
const showCalls = async (v) => { v.ids['rail-calls'].click(); await v.flush(); return v.ids['call-history-rows'].children; };

test('MSGR-11.284 N1a on a narrow window with a conversation open, Calls shows the column (pane list), not a column the stylesheet hides', async () => {
  const v = await ui(callsOf(row('a', 'Alice', 'Missed voice call')), { narrow: true, chats: ['a'], selected: 'a' });
  assert.deepEqual([v.ids.workspace.dataset.pane, v.ids.workspace.dataset.selected], ['conversation', 'true'], 'a conversation is open');
  await showCalls(v);
  assert.deepEqual([v.ids.workspace.dataset.pane, v.ids.workspace.dataset.list, v.ids['call-history'].hidden], ['list', 'calls', false]);
  const css = await read('src/renderer/call-history.css');
  assert.match(css, /\.workspace\[data-pane="conversation"\] \.call-history \{ display: none; \}/, 'the narrow rule hides the column only beside a conversation pane');
  assert.doesNotMatch(css, /data-pane="list"\][^{]*\.call-history/, 'and never for the list pane');
});

test('MSGR-11.284 N1b closing Calls restores the conversation pane only while the chat is still selected; from the list it closes back to the list', async () => {
  const kept = await ui(callsOf(row('a', 'Alice', 'x')), { narrow: true, chats: ['a'], selected: 'a' });
  await showCalls(kept);
  kept.ids['rail-chats'].click();
  assert.deepEqual([kept.ids.workspace.dataset.pane, kept.ids.workspace.dataset.list], ['conversation', undefined], 'the Chats entry returns to the open conversation');
  const dropped = await ui(callsOf(row('a', 'Alice', 'x')), { narrow: true, chats: ['a'], selected: 'a' });
  await showCalls(dropped);
  delete dropped.ids.workspace.dataset.selected; dropped.ids.workspace.dataset.pane = 'list'; // ui.js:110, the selection dropped meanwhile
  dropped.ids['rail-chats'].click();
  assert.equal(dropped.ids.workspace.dataset.pane, 'list', 'a conversation that is gone is not reopened');
  const fromList = await ui(callsOf(row('a', 'Alice', 'x')), { narrow: true, chats: ['a'] });
  await showCalls(fromList);
  fromList.ids['rail-chats'].click();
  assert.equal(fromList.ids.workspace.dataset.pane, 'list');
});

test('MSGR-11.284 N1c activating the already-selected chat\'s call row from a narrow window ends on the conversation pane', async () => {
  const v = await ui(callsOf(row('a', 'Alice', 'Missed voice call')), { narrow: true, chats: ['a'], selected: 'a', standIn: true });
  (await showCalls(v))[0].click();
  assert.deepEqual([v.ids.workspace.dataset.pane, v.ids.workspace.dataset.list], ['conversation', undefined]);
});

test('MSGR-11.284 N2a an answered history that is not ready says "Calls could not be loaded." instead of a blank column', async () => {
  for (const status of [{ state: 'unavailable', count: 0, revision: 0 }, { state: 'ready', count: -1, revision: 1 }, { state: 'ready', count: 1.5, revision: 1 }]) {
    const v = await ui(() => ({ schemaVersion: 1, ...status }));
    await showCalls(v);
    assert.deepEqual([v.ids['call-history'].dataset.state, v.ids['call-history-unavailable'].hidden, v.ids['call-history-empty'].hidden, v.ids['call-history-rows'].children.length],
      ['unavailable', false, true, 0], JSON.stringify(status));
  }
});

test('MSGR-11.284 N2b a status call the bridge refuses says the same line', async () => {
  const v = await ui(() => { throw new Error('refused'); });
  await showCalls(v);
  assert.deepEqual([v.ids['call-history'].dataset.state, v.ids['call-history-unavailable'].hidden, v.ids['call-history-empty'].hidden, v.ids['call-history-rows'].children.length],
    ['unavailable', false, true, 0]);
});

test('MSGR-11.284 N2c ready shows rows or "No calls yet" and never the unavailable line; the next poll clears it; a refused row only drops that row', async () => {
  const withRows = await ui(callsOf(row('a', 'Alice', 'x')));
  await showCalls(withRows);
  assert.deepEqual([withRows.ids['call-history-unavailable'].hidden, withRows.ids['call-history-rows'].children.length], [true, 1]);
  const none = await ui(callsOf());
  await showCalls(none);
  assert.deepEqual([none.ids['call-history-unavailable'].hidden, none.ids['call-history-empty'].hidden], [true, false]);
  const v = await ui(() => ({ schemaVersion: 1, state: 'unavailable', count: 0, revision: 0 }));
  await showCalls(v);
  v.state.status = answer([row('a', 'Alice', 'x')], 2);
  await v.tick();
  assert.deepEqual([v.ids['call-history'].dataset.state, v.ids['call-history-unavailable'].hidden, v.ids['call-history-rows'].children.length], ['ready', true, 1], 'recovered');
  const refused = await ui((channel, payload) => (channel === 'callHistory.status' ? { schemaVersion: 1, state: 'ready', count: 2, revision: 1 }
    : (payload.index === 0 ? Promise.reject(new Error('x')) : row('b', 'Bob', 'y'))));
  await showCalls(refused);
  assert.deepEqual([refused.ids['call-history'].dataset.state, refused.ids['call-history-unavailable'].hidden, refused.ids['call-history-rows'].children.length], ['ready', true, 1]);
});

test('MSGR-11.284 N2d the unavailable line is index.html\'s own markup (msgr-ios copy), reusing the empty line\'s class; call-history.js holds no copy', async () => {
  const html = await read('src/renderer/index.html'), js = await read('src/renderer/call-history.js');
  assert.match(html, /<p id="call-history-unavailable" class="call-history-empty" role="status" hidden>Calls could not be loaded\.<\/p>/);
  assert.doesNotMatch(js, /could not be loaded/);
  assert.doesNotMatch(js, /\.style\.|#[0-9a-fA-F]{3,6}\b|\bpx\b|innerHTML/, 'the no-style, no-px, no-innerHTML scans still hold');
});

test('MSGR-11.284 N3a on a wide window activating a row by keyboard moves focus to the opened chat\'s row, not <body>', async () => {
  const v = await ui(callsOf(row('a', 'Alice', 'Missed voice call')), { chats: ['a'], standIn: true });
  const [button] = await showCalls(v);
  button.focus();
  assert.equal(focus.el, button, 'the row button holds focus');
  button.click();
  assert.equal(focus.el, v.ids['chat-rows'].children[0], 'focus lands on the chat\'s selected row');
  assert.equal(v.ids['chat-rows'].children[0].getAttribute('aria-selected'), 'true');
});

test('MSGR-11.284 N3b on a narrow window ui.js moves focus to Back and activate() leaves it there', async () => {
  const v = await ui(callsOf(row('a', 'Alice', 'x')), { narrow: true, chats: ['a'], standIn: true });
  const [button] = await showCalls(v);
  button.focus(); button.click();
  assert.equal(focus.el, v.ids['conversation-back']);
});

test('MSGR-11.284 N3c on a narrow window an already-selected chat has no rendered row: focus goes to Back', async () => {
  const v = await ui(callsOf(row('a', 'Alice', 'x')), { narrow: true, chats: ['a'], selected: 'a', standIn: true });
  const [button] = await showCalls(v);
  button.focus(); button.click();
  assert.equal(focus.el, v.ids['conversation-back']);
});

test('MSGR-11.284 N3d focus that was not in the column (a pointer activation) is not moved', async () => {
  const v = await ui(callsOf(row('a', 'Alice', 'x')), { chats: ['a'], standIn: true });
  const [button] = await showCalls(v);
  v.ids['rail-calls'].focus();
  button.click();
  assert.equal(focus.el, v.ids['rail-calls']);
});

test('MSGR-11.284 N3e when the chat is not listed, focus goes to the Chats entry', async () => {
  const v = await ui(callsOf(row('a', 'Alice', 'x')), { chats: ['b'], standIn: true });
  const [button] = await showCalls(v);
  button.focus(); button.click();
  assert.equal(focus.el, v.ids['rail-chats']);
});

test('MSGR-11.284 N3f the stand-in matches production: search.js clicks only an unselected row before it awaits; ui.js sets the conversation pane then focuses Back when stacked', async () => {
  const search = await read('src/renderer/search.js'), ui_ = await read('src/renderer/ui.js');
  assert.match(search, /const open = async \(r\) => \{[\s\S]*?if \(row\.getAttribute\('aria-selected'\) !== 'true'\)[\s\S]*?row\.click\(\)[\s\S]*?await show/);
  assert.match(ui_, /workspace\.dataset\.pane = 'conversation';\s*if \(stacked\.matches\) back\.focus\(\);/);
});

test('MSGR-11.284 N4 the markup comment names the real channels', async () => {
  const html = await read('src/renderer/index.html');
  assert.ok(html.includes('callHistory.status / callHistory.row'));
  assert.ok(!html.includes('call.history'), 'no "call.history" / "call.historyRow"');
});
