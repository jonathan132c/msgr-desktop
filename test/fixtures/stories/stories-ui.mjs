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

// MSGR-23.13-DESKTOP: loaded dynamically, so this harness still loads on a pre-fix base (no viewer module) for the retained red run.
const viewerModule = await import('../../../dist/main/stories-viewer-boundary.js').catch(() => null);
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
export async function loadStoriesUi({ seed = [], snapshot, titles, now = 1_800_000_000_000, bridge = true, intercept, viewer = null } = {}) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  const rail = dom.parse(html, '<nav id="rail"', 'nav'), column = dom.parse(html, '<section id="stories"', 'section'), main = dom.parse(html, '<main class="link-page">', 'main');
  const live = dom.parse(html, '<p id="stories-live"', 'p');
  // ui.js needs the workspace's own controls to start; the workspace itself is another suite's (fixtures/workspace/).
  const workspace = dom.element('div', { id: 'workspace' });
  for (const id of ['chat-rows', 'conversation-back', 'details-toggle', 'details-close']) workspace.appendChild(dom.element('div', { id }));
  // MSGR-23.13-DESKTOP (`viewer.chatRows`): chat rows as chats.js renders them (role=option, data-ref, data-title) and the
  // conversation header ui.js fills when a row opens, so "Go to chat" is observed through ui.js's own selection.
  for (const r of viewer?.chatRows ?? []) {
    const row = dom.byId.get('chat-rows').appendChild(dom.element('button', { role: 'option', 'aria-selected': 'false', 'data-ref': r.ref, 'data-title': r.title }));
    row.closest = (selector) => (selector === '[role="option"]' ? row : null); // the one Element.closest() query ui.js makes on a row
  }
  if (viewer?.chatRows) {
    for (const id of ['conversation-avatar', 'conversation-name', 'conversation-verified', 'conversation-timer-line', 'conversation-timer', 'conversation-call',
      'conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count', 'composer-field', 'details-title']) workspace.appendChild(dom.element('span', { id }));
  }
  for (const node of [rail, workspace, column, live, main]) dom.body.appendChild(node);
  dom.body.dataset.view = 'link';

  const { clock, store, stories, advance, failPut } = storyState({ seed, now, titles });
  if (snapshot) await store.put(syncNamespace, linkedStateRecordId, mergeSnapshot(null, snapshot,
    { timestamp: now, snapshotId: '5b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e' }));
  // MSGR-23.13-DESKTOP (`viewer`): the PRODUCTION viewer boundary over the same service and clock; its edges are the test's:
  // media ports (the attachment routes, signed GET and media worker), the window protection, the opener and the chat resolver.
  const opened = [];
  const viewerHandlers = viewer && viewerModule ? viewerModule.storiesViewerBoundary({ stories: () => stories, now: () => clock.now, monotonic: () => viewer.monotonic?.() ?? clock.now,
    media: viewer.media ?? { store: () => null, auth: () => null, routes: { downloadUrl: async () => { throw new Error('fixture: no relay'); } },
      transfer: { get: async () => { throw new Error('fixture: no object store'); } }, media: { view: async () => { throw new Error('fixture: no worker'); }, video: async () => { throw new Error('fixture: no worker'); } } },
    protection: () => viewer.protection ?? { revealAllowed: () => true }, open: async (url) => { opened.push(url); },
    chatOf: viewer.chatOf ?? (() => null) }) : {};
  const handlers = Object.freeze({ ...storiesBoundary(() => stories), ...viewerHandlers });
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
  // The renderer's timers: armed by the scripts, run only by tick() (every armed one) or elapse() (MSGR-23.13-DESKTOP: those due
  // on the renderer's controlled clock, which also answers Date.now() inside the scripts).
  const timers = [], rclock = { now };
  const setTimeoutFake = (fn, ms = 0) => { const t = { fn, cancelled: false, at: rclock.now + ms }; timers.push(t); return t; };
  const clearTimeoutFake = (t) => { if (t) t.cancelled = true; };
  const reducedMotion = { matches: viewer?.reducedMotion === true };
  const window = { matchMedia: (query) => (query === '(prefers-reduced-motion: reduce)' ? { get matches() { return reducedMotion.matches; }, addEventListener: () => {} }
    : { matches: false, addEventListener: () => {} }) };
  if (bridge) window.msgr = Object.freeze({ invoke });
  // MSGR-23.13-DESKTOP: putImageData paints into a recorded canvas; the stage's box is the shipped 400 x 700 at a fixed origin.
  const painted = [];
  class ImageData { constructor(data, width, height) { this.data = Uint8ClampedArray.from(data); this.width = width; this.height = height; } }
  const FakeDate = { now: () => rclock.now };
  // MSGR-23.13-DESKTOP: blob: URLs and the media element. URL.createObjectURL records the Blob (its bytes readable by the test)
  // and mints a blob: URL; #sv-video gets the HTMLMediaElement surface the viewer uses: src (attribute-backed), muted,
  // play() / pause() (`playing`), and an `error` event the test dispatches when the platform could not play the file.
  const blobs = new Map(), revoked = [];
  let minted = 0;
  const FakeURL = { createObjectURL: (blob) => { const url = `blob:file:///fixture-${++minted}`; blobs.set(url, blob); return url; },
    revokeObjectURL: (url) => { revoked.push(url); blobs.delete(url); } };
  const context = vm.createContext({ window, document: dom.document, MutationObserver: dom.MutationObserver, setTimeout: setTimeoutFake, clearTimeout: clearTimeoutFake, Promise,
    atob, ImageData, Date: FakeDate, URL: FakeURL, Blob, Uint8Array });
  const picture = dom.byId.get('sv-picture'), stageNode = dom.byId.get('sv-stage'), video = dom.byId.get('sv-video');
  if (video) {
    Object.defineProperty(video, 'src', { get() { return this.attrs.src ?? ''; }, set(v) { this.setAttribute('src', v); } });
    Object.assign(video, { muted: false, playing: false, plays: 0, play() { this.playing = true; this.plays++; return Promise.resolve(); }, pause() { this.playing = false; } });
  }
  if (picture) picture.getContext = () => ({ putImageData: (image) => { painted.push(image); }, clearRect: () => { painted.push(null); } });
  if (stageNode) stageNode.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 700 });
  const scripts = ['ui.js', 'settings-nav.js', 'stories.js', ...(viewer ? ['stories-viewer.js'] : [])];
  for (const script of scripts) {
    // A base without the viewer script (the pre-fix red run, fixtures/stories/prefix-red-viewer.mjs) loads the rest unchanged.
    const source = await read(`src/renderer/${script}`).catch((error) => { if (script === 'stories-viewer.js') return null; throw error; });
    if (source !== null) vm.runInContext(source, context, { filename: script });
  }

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
  /** The Conversations region shows (linked): ui.js opens the workspace. */
  const link = async () => { by('sync').hidden = false; await idle('linked'); };
  /**
   * MSGR-23.13-DESKTOP: moves the renderer's clock by `ms`, running each armed timer once it is due (in due order, including
   * timers armed by those callbacks), waiting for idle after each. Returns how many ran.
   */
  const elapse = async (ms, name = 'elapse') => {
    const end = rclock.now + ms;
    let ran = 0;
    for (;;) {
      const due = timers.filter((t) => !t.cancelled && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.cancelled = true; rclock.now = Math.max(rclock.now, due.at); due.fn(); ran++;
      await idle(`${name}: timer ${ran}`);
    }
    rclock.now = end;
    return ran;
  };
  const click = (node, { untrusted = false, clientX } = {}) => dom.dispatch(node, 'click', { isTrusted: !untrusted, ...(clientX === undefined ? {} : { clientX }) });
  const key = (name, { untrusted = false, node = dom.body } = {}) => dom.dispatch(node, 'keydown', { isTrusted: !untrusted, key: name });
  const rows = (id) => by(id).children;
  const text = (node) => node.textContent;
  return { dom, by, idle, tick, elapse, link, click, key, rows, text, calls, stories, store, clock, rclock, advance, failPut, opened, painted, reducedMotion,
    blobs, revoked, body: dom.body, visible: dom.visible, document: dom.document };
}
