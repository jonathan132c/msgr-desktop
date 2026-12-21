// MSGR-15.15-DESKTOP AC2 through the production UI: src/renderer/call-history.js, verbatim, in a vm context over a minimal DOM shaped like index.html's rail,
// workspace and Calls column (only what the script touches: getElementById, createElement, dataset, attributes, listeners, document events, a controlled timer
// and MutationObserver). The bridge answers from a controlled history (the production dispatcher and history are call-history-capability.test.mjs). This file
// proves PRESENCE and attributes; the MEASURED layout is test/layout/call-history.mjs, re-derived by call-history-layout.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const ref = (c) => c.repeat(32);

class El {
  constructor(tag, id = '') { this.tagName = tag.toUpperCase(); this.id = id; this.children = []; this.dataset = {}; this.attrs = {}; this.listeners = {}; this.hidden = false; this.disabled = false;
    this.className = ''; this.textContent = ''; this.type = ''; this.parentNode = null; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; }
  append(...nodes) { for (const n of nodes) { n.parentNode = this; this.children.push(n); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  click() { for (const fn of this.listeners.click ?? []) fn({ type: 'click', target: this, isTrusted: false }); }
  dispatchEvent(event) { for (const fn of this.listeners[event.type] ?? []) fn(event); return true; }
}

async function ui(answers, { view = 'workspace', rows = [] } = {}) {
  const ids = {}, make = (id, tag = 'div') => (ids[id] = new El(tag, id)), calls = [], opened = [], observers = [], timers = [];
  for (const id of ['rail-calls', 'rail-chats']) make(id, 'button');
  for (const id of ['call-history', 'call-history-rows', 'call-history-empty', 'workspace']) make(id);
  ids['call-history'].hidden = true; ids['call-history-empty'].hidden = true; ids['rail-calls'].disabled = true;
  // chats.js's msgr:avatar answerer on #chat-requests (the ONE avatar rule; here a stand-in that names what it was asked).
  make('chat-requests').addEventListener('msgr:avatar', (e) => { e.detail.initials = `${e.detail.title.slice(0, 1)}*`; e.detail.tint = e.detail.ref.endsWith('a') ? 'green' : ''; });
  const body = new El('body'); body.dataset.view = view;
  const docListeners = {};
  const document = { body, hidden: false, getElementById: (id) => ids[id] ?? null, createElement: (tag) => new El(tag),
    addEventListener: (type, fn) => { (docListeners[type] ??= []).push(fn); },
    dispatchEvent: (event) => { if (event.type === 'msgr:open-message') opened.push(JSON.parse(JSON.stringify(event.detail))); for (const fn of docListeners[event.type] ?? []) fn(event); } };
  const state = { rows, status: answers };
  const bridge = { invoke: async (channel, payload) => { calls.push([channel, payload]); return state.status(channel, payload, state); } };
  const context = vm.createContext({ document, window: { msgr: bridge }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    MutationObserver: class { constructor(fn) { observers.push(fn); } observe() {} }, setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout: (n) => { timers[n - 1] = null; }, Promise, Array, Math, String, Number });
  vm.runInContext(await read('src/renderer/call-history.js'), context);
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

test('MSGR-15.15 AC2c the empty state says "No calls yet"; an unavailable history paints nothing; the Chats rail entry closes the column', async () => {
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
