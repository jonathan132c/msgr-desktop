// TEST BUILD ONLY (MSGR-16.4-DESKTOP): Settings > Username through the PRODUCTION renderer script (src/renderer/username.js,
// verbatim) in a vm context whose bridge is the production dispatcher (security.ts dispatchCapability) over the production
// username boundary and service (fixtures/username/state.mjs: real encrypted store, production clients over the relay fake).
// The #username section is built from the PRODUCTION index.html markup (tags, ids, hidden/disabled attributes and text).
// FAKES: the DOM (a canvas records its painted modules; body[data-view] as ui.js writes it, moved by setView() with a
// MutationObserver fake notified on each move), the timers (run only on tick()), and the screen-reader model: every
// TEXT change of the always-present #username-live region is one announcement. Visibility is MEASURED as the element and
// every ancestor not hidden. Clicks are trusted unless `untrusted` (a script-made click). Every wait is bounded and named.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { within } from '../unlink/harness.mjs';
import { entry } from './state.mjs';

const source = (file) => readFile(new URL(`../../../src/renderer/${file}`, import.meta.url), 'utf8');
const voids = new Set(['input', 'br', 'img', 'meta', 'link']);
const attrsOf = (text) => Object.fromEntries([...text.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], m[2] ?? '']));

export async function loadUsernameUi(handlers, { view = 'settings' } = {}) {
  const [script, html] = await Promise.all([source('username.js'), source('index.html')]);
  const byId = new Map(), announced = [], calls = [], inflight = new Set();
  const element = (tag, id = null, attrs = {}) => {
    const state = { hidden: 'hidden' in attrs, disabled: 'disabled' in attrs, text: '', value: attrs.value ?? '' };
    const node = { tagName: tag, id, attrs: { ...attrs }, className: attrs.class ?? '', children: [], parentNode: null, listeners: {}, dataset: {}, width: 0, height: 0, painted: 0,
      get hidden() { return state.hidden; }, set hidden(v) { state.hidden = Boolean(v); },
      get disabled() { return state.disabled; }, set disabled(v) { state.disabled = Boolean(v); },
      get textContent() { return state.text; }, set textContent(v) { const was = state.text; state.text = String(v); if (id === 'username-live' && was !== state.text && state.text !== '') announced.push(state.text); },
      get value() { return state.value; }, set value(v) { state.value = String(v); },
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      getContext() { return { fillStyle: '', fillRect: () => { node.painted++; } }; },
      dispatch(type, isTrusted = true) { const event = { type, target: this, isTrusted }; for (let e = this; e; e = e.parentNode) for (const fn of e.listeners[type] ?? []) fn(event); } };
    if (id !== null) byId.set(id, node);
    return node;
  };
  const start = html.indexOf('<section id="username"'), end = html.indexOf('</section>', start);
  if (start < 0 || end < 0) throw new Error('index.html has no #username section');
  const stack = [];
  let root = null;
  for (const m of html.slice(start, end + '</section>'.length).matchAll(/<(\/?)([a-z0-9]+)([^>]*)>([^<]*)/g)) {
    const [, closing, tag, rest, text] = m;
    if (closing) stack.pop();
    else {
      const attrs = attrsOf(rest), node = element(tag, attrs.id ?? null, attrs);
      if (stack.length) stack[stack.length - 1].appendChild(node); else root = node;
      if (!voids.has(tag)) stack.push(node);
    }
    const top = stack[stack.length - 1];
    if (top && text.trim() !== '' && !closing) top.textContent = text.trim();
  }
  // ui.js's body[data-view]: Settings unless the test moves it (view()); the observer fake runs on each data-view write.
  const body = element('body'); body.appendChild(root); body.dataset.view = view;
  const observers = [];
  class MutationObserver { constructor(fn) { this.fn = fn; } observe(target, options) { observers.push({ fn: this.fn, target, options }); } }
  const timers = [];
  const setTimeout = (fn, ms) => { timers.push({ fn, ms, done: false }); return timers.length; };
  const clearTimeout = (handle) => { const t = timers[handle - 1]; if (t) t.done = true; };
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = (async () => structuredClone(await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) })))();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  const docListeners = {};
  const document = { hidden: false, body, documentElement: body, getElementById: (id) => byId.get(id) ?? null, addEventListener: (type, fn) => { (docListeners[type] ??= []).push(fn); } };
  const context = vm.createContext({ window: { msgr: Object.freeze({ invoke }) }, document, setTimeout, clearTimeout, MutationObserver });
  vm.runInContext(script, context);

  const by = (id) => byId.get(id);
  const visible = (node) => { for (let e = node; e; e = e.parentNode) if (e.hidden) return false; return true; };
  /** Every bridge call answered and the script's reactions run (a macrotask turn after the last answer). Bounded and named. */
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  /** Runs every due timer once (the poll and the check debounce). */
  const tick = () => { const due = timers.filter((t) => !t.done); for (const t of due) { t.done = true; t.fn(); } return due.length; };
  const type = (text) => { const field = by('username-input'); field.value = text; field.dispatch('input'); };
  const click = (id, { untrusted = false } = {}) => { const node = by(id); if (!node.disabled) node.dispatch('click', !untrusted); };
  const used = (channel) => calls.filter((c) => c.channel === channel);
  /** Moves body[data-view] as ui.js does, notifying the observers that watch data-view. */
  const setView = (next) => {
    body.dataset.view = next;
    for (const o of observers) if (o.target === body && o.options?.attributeFilter?.includes('data-view')) o.fn([{ type: 'attributes', attributeName: 'data-view' }]);
  };
  /** Timers armed and not yet run (the poll and the check debounce). */
  const pending = () => timers.filter((t) => !t.done).length;
  return { by, visible, idle, tick, type, click, calls, used, announced, timers, setView, pending };
}
