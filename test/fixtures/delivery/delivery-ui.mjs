// TEST BUILD ONLY (MSGR-12.12-DESKTOP): loads the production delivery status script (src/renderer/delivery.js, verbatim)
// in a vm context with a stubbed bridge and a minimal DOM (getElementById, createElement, replaceChildren), modeled on
// unlink/footer-ui.mjs. Each data-state write snapshots what the region SHOWS (hidden, status text, every row's text), so
// a test measures content, not element presence. Waits are on that signal, bounded and named; timers run only on tick().
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { within } from '../unlink/harness.mjs';

export async function loadDeliveryUi(answer) {
  const source = await readFile(new URL('../../../src/renderer/delivery.js', import.meta.url), 'utf8');
  const log = []; let onRender = () => {};
  const element = (tag, id = null) => ({ tag, id, textContent: '', hidden: false, className: '', children: [],
    replaceChildren(...nodes) { this.children = nodes; } });
  const nodes = { delivery: element('section', 'delivery'), 'delivery-status': element('p', 'delivery-status'), 'delivery-pending': element('ul', 'delivery-pending') };
  nodes.delivery.hidden = true;
  const snapshot = () => ({ state: nodes.delivery.dataset.state, hidden: nodes.delivery.hidden, text: nodes['delivery-status'].textContent,
    rows: nodes['delivery-pending'].children.map((row) => row.textContent) });
  nodes.delivery.dataset = new Proxy({}, { set: (t, k, v) => { t[k] = v; if (k === 'state') { log.push(snapshot()); onRender(); } return true; } });
  const calls = [];
  const invoke = async (channel, payload) => { calls.push({ channel, payload }); return answer(channel, payload, calls.length); };
  const timers = []; let armed = 0, onArm = () => {};
  const setTimeout = (fn, ms) => { timers.push({ fn, ms }); armed++; onArm(); return armed; };
  const document = { getElementById: (id) => nodes[id] ?? null, createElement: (tag) => element(tag) };
  vm.runInNewContext(source, { window: { msgr: Object.freeze({ invoke }) }, document, setTimeout });
  const rendered = (n) => within(new Promise((resolve) => { onRender = () => { if (log.length >= n) resolve(log[n - 1]); }; onRender(); }), `delivery UI render ${n}`);
  const scheduled = (n) => within(new Promise((resolve) => { onArm = () => { if (armed >= n) resolve(); }; onArm(); }), `delivery UI poll ${n} armed`);
  /** Fires every timer pending now (not ones they arm); returns how many ran. */
  const tick = () => { const due = timers.splice(0); for (const t of due) t.fn(); return due.length; };
  return { nodes, log, calls, rendered, scheduled, tick, timers, pending: () => timers.length };
}
