// TEST BUILD ONLY (MSGR-12.13-DESKTOP): the launch window's routing and the onboarding steps through the PRODUCTION
// renderer scripts (src/renderer/sync.js, onboarding.js and ui.js, verbatim, in that page order) in a vm context whose bridge
// is the production dispatcher (security.ts dispatchCapability) over the production sync and onboarding boundaries, composed
// over a real encrypted store the production initial sync applied (fixtures/sync/harness.mjs). FAKES: the DOM, the timers
// (they run only on tick()) and, behind the onboarding service, the username client (`usernameStub`: the server's
// availability answer stubbed both ways). The #onboarding section is built from the PRODUCTION index.html markup (its tags,
// ids, hidden/disabled attributes and text), so a step's controls are the shipped ones; the surrounding workspace is the
// minimal shape fixtures/workspace/workspace-ui.mjs models. Visibility is MEASURED as the element and every ancestor not
// hidden. Every wait is on the DOM's own writes (a predicate re-checked on each one), bounded and named; nothing sleeps.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { onboardingBoundary } from '../../../dist/main/onboarding-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { syncBoundary } from '../../../dist/main/sync-boundary.js';
import { within } from '../unlink/harness.mjs';

export const entry = 'file:///app/dist/renderer/index.html';
const source = (file) => readFile(new URL(`../../../src/renderer/${file}`, import.meta.url), 'utf8');
export const indexHtml = () => source('index.html');

/**
 * The username client behind the onboarding service: `taken` names are unavailable; `hold` parks reserve answers until
 * released; `offline` (initialized from the option, read at each answer, so a test can bring the server back) answers offline.
 */
export function usernameStub({ taken = [], offline = false } = {}) {
  const calls = [], parked = [], parkWaiters = [];
  let tokens = 0;
  const stub = { calls, parked, hold: false, offline, confirmAnswer: 'confirmed',
    /** Resolves once `n` reserve answers are parked (the signal that a held check reached the server edge). */
    waitParked: (n, name) => within(new Promise((resolve) => { if (parked.length >= n) resolve(); else parkWaiters.push({ n, resolve }); }), name),
    reserve(nickname) {
      calls.push({ op: 'reserve', nickname });
      const answer = stub.offline ? { kind: 'offline' } : taken.includes(nickname) ? { kind: 'unavailable' }
        : { kind: 'reserved', username: `${nickname}.42`, token: `token-${++tokens}` };
      if (!stub.hold) return Promise.resolve(answer);
      return new Promise((resolve) => {
        parked.push({ nickname, release: () => resolve(answer) });
        for (const w of [...parkWaiters]) if (parked.length >= w.n) { parkWaiters.splice(parkWaiters.indexOf(w), 1); w.resolve(); }
      });
    },
    confirm(token) { calls.push({ op: 'confirm', token }); return Promise.resolve(stub.confirmAnswer); } };
  return stub;
}

const voids = new Set(['input', 'br', 'img', 'meta', 'link']);
const attrsOf = (text) => Object.fromEntries([...text.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], m[2] ?? '']));

/** Loads the scripts over `sync()` (an InitialSync) and `onboarding()` (the production service). */
export async function loadOnboardingUi({ sync, onboarding }) {
  const scripts = await Promise.all(['sync.js', 'onboarding.js', 'ui.js'].map(source));
  const html = await indexHtml();
  const byId = new Map(), observers = [], waiters = [], log = [];
  let focused = null;
  const changed = () => { for (const w of [...waiters]) if (w.ready()) { waiters.splice(waiters.indexOf(w), 1); w.resolve(); } };
  const notify = (node, attributeName) => { for (const o of observers) if (o.target === node && o.filter.includes(attributeName)) o.fn([{ attributeName }]); changed(); };
  const element = (tag, id = null, attrs = {}) => {
    const state = { hidden: 'hidden' in attrs, disabled: 'disabled' in attrs, text: '', value: '' };
    const node = { tagName: tag, id, attrs: { ...attrs }, className: attrs.class ?? '', children: [], parentNode: null, listeners: {},
      dataset: new Proxy({}, {
        set: (t, k, v) => { const was = t[k]; t[k] = String(v); if (was !== t[k] && typeof k === 'string') notify(node, `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`); return true; },
        deleteProperty: (t, k) => { const had = k in t; delete t[k]; if (had && typeof k === 'string') notify(node, `data-${k}`); return true; } }),
      get hidden() { return state.hidden; }, set hidden(v) { if (state.hidden !== Boolean(v)) { state.hidden = Boolean(v); notify(node, 'hidden'); } },
      get disabled() { return state.disabled; }, set disabled(v) { if (state.disabled !== Boolean(v)) { state.disabled = Boolean(v); changed(); } },
      get textContent() { return state.text; }, set textContent(v) { state.text = String(v); changed(); },
      get value() { return state.value; }, set value(v) { state.value = String(v); },
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      appendChild(child) { detach(child); child.parentNode = this; this.children.push(child); return child; },
      insertBefore(child, ref) { if (ref === child) ref = child.nextSibling; detach(child); const at = ref === null ? this.children.length : this.children.indexOf(ref);
        this.children.splice(at < 0 ? this.children.length : at, 0, child); child.parentNode = this; return child; },
      replaceChildren(...kids) { for (const k of [...this.children]) detach(k); for (const k of kids) this.appendChild(k); changed(); },
      get nextSibling() { const s = this.parentNode?.children; return s ? s[s.indexOf(this) + 1] ?? null : null; },
      closest() { return null; },
      focus() { focused = this; },
      dispatch(type) { const event = { type, target: this, isTrusted: true }; for (let e = this; e; e = e.parentNode) for (const fn of e.listeners[type] ?? []) fn(event); } };
    if (id !== null) byId.set(id, node);
    return node;
  };
  const detach = (child) => { if (child.parentNode) child.parentNode.children.splice(child.parentNode.children.indexOf(child), 1); child.parentNode = null; };
  const tree = (parent, ...kids) => { for (const k of kids) parent.appendChild(k); return parent; };
  const ids = (...list) => list.map((id) => element('div', id));

  const root = element('html'), body = element('body'); body.dataset.view = 'link'; tree(root, body);
  const rail = tree(element('nav', 'rail'), ...ids('rail-chats', 'rail-calls', 'rail-stories', 'rail-theme', 'rail-settings'));
  const workspace = element('div', 'workspace');
  tree(workspace, tree(element('aside', 'chat-list'), ...ids('ws-banner-slot', 'ws-sync-slot', 'chat-rows', 'ws-delivery-slot', 'ws-footer-slot')),
    tree(element('section', 'conversation'), ...ids('conversation-back', 'conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line',
      'conversation-timer', 'conversation-call', 'details-toggle', 'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field')),
    tree(element('aside', 'details'), ...ids('details-title', 'details-close')));
  // The PRODUCTION #onboarding section, tag by tag.
  const start = html.indexOf('<section id="onboarding"'), end = html.indexOf('</section>\n<main class="link-page">');
  if (start < 0 || end < 0) throw new Error('index.html has no #onboarding section before the link page');
  const stack = [];
  let onboardingNode = null;
  for (const m of html.slice(start, end + '</section>'.length).matchAll(/<(\/?)([a-z0-9]+)([^>]*)>([^<]*)/g)) {
    const [, closing, tag, rest, text] = m;
    if (closing) { stack.pop(); } else {
      const attrs = attrsOf(rest);
      const node = element(tag, attrs.id ?? null, attrs);
      if (stack.length) stack[stack.length - 1].appendChild(node); else onboardingNode = node;
      if (!voids.has(tag)) stack.push(node);
    }
    const top = stack[stack.length - 1];
    if (top && text.trim() !== '' && top.children.length === 0 && !closing) top.textContent = text.trim();
  }
  const region = tree(element('section', 'sync', { hidden: '' }), ...ids('sync-status', 'sync-list', 'sync-settings'));
  const page = tree(element('main', 'link-page'), ...ids('idle-banner', 'link-layout', 'delivery'), region, ...ids('update', 'idle-footer'));
  for (const id of ['idle-banner', 'delivery', 'idle-footer']) byId.get(id).hidden = true;
  tree(body, tree(element('div'), rail, workspace, onboardingNode, page));

  const window = { matchMedia: () => ({ matches: true, addEventListener() {} }) };
  class MutationObserver { constructor(fn) { this.fn = fn; } observe(target, options) { observers.push({ target, filter: options.attributeFilter ?? [], fn: this.fn }); } }
  const timers = [];
  // Arming a timer is a signal too (`until(() => scheduled() > 0)`: the next poll is due), so a wait never guesses a turn.
  const setTimeout = (fn, ms) => { const t = { fn, ms, done: false }; timers.push(t); changed(); return timers.length; };
  const clearTimeout = (handle) => { const t = timers[handle - 1]; if (t) t.done = true; };
  const handlers = { ...syncBoundary(sync), ...onboardingBoundary(onboarding) };
  const calls = [], inflight = new Set();
  // The preload's structured clone, then the production dispatcher; a refusal rejects as ipcRenderer.invoke would.
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: JSON.stringify(payload) });
    const answer = (async () => structuredClone(await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) })))();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  window.msgr = Object.freeze({ invoke });
  const document = { body, documentElement: root, getElementById: (id) => byId.get(id) ?? null, createElement: (tag) => element(tag),
    createComment: (text) => element('#comment', null, { text }) };
  const context = vm.createContext({ window, document, MutationObserver, setTimeout, clearTimeout });
  for (const script of scripts) vm.runInContext(script, context);

  const by = (id) => byId.get(id);
  /** Measured visibility: the node and every ancestor up to <body> are not hidden. */
  const visible = (node) => { for (let e = node; e && e !== body; e = e.parentNode) if (e.hidden) return false; return true; };
  // Every DOM write is also recorded as what the window SHOWS, so a test can assert on the whole flow ("never shown").
  const snapshot = () => ({ view: body.dataset.view, onboarding: visible(by('onboarding')) && body.dataset.view === 'onboarding' });
  waiters.push({ ready: () => { log.push(snapshot()); return false; }, resolve() {} });
  log.push(snapshot());
  const until = (ready, name, ms = 20000) => within(new Promise((resolve) => { if (ready()) resolve(); else waiters.push({ ready, resolve }); }), name, ms);
  /** Runs every due timer once (the polls and the username debounce); returns how many ran. */
  const tick = () => { const due = timers.filter((t) => !t.done); for (const t of due) { t.done = true; t.fn(); } return due.length; };
  /**
   * Resolves once every bridge call has been answered AND the scripts' handlers ran (a macrotask turn after the last
   * answer, so their promise reactions are done); calls those handlers start are awaited too. Bounded and named.
   */
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  /** Poll rounds (tick + idle) until `ready` holds; at most `rounds`, then fails with the name. */
  const settle = async (ready, name, rounds = 8) => {
    for (let i = 0; i < rounds && !ready(); i++) { await idle(`${name} (round ${i})`); if (!ready()) tick(); }
    await idle(name);
    if (!ready()) throw new Error(`not reached after ${rounds} poll rounds: ${name}`);
  };
  const type = (text) => { const field = by('onboarding-name'); field.value = text; field.dispatch('input'); };
  /** A trusted click; a disabled button gets none, as in a browser. */
  const click = (id) => { const node = by(id); if (!node.disabled) node.dispatch('click'); };
  /** Timers armed and not yet run (the poll's next round, the username debounce). */
  const scheduled = () => timers.filter((t) => !t.done).length;
  return { by, body, visible, until, tick, idle, settle, type, click, calls, log, scheduled, focused: () => focused,
    shown: (id) => visible(by(id)) && (id !== 'onboarding' || body.dataset.view === 'onboarding') };
}
