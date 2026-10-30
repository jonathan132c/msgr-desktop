// TEST BUILD ONLY (MSGR-12.7-DESKTOP): loads the production Conversations script (src/renderer/sync.js, verbatim) in a vm
// context with a stubbed bridge and a minimal DOM (getElementById, createElement, replaceChildren), modeled on
// delivery/delivery-ui.mjs. Each data-state write snapshots what the region SHOWS (hidden, status text, every row's text
// in order, the settings line), so a test measures the rendered layout, not element presence. Waits are on that signal,
// bounded and named; timers run only on tick().
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { within } from '../unlink/harness.mjs';

export async function loadSyncUi(answer) {
  const source = await readFile(new URL('../../../src/renderer/sync.js', import.meta.url), 'utf8');
  const log = []; let onRender = () => {};
  const element = (tag, id = null) => ({ tag, id, textContent: '', hidden: false, className: '', children: [],
    replaceChildren(...nodes) { this.children = nodes; } });
  const nodes = { sync: element('section', 'sync'), 'sync-status': element('p', 'sync-status'), 'sync-list': element('ul', 'sync-list'),
    'sync-settings': element('p', 'sync-settings') };
  nodes.sync.hidden = true;
  const snapshot = () => ({ state: nodes.sync.dataset.state, hidden: nodes.sync.hidden, text: nodes['sync-status'].textContent,
    rows: nodes['sync-list'].children.map((row) => row.textContent), settings: nodes['sync-settings'].textContent });
  nodes.sync.dataset = new Proxy({}, { set: (t, k, v) => { t[k] = v; if (k === 'state') { log.push(snapshot()); onRender(); } return true; } });
  const calls = [];
  const invoke = async (channel, payload) => { calls.push({ channel, payload: JSON.stringify(payload) }); return answer(channel, payload, calls.length); };
  const timers = []; let armed = 0, onArm = () => {};
  const setTimeout = (fn, ms) => { timers.push({ fn, ms }); armed++; onArm(); return armed; };
  const document = { getElementById: (id) => nodes[id] ?? null, createElement: (tag) => element(tag) };
  vm.runInNewContext(source, { window: { msgr: Object.freeze({ invoke }) }, document, setTimeout });
  const rendered = (n) => within(new Promise((resolve) => { onRender = () => { if (log.length >= n) resolve(log[n - 1]); }; onRender(); }), `sync UI render ${n}`);
  const scheduled = (n) => within(new Promise((resolve) => { onArm = () => { if (armed >= n) resolve(); }; onArm(); }), `sync UI poll ${n} armed`);
  const tick = () => { const due = timers.splice(0); for (const t of due) t.fn(); return due.length; };
  return { nodes, log, calls, rendered, scheduled, tick, timers };
}
