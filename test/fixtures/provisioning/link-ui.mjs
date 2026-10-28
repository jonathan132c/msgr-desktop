// TEST BUILD ONLY (MSGR-12.6-DESKTOP): loads the production renderer link screen (src/renderer/link.js, verbatim) in a
// vm context with a stubbed bridge, DOM, canvas and timer. Waits are on the screen's own signal (data-state written),
// bounded and named.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const within = (promise, name) => Promise.race([promise,
  new Promise((_r, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), 2000).unref())]);
export const drain = () => new Promise((r) => setImmediate(r));

export async function loadLinkUi(snapshots, { onInvoke = null } = {}) {
  const source = await readFile(new URL('../../../src/renderer/link.js', import.meta.url), 'utf8');
  const states = []; let onRender = () => {};
  const listeners = {};
  const node = (id) => ({ id, textContent: '', hidden: false, disabled: false,
    addEventListener(type, fn) { (listeners[`${id}:${type}`] ??= []).push(fn); } });
  const dataset = new Proxy({}, { set: (t, k, v) => { t[k] = v; if (k === 'state') { states.push(v); onRender(); } return true; } });
  const painted = [];
  const canvas = { ...node('link-qr-code'), width: 0, height: 0,
    getContext: () => ({ fillStyle: '', fillRect(x, y, w, h) { painted.push([this.fillStyle, x, y, w, h]); } }) };
  const nodes = { link: { ...node('link'), dataset }, 'link-qr-code': canvas, 'link-qr-placeholder': node('link-qr-placeholder'),
    'link-status': node('link-status'), 'link-new-code': node('link-new-code') };
  const calls = []; const timers = [];
  const invoke = async (channel, payload) => {
    calls.push({ channel, payload });
    if (onInvoke) return onInvoke(channel, payload);
    return { schemaVersion: 1, ...snapshots[Math.min(calls.length, snapshots.length) - 1] };
  };
  const css = { '--link-qr-light': ' #EEF1EC', '--link-qr-dark': ' #111A00' };
  vm.runInNewContext(source, { window: { msgr: Object.freeze({ invoke }), addEventListener() {} },
    document: { getElementById: (id) => nodes[id] ?? null, documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: (name) => css[name] ?? '' }),
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout() {} });
  const rendered = (n) => within(new Promise((resolve) => { onRender = () => { if (states.length >= n) resolve(); }; onRender(); }), `link UI render ${n}`);
  const click = (id) => { for (const fn of listeners[`${id}:click`] ?? []) fn(); };
  return { nodes, states, calls, timers, rendered, painted, click, listeners };
}
