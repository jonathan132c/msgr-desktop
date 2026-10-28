// TEST BUILD ONLY (MSGR-12.10-DESKTOP): loads the production linked-state footer script (src/renderer/footer.js,
// verbatim) in a vm context with a stubbed bridge and DOM, modeled on settings-ui.mjs. Waits are on the script's own
// signal (data-state written), bounded and named; its timers queue here and run only on tick().
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { within } from './harness.mjs';

export async function loadFooterUi(answer) {
  const source = await readFile(new URL('../../../src/renderer/footer.js', import.meta.url), 'utf8');
  const states = [], log = []; let onRender = () => {};
  const node = (id, hidden = false) => ({ id, textContent: '', hidden });
  const nodes = { 'idle-footer': node('idle-footer', true), 'idle-footer-text': node('idle-footer-text'),
    'idle-banner': node('idle-banner', true), 'idle-banner-text': node('idle-banner-text') };
  // The render log: each data-state write snapshots what the screen shows at that moment.
  const snapshot = () => ({ state: nodes['idle-footer'].dataset.state, footerHidden: nodes['idle-footer'].hidden,
    text: nodes['idle-footer-text'].textContent, warn: nodes['idle-footer'].dataset.warn, bannerHidden: nodes['idle-banner'].hidden,
    banner: nodes['idle-banner-text'].textContent });
  nodes['idle-footer'].dataset = new Proxy({}, {
    set: (t, k, v) => { t[k] = v; if (k === 'state') { states.push(v); log.push(snapshot()); onRender(); } return true; },
    deleteProperty: (t, k) => { delete t[k]; return true; } });
  const calls = [];
  const invoke = async (channel, payload) => { calls.push({ channel, payload }); return answer(channel, calls.length); };
  const timers = []; let armed = 0, onArm = () => {};
  const setTimeout = (fn, ms) => { timers.push({ fn, ms }); armed++; onArm(); return armed; };
  vm.runInNewContext(source, { window: { msgr: Object.freeze({ invoke }) }, document: { getElementById: (id) => nodes[id] ?? null }, setTimeout });
  const rendered = (n) => within(new Promise((resolve) => { onRender = () => { if (states.length >= n) resolve(); }; onRender(); }), `footer UI render ${n}`);
  /** Resolves once the script has armed its n-th poll timer (the poll's own signal). */
  const scheduled = (n) => within(new Promise((resolve) => { onArm = () => { if (armed >= n) resolve(); }; onArm(); }), `footer UI poll ${n} armed`);
  /** Fires every timer pending now (not ones they arm); returns how many ran. */
  const tick = () => { const due = timers.splice(0); for (const t of due) t.fn(); return due.length; };
  return { nodes, states, log, calls, rendered, scheduled, tick, pending: () => timers.length, timers };
}
