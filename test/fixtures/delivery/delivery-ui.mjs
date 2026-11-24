// TEST BUILD ONLY (MSGR-12.12-DESKTOP): loads the production delivery status script (src/renderer/delivery.js, verbatim)
// in a vm context with a stubbed bridge and a minimal DOM (getElementById, createElement, replaceChildren), modeled on
// unlink/footer-ui.mjs. Each data-state write snapshots what the region SHOWS (hidden, status text, every row's text and,
// MSGR-16.13-DESKTOP, the update prompt: hidden, text, offered version, release notes, whether Install is shown), so a test
// measures content, not element presence. Waits are on that signal, bounded and named; timers run only on tick().
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { within } from '../unlink/harness.mjs';

/** What the prompt shows while the region is not incompatible (the markup's hidden default). */
export const noPrompt = Object.freeze({ hidden: true, text: '', version: '', notes: '', installHidden: true });

export async function loadDeliveryUi(answer) {
  const source = await readFile(new URL('../../../src/renderer/delivery.js', import.meta.url), 'utf8');
  // MSGR-11.67-DESKTOP: the shared offer rules load first, as index.html orders them.
  const offer = await readFile(new URL('../../../src/renderer/update-offer.js', import.meta.url), 'utf8');
  const log = []; let onRender = () => {};
  const element = (tag, id = null) => ({ tag, id, textContent: '', hidden: false, disabled: false, className: '', children: [], listeners: {},
    replaceChildren(...nodes) { this.children = nodes; }, addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); } });
  const nodes = { delivery: element('section', 'delivery'), 'delivery-status': element('p', 'delivery-status'), 'delivery-pending': element('ul', 'delivery-pending'),
    'delivery-update': element('div', 'delivery-update'), 'delivery-update-text': element('p', 'delivery-update-text'),
    'delivery-update-version': element('p', 'delivery-update-version'), 'delivery-update-notes': element('p', 'delivery-update-notes'),
    'delivery-update-install': element('button', 'delivery-update-install') };
  nodes.delivery.hidden = true; nodes['delivery-update'].hidden = true; nodes['delivery-update-install'].hidden = true;
  const prompt = () => ({ hidden: nodes['delivery-update'].hidden, text: nodes['delivery-update-text'].textContent,
    version: nodes['delivery-update-version'].textContent, notes: nodes['delivery-update-notes'].textContent, installHidden: nodes['delivery-update-install'].hidden });
  const snapshot = () => ({ state: nodes.delivery.dataset.state, hidden: nodes.delivery.hidden, text: nodes['delivery-status'].textContent,
    rows: nodes['delivery-pending'].children.map((row) => row.textContent), prompt: prompt() });
  nodes.delivery.dataset = new Proxy({}, { set: (t, k, v) => { t[k] = v; if (k === 'state') { log.push(snapshot()); onRender(); } return true; } });
  const calls = [];
  const invoke = async (channel, payload) => { calls.push({ channel, payload }); return answer(channel, payload, calls.length); };
  const timers = []; let armed = 0, onArm = () => {};
  const setTimeout = (fn, ms) => { timers.push({ fn, ms }); armed++; onArm(); return armed; };
  const document = { getElementById: (id) => nodes[id] ?? null, createElement: (tag) => element(tag) };
  const context = vm.createContext({ window: { msgr: Object.freeze({ invoke }) }, document, setTimeout });
  vm.runInContext(offer, context); vm.runInContext(source, context);
  const rendered = (n) => within(new Promise((resolve) => { onRender = () => { if (log.length >= n) resolve(log[n - 1]); }; onRender(); }), `delivery UI render ${n}`);
  const scheduled = (n) => within(new Promise((resolve) => { onArm = () => { if (armed >= n) resolve(); }; onArm(); }), `delivery UI poll ${n} armed`);
  /** Fires every timer pending now (not ones they arm); returns how many ran. */
  const tick = () => { const due = timers.splice(0); for (const t of due) t.fn(); return due.length; };
  /** A user click on a node (only listeners the script registered run). */
  const click = (id) => { for (const fn of nodes[id].listeners.click ?? []) fn({ type: 'click' }); };
  return { nodes, log, calls, rendered, scheduled, tick, click, timers, pending: () => timers.length };
}
