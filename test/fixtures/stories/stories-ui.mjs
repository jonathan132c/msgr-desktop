// TEST BUILD ONLY (MSGR-23.4-DESKTOP): the Stories rail entry, column and Privacy switch through the PRODUCTION renderer scripts,
// run verbatim in a vm context over fixtures/settings/dom.mjs: the shipped index.html's rail, #stories column and settings page
// (<main class="link-page">: #sync, #settings-nav, #privacy), and the shipped src/renderer/ui.js, settings-nav.js and stories.js.
// The bridge is the production dispatcher (security.ts dispatchCapability) over the production stories-boundary.ts and
// stories.ts, composed over an in-memory store holding the sealed record's exact production format (the main-process suite,
// test/stories.test.mjs, proves accept() writes that format from real envelopes) and the controlled clock.
// FAKES: the store's sealing and write failures, the clock, optional title overrides and timers:
// stories.js's one-second poll runs only on tick(); the service's armed expiry timers run only on advance(), which awaits
// its own settled() signal (fixtures/stories/state.mjs). A supplied snapshot is seeded through sync.ts mergeSnapshot(), so
// names resolve through production syncedTitles()/readApplied(); titles can override that port for isolated cases.
// Every bridge call is recorded; every wait is bounded and named.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { storyLifetimeMs } from '../../../dist/main/stories.js';
import { storiesBoundary } from '../../../dist/main/stories-boundary.js';
import { createDom } from '../settings/dom.mjs';
import { entry, within } from '../settings/settings-ui.mjs';
import { storyState } from './state.mjs';

const repo = new URL('../../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');

/** One stored story as stories.ts writes it (a text story received when posted, expiring 24 h after). */
export const storedStory = ({ authorAci, timestamp, groupId = null, viewed = false }) => ({ authorAci, timestamp, groupId,
  text: { body: 'quartz-story-canary', background: '#3E6B14', font: 'display' }, attachment: null, caption: null, link: null,
  receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed });

/**
 * seed: stored stories; snapshot: a closed phone-synced initial state; now: the clock;
 * titles: optional {direct: Map(aci -> name), groups: Map(groupId -> name)} override (absent = production syncedTitles);
 * bridge: true (the production dispatcher) | false (no window.msgr).
 */
export async function loadStoriesUi({ seed = [], snapshot, titles, members, now = 1_800_000_000_000, bridge = true, intercept, viewerHandlers, reduced = false } = {}) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  const rail = dom.parse(html, '<nav id="rail"', 'nav'), column = dom.parse(html, '<section id="stories"', 'section'), main = dom.parse(html, '<main class="link-page">', 'main');
  const live = dom.parse(html, '<p id="stories-live"', 'p');
  const stage = dom.byId.get('story-viewer-stage');
  if (stage) {
    stage.style = { setProperty(name, value) { this[name] = value; } };
    stage.getBoundingClientRect = () => ({ left: 100, width: 400 });
    const canvas = dom.byId.get('story-viewer-canvas');
    canvas.frames = [];
    canvas.getContext = () => ({ putImageData: ({ data, width, height }) => canvas.frames.push({ data: [...data], width, height }) });
    const player = dom.byId.get('story-viewer-player');
    const hidden = Object.getOwnPropertyDescriptor(player, 'hidden');
    Object.defineProperty(player, 'hidden', { ...hidden, set(value) {
      hidden.set.call(this, value);
      if (value && this.contains(dom.document.activeElement)) dom.body.focus();
    } });
  }
  const viewer = dom.byId.get('story-viewer');
  if (viewer) viewer.dispatchEvent = (event) => { for (const fn of viewer.listeners[event.type] ?? []) fn(event); };
  // ui.js needs the workspace's own controls to start; the workspace itself is another suite's (fixtures/workspace/).
  const workspace = dom.element('div', { id: 'workspace' });
  for (const id of ['chat-rows', 'conversation-back', 'details-toggle', 'details-close']) workspace.appendChild(dom.element('div', { id }));
  const chatRows = dom.byId.get('chat-rows');
  chatRows.dispatchEvent = (event) => { for (const fn of chatRows.listeners[event.type] ?? []) fn(event); };
  for (const id of ['conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line', 'conversation-timer',
    'conversation-call', 'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field', 'details-title']) {
    workspace.appendChild(dom.element('div', { id }));
  }
  const addChat = (ref, title) => {
    const row = dom.element('button', { role: 'option', 'data-ref': ref, 'data-title': title, 'aria-selected': 'false' });
    row.closest = (selector) => selector === '[role="option"]' ? row : null;
    dom.byId.get('chat-rows').appendChild(row);
    return row;
  };
  for (const node of [rail, workspace, column, live, main]) dom.body.appendChild(node);
  dom.body.dataset.view = 'link';

  const { clock, store, stories, advance, failPut, writes } = storyState({ seed, now, titles, members, snapshot });
  const windowListeners = new Map();
  const revokePixels = () => windowListeners.get('msgr:story-pixels-revoked')?.();
  let elapsed = 0;
  const playbackNow = () => elapsed;
  const handlers = Object.freeze({ ...storiesBoundary(() => stories), ...viewerHandlers?.(stories, revokePixels, playbackNow) });
  const calls = [], inflight = new Set();
  const invoke = (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = (async () => {
      if (intercept) await intercept(channel, payload);
      return structuredClone(await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) }));
    })();
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  // The renderer's timers: armed by the scripts, run only by tick().
  const timers = [];
  const setTimeoutFake = (fn, ms = 0) => { const t = { fn, at: elapsed + ms, cancelled: false }; timers.push(t); return t; };
  const clearTimeoutFake = (t) => { if (t) t.cancelled = true; };
  const motion = Object.assign(new EventTarget(), { matches: reduced });
  const setReducedMotion = (matches) => {
    if (matches === motion.matches) return;
    motion.matches = matches;
    motion.dispatchEvent(new Event('change'));
  };
  const window = { matchMedia: (query) => query === '(prefers-reduced-motion: reduce)' ? motion : { matches: false, addEventListener: () => {} },
    addEventListener: (type, listener) => windowListeners.set(type, listener) };
  if (bridge) window.msgr = Object.freeze({ invoke });
  const context = vm.createContext({ window, document: dom.document, MutationObserver: dom.MutationObserver,
    setTimeout: setTimeoutFake, clearTimeout: clearTimeoutFake, performance: { now: playbackNow }, Promise,
    // The pinned Chromium exposes this typed-array API. Node 22's VM needs a bulk decoder.
    Uint8Array: Uint8Array.fromBase64 ? Uint8Array : class extends Uint8Array {
      static fromBase64(value) { return Buffer.from(value, 'base64'); }
    },
    CustomEvent: class { constructor(type, { detail } = {}) { this.type = type; this.detail = detail; } },
    ImageData: class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } } });
  const scripts = ['ui.js', 'settings-nav.js', ...(viewerHandlers && html.includes('src="./stories-viewer.js"') ? ['stories-viewer.js'] : []), 'stories.js'];
  for (const script of scripts) vm.runInContext(await read(`src/renderer/${script}`), context, { filename: script });

  const by = (id) => dom.byId.get(id) ?? null;
  /** Every bridge call answered, every observer delivered and the scripts' reactions run. Bounded and named. */
  const idle = (name) => within((async () => {
    for (;;) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
      if (inflight.size === 0) return;
    }
  })(), name);
  /** Runs every armed renderer timer once (stories.js's poll), then waits for idle. */
  const tick = async (name = 'poll') => { const due = timers.splice(0).filter((t) => !t.cancelled); for (const t of due) t.fn(); await idle(name); return due.length; };
  const runFor = async (ms) => {
    const end = elapsed + ms;
    for (;;) {
      const due = timers.filter((t) => !t.cancelled && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      elapsed = due.at; due.cancelled = true; due.fn();
      await idle('viewer clock effect');
    }
    elapsed = end;
  };
  /** The Conversations region shows (linked): ui.js opens the workspace. */
  const link = async () => { by('sync').hidden = false; await idle('linked'); };
  const click = (node, { untrusted = false } = {}) => dom.dispatch(node, 'click', { isTrusted: !untrusted });
  const rows = (id) => by(id).children;
  const text = (node) => node.textContent;
  const key = (key, node = dom.body) => dom.dispatch(node, 'keydown', { key });
  const hit = (clientX, target = stage) => {
    for (const fn of stage.listeners.click) fn({ isTrusted: true, target, clientX });
  };
  return { dom, by, idle, tick, runFor, link, click, key, hit, rows, text, calls, stories, store, clock, advance, failPut, writes, addChat,
    timers, setReducedMotion, body: dom.body, visible: dom.visible, document: dom.document };
}
