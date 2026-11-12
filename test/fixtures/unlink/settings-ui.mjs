// TEST BUILD ONLY (MSGR-12.9-DESKTOP): loads the production Settings > Linked devices script (src/renderer/settings.js,
// verbatim) in a vm context with a stubbed bridge and DOM. Waits are on the screen's own signal (data-state written),
// bounded and named.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { within } from './harness.mjs';

export const drain = () => new Promise((r) => setImmediate(r));

export async function loadSettingsUi(answer) {
  const source = await readFile(new URL('../../../src/renderer/settings.js', import.meta.url), 'utf8');
  const states = []; let onRender = () => {};
  const listeners = {}, focused = [];
  const node = (id, hidden = false) => ({ id, textContent: '', hidden, disabled: false, focus: () => focused.push(id),
    addEventListener(type, fn) { (listeners[`${id}:${type}`] ??= []).push(fn); } });
  const dataset = new Proxy({}, { set: (t, k, v) => { t[k] = v; if (k === 'state') { states.push(v); onRender(); } return true; } });
  // The markup's initial attributes: the This computer row (MSGR-11.60-DESKTOP), the open button and the dialog start hidden.
  const nodes = { devices: { ...node('devices'), dataset }, 'devices-row': node('devices-row', true),
    'devices-name': node('devices-name'), 'devices-status': node('devices-status'),
    'unlink-open': node('unlink-open', true), 'unlink-dialog': node('unlink-dialog', true), 'unlink-cancel': node('unlink-cancel'),
    'unlink-confirm': node('unlink-confirm') };
  const calls = [];
  const invoke = async (channel, payload) => { calls.push({ channel, payload }); return answer(channel, calls.length); };
  // Controlled time: the script's timers only queue here, and run only when the test calls tick(); no wall-clock wait.
  const timers = [];
  const setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  vm.runInNewContext(source, { window: { msgr: Object.freeze({ invoke }) }, document: { getElementById: (id) => nodes[id] ?? null }, setTimeout });
  const rendered = (n) => within(new Promise((resolve) => { onRender = () => { if (states.length >= n) resolve(); }; onRender(); }), `settings UI render ${n}`);
  const fire = (id, type, event = {}) => { for (const fn of listeners[`${id}:${type}`] ?? []) fn(event); };
  /** Fires every timer pending now (not ones they arm); returns how many ran. */
  const tick = () => { const due = timers.splice(0); for (const t of due) t.fn(); return due.length; };
  return { nodes, states, calls, focused, rendered, click: (id) => fire(id, 'click'), fire, tick, pending: () => timers.length, timers };
}
