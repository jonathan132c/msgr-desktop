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
import { linkedStateRecordId, mergeSnapshot, syncNamespace } from '../../../dist/main/sync.js';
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
// MSGR-23.13-DESKTOP: `viewer` (a function of {stories, clock} answering the story viewer's handlers) also loads the shipped
// story-viewer.js and #story-live; `reduced` answers (prefers-reduced-motion: reduce). The renderer's timers then also keep
// their delay on a virtual renderer clock (performance.now()), which elapse(ms) advances, running each timer as it falls due.
export async function loadStoriesUi({ seed = [], snapshot, titles, now = 1_800_000_000_000, bridge = true, intercept, viewer, reduced = false, workspaceIds = [] } = {}) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  const rail = dom.parse(html, '<nav id="rail"', 'nav'), column = dom.parse(html, '<section id="stories"', 'section'), main = dom.parse(html, '<main class="link-page">', 'main');
  const live = dom.parse(html, '<p id="stories-live"', 'p');
  // ui.js needs the workspace's own controls to start; the workspace itself is another suite's (fixtures/workspace/).
  const workspace = dom.element('div', { id: 'workspace' });
  for (const id of ['chat-rows', 'conversation-back', 'details-toggle', 'details-close', ...workspaceIds]) workspace.appendChild(dom.element('div', { id }));
  for (const node of [rail, workspace, column, live, main]) dom.body.appendChild(node);
  if (viewer) dom.body.appendChild(dom.parse(html, '<p id="story-live"', 'p'));
  // MSGR-23.7-DESKTOP: the Reply field's own focus / blur (a browser's focus() fires 'focus' on the field, blur() fires 'blur'; the shared DOM fake's
  // focus() fires nothing, and other suites rely on that) and querySelectorAll for the bar's React buttons (class selectors only).
  const replyBar = dom.byId.get('story-reply-bar'), replyField = dom.byId.get('story-reply');
  if (replyBar && replyField) {
    replyBar.querySelectorAll = (selector) => dom.all(replyBar).filter((n) => selector.startsWith('.') && n.className.split(' ').includes(selector.slice(1)));
    const emit = (type) => { const event = { type, target: replyField, isTrusted: true, defaultPrevented: false, preventDefault() {} }; for (const fn of replyField.listeners[type] ?? []) fn(event); };
    replyField.value = ''; replyField.placeholder = '';
    replyField.focus = () => { if (dom.document.activeElement !== replyField) { dom.document.activeElement = replyField; emit('focus'); } };
    replyField.blur = () => { if (dom.document.activeElement === replyField) { dom.document.activeElement = null; emit('blur'); } };
  }
  dom.body.dataset.view = 'link';
  // The document's keyboard / visibility listeners (the DOM fake routes only 'scroll' to the document).
  const documentListeners = {}, addDocumentListener = dom.document.addEventListener;
  dom.document.addEventListener = (type, fn) => { (documentListeners[type] ??= []).push(fn); addDocumentListener(type, fn); };

  const { clock, store, stories, advance, failPut } = storyState({ seed, now, titles });
  if (snapshot) await store.put(syncNamespace, linkedStateRecordId, mergeSnapshot(null, snapshot,
    { timestamp: now, snapshotId: '5b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e' }));
  const handlers = Object.freeze({ ...storiesBoundary(() => stories), ...(viewer ? viewer({ stories, clock, store }) : {}) });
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
  const timers = [], renderer = { now: 0 };
  const setTimeoutFake = (fn, ms = 0) => { const t = { fn, cancelled: false, at: renderer.now + ms }; timers.push(t); return t; };
  const clearTimeoutFake = (t) => { if (t) t.cancelled = true; };
  const window = { matchMedia: (query) => ({ matches: reduced && query === '(prefers-reduced-motion: reduce)', addEventListener: () => {} }) };
  if (bridge) window.msgr = Object.freeze({ invoke });
  // atob / ImageData: the browser globals story-viewer.js paints a ready photo with (a test stubs the canvas's getContext).
  const context = vm.createContext({ window, document: dom.document, MutationObserver: dom.MutationObserver, setTimeout: setTimeoutFake, clearTimeout: clearTimeoutFake, Promise,
    performance: { now: () => renderer.now }, atob, ImageData: class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } } });
  for (const script of ['ui.js', 'settings-nav.js', 'stories.js', ...(viewer ? ['story-viewer.js'] : [])]) vm.runInContext(await read(`src/renderer/${script}`), context, { filename: script });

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
  /** MSGR-23.13-DESKTOP: advances the renderer clock by `ms`, running every timer (re-armed ones too) as it falls due, in order. */
  const elapse = async (ms, name = `elapse ${ms} ms`) => {
    const end = renderer.now + ms;
    for (;;) {
      const due = timers.filter((t) => !t.cancelled && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1); renderer.now = Math.max(renderer.now, due.at); due.fn(); await idle(name);
    }
    renderer.now = end;
  };
  /** A keydown the document's listeners receive (target: body); `untrusted` = script-made. */
  const key = async (k, { untrusted = false, target = dom.body, ...fields } = {}) => { // MSGR-23.7-DESKTOP: `fields` (ctrlKey, metaKey, altKey, isComposing...)
    const event = { type: 'keydown', key: k, target, isTrusted: !untrusted, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...fields };
    for (const fn of documentListeners.keydown ?? []) fn(event);
    await idle(`key ${k}`);
    return event;
  };
  /** A bubbling event with extra fields (clientX for the stage's click zones). */
  const fire = async (node, type, extra = {}) => {
    const event = { type, target: node, isTrusted: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (let at = node; at; at = at.parentNode) for (const fn of at.listeners[type] ?? []) fn(event);
    await idle(`${type} fired`);
    return event;
  };
  /** The Conversations region shows (linked): ui.js opens the workspace. */
  const link = async () => { by('sync').hidden = false; await idle('linked'); };
  /** MSGR-23.13-DESKTOP round 2: the page is hidden (minimized, another window over it) or shown again: document.hidden, then
   * the document's visibilitychange listeners, then idle. */
  const visibility = async (hidden) => {
    dom.document.hidden = hidden;
    for (const fn of documentListeners.visibilitychange ?? []) fn({ type: 'visibilitychange', isTrusted: true });
    await idle(`page ${hidden ? 'hidden' : 'shown'}`);
  };
  const click = (node, { untrusted = false } = {}) => dom.dispatch(node, 'click', { isTrusted: !untrusted });
  const rows = (id) => by(id).children;
  const text = (node) => node.textContent;
  return { dom, by, idle, tick, link, click, rows, text, calls, stories, store, clock, advance, failPut, body: dom.body, visible: dom.visible, document: dom.document,
    elapse, key, fire, timers, visibility };
}
