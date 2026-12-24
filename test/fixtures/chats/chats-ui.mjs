// TEST BUILD ONLY (MSGR-13.2-DESKTOP): loads the production workspace script (src/renderer/ui.js) AND the production chat
// list script (src/renderer/chats.js), both verbatim, into ONE vm context over a minimal DOM shaped like
// src/renderer/index.html's chat list, conversation header and recipient picker, so selection, the header and the list
// are the real scripts interacting. It models only what the two scripts touch (getElementById, createElement, dataset,
// attributes, hidden/disabled/value/type/tabIndex, textContent, className, append/appendChild/insertBefore/remove/
// replaceChildren, children, closest('[role="option"]'), focus, bubbling click/keydown/input events, createComment,
// matchMedia, a MutationObserver over `hidden`, and document.hidden + visibilitychange through setHidden()). The bridge is `answer` (the test routes it through the production
// dispatcher). Signals, bounded and named: #chat-rows data-state is written once per poll answer and #picker
// data-state once per picker step (plus until(), woken by every signal, timer and bridge call); timers run only on tick().
// MSGR-13.3-DESKTOP: with `search: true` the production search script (src/renderer/search.js) runs in the same context
// over the index.html search field, results list, in-chat bar and transcript; scrollIntoView() is recorded (`scrolls`), and
// #search-results / #chat-search / #transcript data-state writes are signals too (fixtures/search/search-ui.mjs reads them).
// MSGR-13.8-DESKTOP: with `multichat: true` the production multi-chat script (src/renderer/multichat.js) runs last over
// index.html's Multi toggle, hint, the rows' "+N" buttons (#chat-row-adds), #columns wrapper (holding the conversation
// section) and the header's column number and close; the DOM then also models createElementNS, a childList MutationObserver (delivered in a microtask, as the
// platform does) and matchMedia `change` listeners (setMedia() fires them synchronously, as a resize across the
// breakpoint does). `max4` is the initial (min-width: 1600px) answer. fixtures/multichat/multichat-ui.mjs reads them.
// MSGR-13.10-DESKTOP: with `search: true` the production transcript-position script (src/renderer/transcript.js) runs too,
// last, as in index.html, over #transcript and the "New messages" pill (#transcript-jump). The DOM then models a minimal
// SCROLL GEOMETRY: every element has a box `height` (default 40, a one-line bubble; a test sets it to model an image
// loading or a re-wrap); a `.transcript` (the active one and every preview log) is a scroll container laid out as
// workspace.css does (24 px padding, 12 px gap, the first child pushed down by its auto margin when the content is short,
// `clientHeight` 300 unless set), with scrollHeight, a clamped scrollTop (every write recorded in `scrollWrites`, a change
// firing a non-bubbling `scroll` event in a microtask, as the platform fires it after the write), getBoundingClientRect()
// tops, and the platform's reset of a moved scroll container. MutationObserver attributeFilter also covers data-*
// attributes written through a watched dataset (delivered in a microtask), and ResizeObserver callbacks run on relayout()
// (a test calls it after changing a height or a clientHeight, as the platform does after layout). MSGR_RENDERER_SRC (a
// directory) replaces src/renderer as the script source, so the pre-fix renderer can be run against a new suite.
// MSGR-13.4-DESKTOP: with `folders: true` the production chat-folder script (src/renderer/folders.js) runs after multichat.js
// (as in index.html) over index.html's folder tab strip (the two bundled fixed tabs), the folder menu, the row's Move to folder
// menu and Settings > Chat folders; data-* writes on those nodes are signals too (fixtures/folders/folders-ui.mjs reads them).
// MSGR_RENDERER_SRC without a folders.js runs nothing for it (the pre-fix renderer). MSGR-13.5-DESKTOP: also index.html's
// delete confirm dialog, the Undo toast and its live region (their data-* writes are signals too). MSGR-13.7-DESKTOP: also the
// row menu's chat actions group (#row-menu-actions: Pin, Mark as read, Open in new window, Delete) and the #chat-delete-confirm
// dialog (its data-* writes are signals too).
// MSGR-13.6-DESKTOP: with `requests: true` the production message-requests script (src/renderer/requests.js) runs last (as in
// index.html) over the summary row (#chat-requests, a button) and index.html's requests panel; its data-state writes are the
// `requests` signals (fixtures/requests/requests-ui.mjs reads them). MSGR_RENDERER_SRC without a requests.js runs nothing for it.
// MSGR-14.11-DESKTOP: with `viewer: true` the production image viewer script (src/renderer/viewer.js) runs last (as in
// index.html) over index.html's #viewer dialog (head: title, count, Previous, Next, Close; the stage and its canvas; the note);
// every element also carries a `style` object (the viewer's zoom is its canvas's style.width / height), and each #viewer data-state
// write is logged with what the dialog then SHOWS in signals.viewer. MSGR_RENDERER_SRC without a viewer.js runs nothing for it.
// MSGR-14.6-DESKTOP: the conversation also holds index.html's #message-menu (Edit; its data-* writes wake until()) and the
// composer's hidden #composer-cancel; a test passes `isTrusted: true` in dispatch() for the user's own contextmenu / keys.
// MSGR-14.12-DESKTOP: with `gif: true` the production inline GIF player (src/renderer/gif.js) runs after viewer.js, as in
// index.html (over #transcript and the thumbnails search.js paints; its timers are the same controlled ones, tick()); every
// #transcript data-* write wakes until() (data-thumbs / data-gifs), and setMedia('(prefers-reduced-motion: reduce)', v) plays the
// OS reduced-motion switch. MSGR_RENDERER_SRC without a gif.js runs nothing for it (the pre-fix renderer).
// MSGR-14.16-DESKTOP: with `preview: true` the production link preview script (src/renderer/preview.js) runs after gif.js over
// index.html's #composer-preview chip; preview.js's MutationObservers use the modeled childList / attributeFilter observers.
// MSGR-14.5-DESKTOP: with `reactions: true` the production reaction script (src/renderer/reactions.js) runs after preview.js over
// index.html's #reaction-bar, #reaction-picker and #reaction-live (see below).
// MSGR-14.7-DESKTOP: with `deletes: true` the production Delete for me script (src/renderer/delete.js) runs last over index.html's
// #message-delete-confirm and the two menus' Delete for me items (#message-menu-delete, #quote-menu-delete).
// MSGR-14.25-DESKTOP: elements also model dispatchEvent() of a script-made event and the context the platform CustomEvent
// (compose.js signals each text send to search.js as a `msgr-send` CustomEvent on #transcript).
// MSGR-22.5-DESKTOP: with `intersection: true` the context has the platform IntersectionObserver, as a controlled seam (this DOM
// does no layout): every observed row starts OFF screen and intersect(rows, on) delivers the platform's callback for them;
// without it the context has none (chats.js then counts every row as on screen, as before).
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { within } from '../unlink/harness.mjs';
import { privacyDisplay as displayFromCss, privacyNodes as buildPrivacyNodes } from '../privacy/privacy-dom.mjs';
import { contactProfileSection } from '../contact-profile/dom.mjs';
import { runViewOnce, viewOnceNodes } from '../view-once/ui-parts.mjs'; // MSGR-14.14-DESKTOP

/** MSGR-14.10-DESKTOP: the platform File/Blob a drop or paste hands the page: name, type, size and byte-range slice(). */
const fakeFile = (name, type, bytes, start) => Object.freeze({ name, type, size: bytes.length, bytes, start,
  slice: (a = 0, b = bytes.length) => fakeFile(name, type, bytes.subarray(a, Math.min(b, bytes.length)), start + a) });
/** The modeled transcript layout (workspace.css .transcript: padding var(--space-6), gap var(--space-3)). */
/** MSGR-34.3-DESKTOP: `sepMargin` models time-gaps.css (`.transcript > .msg-separator:not(:first-child)`: the artboard's 8px above a
 * non-first separator, on top of the default gap); a separator is otherwise one default-height box in this model. */
export const transcriptLayout = Object.freeze({ pad: 24, gap: 12, client: 300, sepMargin: 8 });
let timeGapsOn = false;
/** MSGR-34.3-DESKTOP: this test file's harness runs the production time-gaps.js (see `gapsSource` in loadChatsUi); one call at the top of the file. */
export const useTimeGaps = (on = true) => { timeGapsOn = on; };
const sepMargin = (c, i) => (c.className === 'msg-separator' && i > 0 ? transcriptLayout.sepMargin : 0);

export async function loadChatsUi(answer, { wide = true, stacked = false, search = false, multichat = false, max4 = false, folders = false, requests: withRequests = false,
  composer: withComposer = false, typing: withTyping = false, viewer: withViewer = false, quotes: withQuotes = false, safety: withSafety = false, gif: withGif = false,
  reducedMotion = false, preview: withPreview = false, reactions: withReactions = false, pins: withPins = false, timer: withTimer = false, deletes: withDeletes = false,
  block: withBlock = false, voice: withVoice = false, toasts: withToasts = false, windowFocused = true, privacy: withPrivacy = false,
  profiles: withProfiles = false, intersection = false, contactProfile: withContact = false, timeGaps = timeGapsOn, viewOnce: withViewOnce = false,
  // MSGR-13.9-DESKTOP: shortcuts.js (the shortcut table and gate, loaded right after shots-dot.js as in index.html; '' before it) runs by
  // default wherever search or quotes do (K and R go through it); `platform` ('mac' | 'windows' | 'linux') is the navigator it reads.
  shortcuts: withShortcuts = search || withQuotes, platform = 'linux' } = {}) {
  const dir = process.env.MSGR_RENDERER_SRC ? pathToFileURL(`${process.env.MSGR_RENDERER_SRC.replace(/\/$/, '')}/`) : new URL('../../../src/renderer/', import.meta.url);
  const read = (file) => readFile(new URL(file, dir), 'utf8');
  const [uiSource, chatsSource, searchSource, multiSource, transcriptSource, foldersSource, requestsSource, composeSource, typingSource, quoteSource] = await Promise.all([read('ui.js'), read('chats.js'), search ? read('search.js') : '',
    multichat ? read('multichat.js') : '', search ? read('transcript.js').catch(() => '') : '', folders ? read('folders.js').catch(() => '') : '',
    withRequests ? read('requests.js').catch(() => '') : '', withComposer ? read('compose.js').catch(() => '') : '', withTyping ? read('typing.js').catch(() => '') : '',
    withQuotes ? read('quote.js').catch(() => '') : '']);
  // MSGR-14.28-DESKTOP: the authority-free emoji-only rule search.js asks per text row, loaded before it as in index.html ('' before it).
  const emojiSource = search ? await read('emoji-only.js').catch(() => '') : '';
  // MSGR-34.3-DESKTOP: the time-gap separator placement. Real (loaded right after emoji-only.js, as in index.html) only for the suites that
  // assert the transcript's structure and opted in with useTimeGaps() (time-gaps-ui, transcript-ui, multichat-ui, search-ui, message-motion-ui);
  // every other suite pins behaviour that does not concern separators (menus, edits, viewers, receipts...) and positions rows by index, so it
  // runs with the pass-through below (no separator is ever placed) and its own expectations stay as they were. '' on a pre-fix renderer.
  const gapsSource = search && timeGaps ? await read('time-gaps.js').catch(() => '') : '';
  // MSGR-30.3-DESKTOP: the authority-free verified badge chats.js and the name hosts use, loaded before ui.js / chats.js as in index.html
  // ('' on a pre-fix renderer, which has none: chats.js reads it through optional chaining).
  const badgeSource = await read('verified-badge.js').catch(() => '');
  // MSGR-33.8-DESKTOP: the authority-free screenshot dot, loaded right after the badge (read with `.catch(() => '')` so a pre-fix
  // renderer, which has none, fails on the assertions and not on a load error).
  const shotsSource = await read('shots-dot.js').catch(() => '');
  const shortcutsSource = withShortcuts ? await read('shortcuts.js').catch(() => '') : ''; // MSGR-13.9-DESKTOP ('' on a pre-fix renderer)
  const viewerSource = withViewer ? await read('viewer.js').catch(() => '') : '';
  const viewOnceSource = withViewOnce ? await read('view-once.js').catch(() => '') : ''; // MSGR-14.14-DESKTOP ('' before it)
  const safetySource = withSafety ? await read('safety.js').catch(() => '') : '';
  const gifSource = withGif ? await read('gif.js').catch(() => '') : '';
  const previewSource = withPreview ? await read('preview.js').catch(() => '') : '';
  const reactionsSource = withReactions ? await read('reactions.js').catch(() => '') : '';
  const pinsSource = withPins ? await read('pins.js').catch(() => '') : '';
  const timerSource = withTimer ? await read('timer.js').catch(() => '') : '';
  const privacySource = withPrivacy ? await read('privacy.js').catch(() => '') : '';
  const privacyHtml = withPrivacy ? await read('index.html') : '';
  const privacyCss = withPrivacy ? await read('workspace.css') : '';
  // MSGR-15.8-DESKTOP: the Report confirm's disclosure, read from the shipped markup (absent before this ticket: '').
  const reportCopy = withRequests ? ((await read('index.html').catch(() => '')).match(/<p id="report-copy"[^>]*>([^<]*)<\/p>/)?.[1] ?? '') : '';
  const deleteSource = withDeletes ? await read('delete.js').catch(() => '') : '';
  // MSGR-15.7-DESKTOP: the Block / Unblock script and the confirm's two disclosures, read from the shipped markup ('' before it).
  const blockSource = withBlock ? await read('block.js').catch(() => '') : '';
  const blockHtml = withBlock || folders || withDeletes ? await read('index.html').catch(() => '') : '';
  const blockCopy = (id) => blockHtml.match(new RegExp(`<p id="${id}"[^>]*>([^<]*)</p>`))?.[1] ?? '';
  const voiceSource = withVoice ? await read('voice.js') : '';
  const profileSource = withProfiles ? await read('profile.js').catch(() => '') : '';
  const toastSource = withToasts ? await read('toasts.js').catch(() => '') : '';
  const contactSource = withContact ? await read('contact-profile.js').catch(() => '') : ''; // MSGR-18.3-DESKTOP ('' before it)
  const byId = new Map(), observers = [], childObservers = [], signals = { rows: [], picker: [], search: [], chatSearch: [], transcript: [], requests: [] }, waiters = new Set(), scrolls = [];
  const scrollWrites = [], resizers = [], focusCalls = [];
  let focused = null;
  const notify = () => { for (const w of [...waiters]) w(); };
  /** A child-list change on `parent`: each observer of it gets one callback per microtask. */
  const mutated = (parent) => {
    if (withProfiles && parent.id === 'details-members') notify();
    for (const o of childObservers) if ((o.target === parent || o.subtree && o.target.contains(parent)) && !o.queued) { o.queued = true; queueMicrotask(() => { o.queued = false; o.fn([{ type: 'childList' }]); notify(); }); }
  };
  /** A data-* attribute write on `node` through a watched dataset: each observer filtering it gets one callback per microtask. */
  const attributed = (node, key) => {
    const name = `data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    for (const o of observers) if (o.target === node && o.filter.includes(name) && !o.queued) { o.queued = true; queueMicrotask(() => { o.queued = false; o.fn([{ type: 'attributes', attributeName: name }]); notify(); }); }
  };
  const L = transcriptLayout;
  // MSGR-14.3-DESKTOP: a minimal model of what a screen reader ANNOUNCES. A live region (aria-live polite/assertive, or the
  // implicit role=status/alert/log) announces a change to its CONTENT, and only when the written node is in the document's
  // accessibility tree at that moment (attached, with no hidden or aria-hidden="true" node on its path to the document).
  // Attribute changes (an aria-label) are never announced, and neither is emptying a region. Each announcement is
  // {region: the region's id, text: the region's whole text (aria-atomic)}, in `announced`; every one wakes until().
  const announced = [];
  const liveOf = (n) => { for (let e = n; e; e = e.parentNode) { const live = e.attrs?.['aria-live'], role = e.attrs?.role;
    if (live === 'off') return null; if (live === 'polite' || live === 'assertive' || role === 'status' || role === 'alert' || role === 'log') return e; } return null; };
  const inTree = (n) => { let e = n; for (; e.parentNode; e = e.parentNode) if (e._hidden || e.attrs?.['aria-hidden'] === 'true') return false;
    return e.tagName === '#DOCUMENT'; };
  const spoken = (n) => { const region = n.textValue === '' ? null : liveOf(n);
    if (region && inTree(n)) { announced.push({ region: region.id, text: region.textContent }); notify(); } };
  const element = (tag, id = null) => {
    const node = { tagName: tag.toUpperCase(), attrs: {}, dataset: {}, textValue: '', className: '', children: [], parentNode: null, listeners: {},
      _hidden: false, _id: null, disabled: false, value: '', type: '', tabIndex: 0, title: '', height: 40, _client: null, _top: 0, style: {},
      get scroller() { return this._id === 'transcript' || this.className === 'transcript'; },
      get clientHeight() { return this._client ?? (this.scroller ? L.client : this.height); }, set clientHeight(v) { this._client = v; },
      get contentHeight() { const k = this.children; return 2 * L.pad + k.reduce((s, c, i) => s + c.height + sepMargin(c, i), 0) + L.gap * Math.max(0, k.length - 1); },
      get scrollHeight() { return this.scroller ? Math.max(this.clientHeight, this.contentHeight) : this.height; },
      get scrollTop() { const max = Math.max(0, this.scrollHeight - this.clientHeight); if (this._top > max) this._top = max; return this._top; },
      set scrollTop(v) { const before = this.scrollTop, max = Math.max(0, this.scrollHeight - this.clientHeight);
        this._top = Math.max(0, Math.min(max, Number(v) || 0)); scrollWrites.push({ node: this, value: this._top });
        if (this._top !== before) queueMicrotask(() => { for (const fn of this.listeners.scroll ?? []) fn({ type: 'scroll', target: this }); notify(); }); },
      /** A child's top within this scroll container's content (padding, the short-content auto margin, heights and gaps). */
      offsetOf(child) { const k = this.children, i = k.indexOf(child); let y = L.pad + Math.max(0, this.clientHeight - this.contentHeight);
        for (let j = 0; j <= i; j++) y += (j < i ? k[j].height + L.gap : 0) + sepMargin(k[j], j); return y; },
      getBoundingClientRect() { const p = this.parentNode, h = this.scroller ? this.clientHeight : this.height;
        const top = !p ? 0 : p.scroller ? p.getBoundingClientRect().top + p.offsetOf(this) - p.scrollTop : p.getBoundingClientRect().top;
        return { top, bottom: top + h, height: h, left: 0, right: 0, width: 0 }; },
      get id() { return this._id; }, set id(v) { this._id = v; byId.set(v, this); },
      get firstElementChild() { return this.children[0] ?? null; },
      get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.textValue; },
      set textContent(v) { for (const c of this.children) c.parentNode = null; this.children = []; this.textValue = String(v); spoken(this); },
      get hidden() { return this._hidden; },
      set hidden(value) { const changed = this._hidden !== Boolean(value); this._hidden = Boolean(value);
        if (changed) for (const o of observers) if (o.target === this && o.filter.includes('hidden')) o.fn([{ attributeName: 'hidden' }]); },
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; }, removeAttribute(k) { delete this.attrs[k]; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      appendChild(child) { detach(child); child.parentNode = this; this.children.push(child); mutated(this); return child; },
      append(...kids) { for (const k of kids) this.appendChild(k); },
      insertBefore(child, ref) { if (child === ref) return child; detach(child); const at = ref === null ? this.children.length : this.children.indexOf(ref);
        this.children.splice(at < 0 ? this.children.length : at, 0, child); child.parentNode = this; mutated(this); return child; },
      replaceChildren(...kids) { for (const c of this.children) c.parentNode = null; this.children = []; mutated(this); this.append(...kids); },
      remove() { detach(this); },
      get nextSibling() { const s = this.parentNode?.children; return s ? s[s.indexOf(this) + 1] ?? null : null; },
      // '[role="option"]', and (MSGR-14.10-DESKTOP, compose.js) a bare data-attribute selector such as '[data-action]'.
      closest(selector) {
        const data = /^\[data-([a-z-]+)\]$/.exec(selector), key = data ? data[1].replace(/-([a-z])/g, (_m, c) => c.toUpperCase()) : null;
        if (selector !== '[role="option"]' && !data) throw new Error(`unsupported selector ${selector}`);
        for (let e = this; e; e = e.parentNode) if (data ? e.dataset?.[key] !== undefined : e.attrs?.role === 'option') return e; return null; },
      contains(node) { for (let e = node; e; e = e.parentNode) if (e === this) return true; return false; },
      // MSGR-11.80-DESKTOP: every focus() call's options in `focusCalls` (a plain focus() scrolls the node into view).
      focus(options) { focusCalls.push({ node: this, options }); if (focused === this) return; const old = focused; focused = this;
        if (withToasts) { old?.dispatch('blur'); this.dispatch('focus'); } }, scrollIntoView(options) { scrolls.push({ node: this, options }); notify(); },
      dispatchEvent(event) { return !this.dispatch(event.type, event).defaultPrevented; },
      dispatch(type, init = {}) { const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...init };
        for (let e = this; e; e = e.parentNode) for (const fn of e.listeners[type] ?? []) fn(event); return event; },
      // MSGR-14.25-DESKTOP: the platform's dispatchEvent of a script-made event (CustomEvent below): synchronous, at this node,
      // then up the tree only when it bubbles; true unless a listener cancelled it.
      dispatchEvent(event) { event.target = this;
        for (let e = this; e; e = event.bubbles ? e.parentNode : null) for (const fn of e.listeners[event.type] ?? []) fn(event); return !event.defaultPrevented; },
      click() { if (!this.disabled) this.dispatch('click'); } };
    if (id !== null) node.id = id;
    if (node.tagName === 'CANVAS') canvasOf(node);
    return node;
  };
  // MSGR-14.20-DESKTOP: the platform canvas as far as search.js paints thumbnails: getContext('2d') with createImageData /
  // putImageData / clearRect over ONE bitmap (`bitmap`, a copy of what was painted; null before the first paint), which a
  // width or height assignment resets to transparent as the platform does. `paints` counts putImageData calls.
  const canvasOf = (node) => {
    let width = 300, height = 150;
    const reset = () => { if (node.bitmap) node.bitmap.fill(0); node.fills = []; };
    Object.defineProperty(node, 'width', { get: () => width, set: (v) => { width = Number(v); reset(); }, enumerable: true });
    Object.defineProperty(node, 'height', { get: () => height, set: (v) => { height = Number(v); reset(); }, enumerable: true });
    node.bitmap = null; node.paints = 0;
    // MSGR-15.2-DESKTOP: fillStyle + fillRect as safety.js paints the QR matrix (as link.js does), each fill recorded in `fills`.
    node.fills = [];
    const ctx = { createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (img) => { node.bitmap = Uint8ClampedArray.from(img.data); node.paints++; notify(); },
      clearRect: () => reset(), fillStyle: '', fillRect(x, y, w, h) { node.fills.push([this.fillStyle, x, y, w, h]); } };
    node.getContext = (kind) => (kind === '2d' ? ctx : null);
  };
  // A node leaving its parent loses its layout box, so every scroll container in it is back at the top (the platform's reset).
  const reset = (n) => { n._top = 0; for (const c of n.children) reset(c); };
  const detach = (child) => { const parent = child.parentNode; if (parent) { parent.children.splice(parent.children.indexOf(child), 1); mutated(parent); reset(child); } child.parentNode = null; };
  const tree = (parent, ...kids) => { parent.append(...kids); return parent; };
  const ids = (...list) => list.map((id) => element('div', id));
  /** index.html's #typing-live + #typing (MSGR-14.3-DESKTOP; typing-ui.test.mjs pins the markup): the always-present polite
   * status region, then the hidden, aria-hidden visual row with its aria-hidden text + dots. */
  const typingRow = () => {
    const live = element('p', 'typing-live'); live.className = 'typing-live';
    live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
    const dots = element('span'); dots.className = 'typing-dots'; dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i++) { const d = element('span'); d.className = 'typing-dot'; dots.appendChild(d); }
    const text = element('span', 'typing-text'); text.className = 'typing-text'; text.setAttribute('aria-hidden', 'true');
    const node = tree(element('div', 'typing'), text, dots); node.className = 'typing'; node.setAttribute('aria-hidden', 'true'); node._hidden = true;
    return [live, node];
  };

  const root = element('#document'), html = element('html'), body = element('body'); body.dataset.view = 'link'; tree(root, html); tree(html, body);
  if (withToasts) { const region = element('div', 'toasts'); region.setAttribute('role', 'region'); region.setAttribute('aria-label', 'Notifications'); body.append(region); }
  const rail = tree(element('nav', 'rail'), ...ids('rail-chats', 'rail-calls', 'rail-stories', 'rail-theme', 'rail-settings'));
  const workspace = element('div', 'workspace'); workspace.dataset.pane = 'list'; workspace.dataset.details = 'open';
  const compose = element('button', 'new-message'); compose.disabled = true; compose.setAttribute('aria-expanded', 'false');
  const picker = tree(element('div', 'picker'), element('button', 'picker-close'), element('input', 'picker-filter'), element('div', 'picker-list'),
    element('p', 'picker-empty'), element('p', 'picker-note'));
  picker._hidden = true; byId.get('picker-empty')._hidden = true; byId.get('picker-note')._hidden = true;
  const requests = element('button', 'chat-requests'); requests._hidden = true; requests.setAttribute('aria-expanded', 'false');
  // index.html's message requests panel (MSGR-13.6-DESKTOP), right after the summary row.
  const requestNodes = withRequests ? [tree(element('div', 'requests'), element('button', 'requests-close'), element('div', 'request-rows'), element('p', 'requests-note'))] : [];
  if (withRequests) { byId.get('requests')._hidden = true; byId.get('requests-note')._hidden = true; }
  // index.html's search field + results (MSGR-13.3-DESKTOP), between the picker and the rows.
  const searchField = element('input', 'search-field'), results = element('div', 'search-results'), searchNote = element('p', 'search-note');
  results._hidden = true; searchNote._hidden = true;
  // index.html's Multi toggle (before New message) and the hint under the search field (MSGR-13.8-DESKTOP).
  const multiToggle = element('button', 'multi-toggle'), multiHint = element('p', 'multi-hint');
  multiToggle.setAttribute('aria-pressed', 'false'); multiHint._hidden = true;
  // With multichat, index.html's rows wrapper also holds #chat-row-adds (the "+N" buttons beside the rows, outside the listbox).
  const rowsWrap = multichat ? [tree(element('div'), element('div', 'chat-rows'), element('div', 'chat-row-adds'))] : [element('div', 'chat-rows')];
  if (multichat) byId.get('chat-row-adds')._hidden = true;
  // index.html's folder strip (the two bundled fixed tabs), folder menu and Move to folder menu (MSGR-13.4-DESKTOP).
  const fixedTab = (ref, text, selected) => { const b = element('button'); b.className = 'chip'; b.type = 'button'; b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(selected)); b.setAttribute('aria-controls', 'chat-rows'); b.dataset.ref = ref; b.dataset.kind = ref; b.tabIndex = selected ? 0 : -1;
    b.textContent = text; return b; };
  const menuItem = (id, text) => { const b = element('button', id); b.className = 'folder-menu-item'; b.type = 'button'; b.setAttribute('role', 'menuitem'); b.tabIndex = -1; b.textContent = text; return b; };
  const folderNodes = folders ? [tree(element('div', 'folder-tabs'), fixedTab('all', 'All', true), fixedTab('unread', 'Unread', false)),
    tree(element('div', 'folder-menu'), menuItem('folder-menu-edit', 'Edit'), menuItem('folder-menu-reorder', 'Reorder'), menuItem('folder-menu-delete', 'Delete')),
    // MSGR-13.7-DESKTOP: index.html's chat actions group (Pin, Mark as read, Open in new window, Delete) before Move to folder.
    tree(element('div', 'row-menu'), tree(element('div', 'row-menu-actions'), menuItem('row-menu-pin', 'Pin'), menuItem('row-menu-mute', 'Mute sounds until window closes'), menuItem('row-menu-notify', 'Mute notifications…'), menuItem('row-menu-read', 'Mark as read'),
      menuItem('row-menu-window', 'Open in new window'), ...(withBlock ? [menuItem('row-menu-block', 'Block')] : []), menuItem('row-menu-delete', 'Delete for me'), menuItem('row-menu-disband', 'Disband')),
    element('p', 'row-menu-label'), element('div', 'row-menu-items'))] : [];
  if (folders) { byId.get('folder-menu')._hidden = true; byId.get('row-menu')._hidden = true; }
  // MSGR-20.3-DESKTOP: as in index.html, only sounds.js reveals the window-local sound mute action.
  if (folders) {
    byId.get('row-menu-mute')._hidden = true;
    byId.get('row-menu-notify')._hidden = true; // MSGR-16.7-DESKTOP: index.html's item starts hidden; only chat-mute.js shows it (after chats.mute answers)
    byId.get('row-menu-disband')._hidden = true;
  }
  // MSGR-15.7-DESKTOP: index.html's row menu Block item starts hidden (folders.js shows it for a direct row).
  if (folders && withBlock) byId.get('row-menu-block')._hidden = true;
  const list = tree(element('aside', 'chat-list'), tree(element('div'), ...(multichat ? [multiToggle] : []), compose), picker, tree(element('label'), searchField),
    ...(multichat ? [multiHint] : []), results, searchNote, ...folderNodes, ...ids('ws-banner-slot', 'ws-sync-slot'), requests, ...requestNodes, ...rowsWrap, ...ids('ws-delivery-slot', 'ws-footer-slot'));
  const toggleSearch = element('button', 'conversation-search'); toggleSearch.disabled = true; toggleSearch.setAttribute('aria-expanded', 'false');
  const chatSearch = tree(element('div', 'chat-search'), element('input', 'chat-search-field'), element('span', 'chat-search-count'),
    element('button', 'chat-search-prev'), element('button', 'chat-search-next'), element('button', 'chat-search-close'));
  chatSearch._hidden = true;
  const columnSlot = element('span', 'column-slot'), columnClose = element('button', 'column-close');
  columnSlot._hidden = true; columnClose._hidden = true; columnClose.dataset.column = 'close';
  // index.html's header order: back, avatar, title, the column number, the actions (call, search, details), the column close.
  // MSGR-18.3-DESKTOP (`contactProfile`): the header's #conversation-identity control (around the avatar and name in index.html).
  const conversation = tree(element('section', 'conversation'), ...ids('conversation-back', ...(withContact ? ['conversation-identity'] : []), 'conversation-avatar', 'conversation-name', 'conversation-verified',
    'conversation-timer-line', 'conversation-timer'), ...(multichat ? [columnSlot] : []), ...ids('conversation-call'),
  // MSGR-14.9-DESKTOP: index.html's header timer button (hidden), between the call button and Search in chat.
  ...(withTimer ? [element('button', 'conversation-timer-button')] : []), toggleSearch, ...ids('details-toggle'),
  ...(multichat ? [columnClose] : []),
  // MSGR-14.8-DESKTOP (`pins`): index.html's banner holds ONE button around the SVG (including its path), text and count.
  chatSearch, ...(withPins ? [tree(element('div', 'conversation-pinned'), tree(element('button', 'conversation-pinned-open'), tree(element('svg'), element('path')), element('span', 'conversation-pinned-text'),
    element('span', 'conversation-pinned-count')))] : ids('conversation-pinned', 'conversation-pinned-text', 'conversation-pinned-count')), ...ids('transcript'), element('button', 'transcript-jump'),
  // MSGR-14.3-DESKTOP: index.html's typing live region and row (aria-hidden, the text and three dots), after the pill.
  ...(withTyping ? typingRow() : []),
  // MSGR-14.4-DESKTOP: index.html's quote chip (author, text, Cancel) and the right-click menu (Reply), before the note.
  // MSGR-11.89-DESKTOP: the chip's always-present polite live region (#quote-live) right after it, as index.html has it.
  ...(withQuotes ? [tree(element('div', 'composer-quote'), tree(element('div'), element('span', 'composer-quote-author'), element('span', 'composer-quote-text')),
    element('button', 'composer-quote-cancel')), element('p', 'quote-live'), tree(element('div', 'quote-menu'), element('button', 'quote-menu-reply'), ...(withPins ? [menuItem('quote-menu-pin', 'Pin')] : []), menuItem('quote-menu-save', 'Save'), ...(withDeletes ? [menuItem('quote-menu-delete', 'Delete for me')] : []))] : []),
  // MSGR-14.16-DESKTOP: index.html's link preview chip (Generate preview, the card's title / description, Remove), before the menu.
  ...(withPreview ? [tree(element('div', 'composer-preview'), element('button', 'composer-preview-generate'),
    tree(element('div'), element('span', 'composer-preview-title'), element('span', 'composer-preview-text')), element('button', 'composer-preview-remove'))] : []),
  // MSGR-14.6-DESKTOP: index.html's message menu (hidden; one Edit item) before the note.
  // MSGR-14.7-DESKTOP: with `deletes: true` its last item, Delete for me (after Pin with `pins: true`) (as index.html has it).
  tree(element('div', 'message-menu'), menuItem('message-menu-edit', 'Edit'), ...(withPins ? [menuItem('message-menu-pin', 'Pin')] : []), ...(withDeletes ? [menuItem('message-menu-delete', 'Delete for me')] : [])),
  // MSGR-14.8-DESKTOP: index.html's replace confirm (Cancel, Replace) and the pin live region.
  ...(withPins ? [tree(element('div', 'pin-replace'), element('button', 'pin-replace-cancel'), element('button', 'pin-replace-confirm')), element('p', 'pin-live')] : []),
  // MSGR-14.9-DESKTOP: index.html's timer menu (hidden; timer.js fills it) and its always-present polite live region.
  ...(withTimer ? [element('div', 'timer-menu'), element('p', 'timer-live')] : []),
  // MSGR-14.5-DESKTOP: index.html's six-emoji row (More reactions; reactions.js adds the six), the picker (Close + grid), the live region.
  ...(withReactions ? [tree(element('div', 'reaction-bar'), element('button', 'reaction-more')),
    tree(element('div', 'reaction-picker'), element('button', 'reaction-picker-close'), element('div', 'reaction-grid')), element('p', 'reaction-live')] : []),
  // index.html's composer (MSGR-14.1-DESKTOP): the send note (a hidden polite live region), then Add attachment (disabled),
  // the field, Send (disabled until compose.js enables it) and (MSGR-14.6-DESKTOP) the hidden edit-mode Cancel.
  element('p', 'composer-note'),
  tree(element('div', 'composer'), element('button', 'composer-attach'), element('textarea', 'composer-field'), element('button', 'composer-send'), element('button', 'composer-cancel')));
  byId.get('composer-attach').disabled = true; byId.get('composer-send').disabled = true;
  byId.get('message-menu')._hidden = true; byId.get('composer-cancel')._hidden = true;
  byId.get('composer-send').textContent = 'Send'; byId.get('composer-cancel').textContent = 'Cancel';
  { const node = byId.get('message-menu'), plain = node.dataset; node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } }); }
  byId.get('composer-note')._hidden = true; byId.get('composer-note').setAttribute('role', 'status'); byId.get('composer-note').setAttribute('aria-live', 'polite');
  for (const id of ['conversation-verified', 'conversation-timer-line', 'conversation-call', 'conversation-pinned', 'transcript-jump']) byId.get(id)._hidden = true;
  byId.get('transcript-jump').textContent = 'New messages'; // index.html's pill label (transcript-ui.test.mjs pins the markup)
  if (withContact) byId.get('conversation-call').disabled = true; // index.html's call button is disabled (calls are not built)
  const columns = multichat ? tree(element('div', 'columns'), conversation) : conversation;
  // #columns data-state (restore) and data-saved (each answered save) are signals: every write wakes until().
  if (multichat) columns.dataset = new Proxy({}, { set: (t, k, v) => { t[k] = v; notify(); return true; } });
  // MSGR-14.11-DESKTOP: index.html's #viewer dialog, after the columns (hidden; Previous / Next disabled; canvas hidden).
  const viewerNodes = [];
  if (withViewer) {
    const dialog = tree(element('div', 'viewer'), tree(element('div'), element('h2', 'viewer-title'), element('span', 'viewer-count'), element('button', 'viewer-prev'),
      element('button', 'viewer-next'), element('button', 'viewer-close')), tree(element('div', 'viewer-stage'), element('canvas', 'viewer-canvas')), element('p', 'viewer-note'));
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog._hidden = true;
    byId.get('viewer-prev').disabled = true; byId.get('viewer-next').disabled = true; byId.get('viewer-canvas')._hidden = true; byId.get('viewer-note')._hidden = true;
    viewerNodes.push(dialog);
  }
  if (withViewOnce) viewerNodes.push(viewOnceNodes({ element, tree, byId })); // MSGR-14.14-DESKTOP: index.html's #view-once after the image viewer (fixtures/view-once/ui-parts.mjs)
  // MSGR-15.2-DESKTOP: with `safety: true`, index.html's #safety section in #details (hidden): the changed warning (role=alert,
  // hidden, with a disabled Accept), the digits group (its static label), the hidden QR canvas, the state value, the hidden Mark
  // as verified, the hidden help line, the note.
  const safetyNodes = [];
  if (withSafety) {
    // MSGR-18.3-DESKTOP (`contactProfile`): the screen's Back first, and the changed warning in the conversation before the transcript.
    const changedNode = tree(element('div', 'safety-changed'), ...(withContact ? [element('p', 'safety-changed-text')] : []), element('button', 'safety-accept')); // MSGR-18.6-DESKTOP: the named warning text
    if (withContact) conversation.insertBefore(changedNode, byId.get('transcript'));
    const section = tree(element('section', 'safety'), withContact ? element('button', 'safety-back') : changedNode, element('div', 'safety-digits'),
      element('canvas', 'safety-qr'), element('span', 'safety-state'), element('button', 'safety-verify'), element('p', 'safety-help'),
      ...(withContact ? [element('p', 'safety-nickname'), element('p', 'safety-footnote')] : []), element('p', 'safety-note')); // MSGR-18.6-DESKTOP
    for (const id of ['safety-nickname', 'safety-footnote']) if (byId.get(id)) byId.get(id)._hidden = true;
    section._hidden = true; byId.get('safety-changed')._hidden = true; byId.get('safety-changed').setAttribute('role', 'alert'); byId.get('safety-accept').disabled = true;
    byId.get('safety-digits').setAttribute('role', 'group'); byId.get('safety-digits').setAttribute('aria-label', 'Safety number');
    byId.get('safety-qr')._hidden = true; byId.get('safety-verify')._hidden = true; byId.get('safety-help')._hidden = true; byId.get('safety-note')._hidden = true;
    byId.get('safety-note').setAttribute('role', 'status'); byId.get('safety-note').setAttribute('aria-live', 'polite');
    safetyNodes.push(section);
  }
  // MSGR-15.7-DESKTOP: with `block: true`, index.html's #block section in #details (hidden): the state value and the Block button.
  const blockNodes = [];
  if (withBlock) {
    const section = tree(element('section', 'block'), element('span', 'block-state'), element('button', 'block-open'));
    section._hidden = true; byId.get('block-open').textContent = 'Block'; byId.get('block-open').setAttribute('aria-haspopup', 'dialog');
    blockNodes.push(section);
  }
  tree(workspace, list, columns, ...viewerNodes, tree(element('aside', 'details'), ...ids('details-title', 'details-close'),
    // MSGR-11.204-DESKTOP: index.html's #details-name under the heading, and #details-members inside its hidden Members section.
    ...(withProfiles ? [...ids('details-avatar', 'details-name', 'details-about'),
      tree(element('section', 'details-members-section'), element('h3', 'details-members-title'), element('div', 'details-members'))] : []),
    ...(withContact ? [contactProfileSection({ element, tree })] : []), ...safetyNodes, ...blockNodes));
  // MSGR-18.3-DESKTOP: data-* writes on these wake until() and reach attributeFilter observers (the scripts' screen handshake).
  if (withContact) for (const id of ['details', 'contact-profile', 'safety', 'conversation-timer-button', 'conversation-identity']) {
    const node = byId.get(id); if (!node) continue; const plain = node.dataset;
    node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); attributed(node, k); notify(); return true; }, deleteProperty: (t, k) => { delete t[k]; attributed(node, k); notify(); return true; } });
  }
  if (withProfiles) { byId.get('details-members-section')._hidden = true; byId.get('details-name')._hidden = true; }
  if (withProfiles) rail.append(element('span', 'rail-profile'));
  // index.html's Settings > Chat folders section (MSGR-13.4-DESKTOP), hidden until linked.
  const settingsNodes = folders ? [tree(element('section', 'folders'), element('ul', 'folders-list'),
    tree(element('div', 'folders-rename'), element('input', 'folders-rename-name'), element('button', 'folders-rename-save'), element('button', 'folders-rename-cancel')),
    tree(element('div'), element('input', 'folders-new-name'), element('button', 'folders-create')), element('p', 'folders-status'))] : [];
  if (folders) { byId.get('folders')._hidden = true; byId.get('folders-rename')._hidden = true; }
  // MSGR-14.9-DESKTOP: index.html's Settings > Disappearing messages section (hidden until a default is synced).
  const timerNodes = withTimer ? [tree(element('section', 'timers'), element('div', 'timers-options'), element('p', 'timers-status'))] : [];
  // MSGR-16.1-DESKTOP (`privacy`): index.html's Settings > Privacy section and #privacy-live (fixtures/privacy/privacy-dom.mjs).
  const privacyNodes = withPrivacy ? buildPrivacyNodes({ element, tree, notify, html: privacyHtml }) : [];
  const page = tree(element('main'), ...ids('link-layout', 'sync'), ...settingsNodes, ...timerNodes, ...privacyNodes);
  byId.get('sync')._hidden = true;
  // MSGR-13.5-DESKTOP: index.html's folder delete confirm (hidden alertdialog: the title's name span, the copy, Cancel, Delete),
  // the always-present polite #folder-undo-live and the hidden Undo toast (text, Undo), after the settings page.
  const overlayNodes = [];
  if (folders) {
    const button = (id, text) => { const b = element('button', id); b.type = 'button'; b.textContent = text; return b; };
    const dialog = tree(element('div', 'folder-delete-confirm'), tree(element('div'), tree(element('h2', 'folder-delete-title'), element('span', 'folder-delete-name')),
      element('p', 'folder-delete-copy'), tree(element('div'), button('folder-delete-cancel', 'Cancel'), button('folder-delete-ok', 'Delete'))));
    dialog.setAttribute('role', 'alertdialog'); dialog.setAttribute('aria-modal', 'true'); dialog._hidden = true;
    const live = element('p', 'folder-undo-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
    const toast = tree(element('div', 'folder-undo'), element('span', 'folder-undo-text'), button('folder-undo-button', 'Undo')); toast._hidden = true;
    // MSGR-13.7-DESKTOP: index.html's chat delete confirm (hidden alertdialog: the title's name span, the copy, Cancel, Delete).
    const chatDialog = tree(element('div', 'chat-delete-confirm'), tree(element('div'), tree(element('h2', 'chat-delete-title'), element('span', 'chat-delete-name')),
      element('p', 'chat-delete-copy'), tree(element('div'), button('chat-delete-cancel', 'Cancel'), button('chat-delete-ok', 'Delete'))));
    chatDialog.setAttribute('role', 'alertdialog'); chatDialog.setAttribute('aria-modal', 'true'); chatDialog._hidden = true;
    overlayNodes.push(dialog, chatDialog, live, toast);
    // MSGR-11.98-DESKTOP: the visible, non-live failure line #folder-note, modeled ONLY when the shipped markup carries it (the
    // pre-fix renderer has none), with the class, role / aria-live and hidden the markup gives it, as #block-note below.
    const note = /<p id="folder-note"([^>]*)>/.exec(blockHtml);
    if (note) {
      const node = element('p', 'folder-note'), attr = (name) => new RegExp(`\\s${name}="([^"]*)"`).exec(note[1])?.[1] ?? null;
      node.className = attr('class') ?? '';
      for (const name of ['role', 'aria-live', 'aria-atomic']) if (attr(name) !== null) node.setAttribute(name, attr(name));
      node._hidden = /\shidden(\s|$)/.test(note[1]);
      overlayNodes.push(node);
    }
  }
  // MSGR-15.8-DESKTOP: with `requests`, index.html's Report confirm (hidden alertdialog: the title's name span, the copy, Cancel,
  // Report) after the chat delete confirm; its copy is the shipped markup's (requests-ui.test.mjs pins the two equal).
  if (withRequests) {
    const button = (id, text) => { const b = element('button', id); b.type = 'button'; b.textContent = text; return b; };
    const copy = element('p', 'report-copy'); copy.textContent = reportCopy;
    const reportDialog = tree(element('div', 'report-confirm'), tree(element('div'), tree(element('h2', 'report-title'), element('span', 'report-name')),
      copy, tree(element('div'), button('report-cancel', 'Cancel'), button('report-ok', 'Report'))));
    reportDialog.setAttribute('role', 'alertdialog'); reportDialog.setAttribute('aria-modal', 'true'); reportDialog._hidden = true;
    overlayNodes.push(reportDialog);
  }
  // MSGR-14.7-DESKTOP: with `deletes: true`, index.html's message delete confirm (hidden alertdialog: title, copy, Cancel, Delete);
  // its data-* writes wake until().
  if (withDeletes) {
    const button = (id, text) => { const b = element('button', id); b.type = 'button'; b.textContent = text; return b; };
    // MSGR-11.112-DESKTOP: the copies read from the shipped markup; the Note to Self copy is modeled only when the markup carries it.
    const copies = [element('p', 'message-delete-copy')];
    copies[0].textContent = blockCopy('message-delete-copy');
    const self = /<p id="message-delete-copy-self"([^>]*)>/.exec(blockHtml);
    if (self) { const p = element('p', 'message-delete-copy-self'); p.textContent = blockCopy('message-delete-copy-self'); p._hidden = /\shidden(\s|$)/.test(self[1]); copies.push(p); }
    const dialog = tree(element('div', 'message-delete-confirm'), tree(element('div'), element('h2', 'message-delete-title'), ...copies,
      tree(element('div'), button('message-delete-cancel', 'Cancel'), button('message-delete-ok', 'Delete'))));
    dialog.setAttribute('aria-describedby', 'message-delete-copy');
    dialog.setAttribute('role', 'alertdialog'); dialog.setAttribute('aria-modal', 'true'); dialog._hidden = true;
    const plain = dialog.dataset; dialog.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } });
    overlayNodes.push(dialog);
  }
  // MSGR-15.7-DESKTOP: with `block: true`, index.html's Block confirm (hidden alertdialog: verb + name spans, the two disclosures
  // read from the shipped markup, Cancel, Block) and the always-present polite #block-live.
  if (withBlock) {
    const button = (id, text) => { const b = element('button', id); b.type = 'button'; b.textContent = text; return b; };
    const copyBlock = element('p', 'block-copy-block'), copyUnblock = element('p', 'block-copy-unblock');
    copyBlock.textContent = blockCopy('block-copy-block'); copyUnblock.textContent = blockCopy('block-copy-unblock'); copyUnblock._hidden = true;
    const dialog = tree(element('div', 'block-confirm'), tree(element('div'), tree(element('h2', 'block-title-confirm'), element('span', 'block-verb'), element('span', 'block-name')),
      tree(element('div', 'block-copy'), copyBlock, copyUnblock), tree(element('div'), button('block-cancel', 'Cancel'), button('block-ok', 'Block'))));
    dialog.setAttribute('role', 'alertdialog'); dialog.setAttribute('aria-modal', 'true'); dialog._hidden = true;
    const live = element('p', 'block-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
    overlayNodes.push(dialog, live);
    // MSGR-11.135-DESKTOP: the visible failure line #block-note, modeled ONLY when the shipped markup carries it (the pre-fix
    // renderer has none), with the class, role / aria-live and hidden the markup gives it, so the announcement model hears it
    // exactly as a screen reader would.
    const note = /<p id="block-note"([^>]*)>/.exec(blockHtml);
    if (note) {
      const node = element('p', 'block-note'), attr = (name) => new RegExp(`\\s${name}="([^"]*)"`).exec(note[1])?.[1] ?? null;
      node.className = attr('class') ?? '';
      for (const name of ['role', 'aria-live', 'aria-atomic']) if (attr(name) !== null) node.setAttribute(name, attr(name));
      node._hidden = /\shidden(\s|$)/.test(note[1]);
      overlayNodes.push(node);
    }
  }
  tree(body, tree(element('div'), rail, workspace, page, ...overlayNodes));
  // MSGR-15.7-DESKTOP: every data-* write on the Block confirm and the details section wakes until() and reaches attributeFilter
  // observers (requests.js observes #block-confirm data-acted).
  if (withBlock) for (const id of ['block-confirm', 'block']) {
    const node = byId.get(id), plain = node.dataset;
    node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); attributed(node, k); notify(); return true; } });
  }
  // The two signals: a Proxy on each dataset records every `state` write with what the list / picker then SHOWS.
  const rowView = (row) => {
    // MSGR-22.5-DESKTOP: the bottom line's parts by class (a typing row adds span.row-typing after the preview).
    const [avatar, text] = row.children, [top, bottom] = text.children, [name, time] = top.children;
    const [preview, mention, badge] = ['chat-row-preview', 'chat-row-mention', 'chat-row-badge'].map((c) => bottom.children.find((n) => n.className.split(' ').includes(c)));
    return { title: name.textContent, time: time.textContent, preview: preview.textContent, mention: mention.hidden ? null : mention.textContent,
      unread: badge.hidden ? null : badge.textContent, initials: avatar.textContent, avatar: avatar.className, selected: row.getAttribute('aria-selected'),
      label: row.getAttribute('aria-label') };
  };
  const rowsNode = byId.get('chat-rows');
  const showRows = () => ({ state: rowsNode.dataset.state, rows: rowsNode.children.map(rowView), requests: requests.hidden ? null : requests.textContent,
    compose: compose.disabled ? 'disabled' : 'enabled' });
  const showPicker = () => ({ state: picker.dataset.state, open: !picker.hidden, options: byId.get('picker-list').children.map((o) => o.textContent),
    active: byId.get('picker-list').children.findIndex((o) => o.getAttribute('aria-selected') === 'true'), empty: !byId.get('picker-empty').hidden,
    note: byId.get('picker-note').hidden ? null : byId.get('picker-note').textContent, expanded: compose.getAttribute('aria-expanded') });
  const watch = (node, log, show) => { const plain = node.dataset; node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v);
    if (k === 'state') log.push(show()); attributed(node, k); notify(); return true; } }); };
  watch(rowsNode, signals.rows, showRows); watch(picker, signals.picker, showPicker);
  const transcriptNode = byId.get('transcript');
  const showResults = () => ({ state: results.dataset.state, open: !results.hidden, searching: list.dataset.searching === 'true',
    rows: results.children.map((r) => ({ title: r.children[1].children[0].children[0].textContent, time: r.children[1].children[0].children[1].textContent,
      snippet: r.children[1].children[1].textContent, chatRef: r.dataset.chatRef, messageRef: r.dataset.messageRef, active: r.getAttribute('aria-selected') === 'true' })),
    note: searchNote.hidden ? null : searchNote.textContent });
  const showTranscript = () => ({ state: transcriptNode.dataset.state, target: transcriptNode.dataset.target ?? null,
    // MSGR-34.3-DESKTOP: a time-gap separator is not a message: `messages` lists the message rows only, `separators` the separators.
    messages: transcriptNode.children.filter((m) => m.className !== 'msg-separator').map((m) => ({ ref: m.dataset.messageRef, own: m.className === 'msg-own', highlighted: m.dataset.highlighted === 'true',
      // MSGR-14.9-DESKTOP: a timer-change system row is one line (div.msg-system > span text + span meta), no bubble.
      text: m.dataset.kind === 'system' ? m.children[0].textContent : (m.className === 'msg-own' ? m : m.children[0]).children[0].textContent })),
    ...(!timeGaps ? {} : { separators: transcriptNode.children.filter((m) => m.className === 'msg-separator').map((m) => ({ for: m.dataset.separatorFor, label: m.textContent, role: m.getAttribute('role'), aria: m.getAttribute('aria-label') })) }) });
  const showChatSearch = () => ({ state: chatSearch.dataset.state, open: !chatSearch.hidden, count: byId.get('chat-search-count').textContent,
    expanded: toggleSearch.getAttribute('aria-expanded') });
  watch(results, signals.search, showResults); watch(transcriptNode, signals.transcript, showTranscript); watch(chatSearch, signals.chatSearch, showChatSearch);
  /** MSGR-13.6-DESKTOP: what the requests panel SHOWS (each request's name, avatar initials, Accept label) and the entry row. */
  const showRequestsPanel = () => (withRequests ? { state: byId.get('requests').dataset.state, open: !byId.get('requests').hidden,
    entry: requests.hidden ? null : requests.textContent, expanded: requests.getAttribute('aria-expanded'),
    requests: byId.get('request-rows').children.map((r) => ({ ref: r.dataset.ref, name: r.children[1].textContent, initials: r.children[0].textContent,
      accept: r.children[2] ? r.children[2].getAttribute('aria-label') : null,
      // MSGR-15.8-DESKTOP: the row's Report button (direct requests), after Accept.
      report: r.children[3] ? r.children[3].getAttribute('aria-label') : null })),
    note: byId.get('requests-note').hidden ? null : byId.get('requests-note').textContent } : null);
  if (withRequests) watch(byId.get('requests'), signals.requests, showRequestsPanel);
  // MSGR-15.8-DESKTOP: every data-* write on the Report confirm (state, answer) wakes until().
  if (withRequests) { const node = byId.get('report-confirm'), plain = node.dataset;
    node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } }); }
  // MSGR-13.4-DESKTOP: every data-* write (or delete) on the folder strip, the two menus and the settings section wakes until().
  // MSGR-20.3-DESKTOP: writes also reach attributeFilter observers (sounds.js consumes the completed read action).
  if (folders) for (const id of ['folder-tabs', 'folder-menu', 'row-menu', 'folders', 'folder-delete-confirm', 'folder-undo', 'chat-delete-confirm']) {
    const node = byId.get(id), plain = node.dataset;
    node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); attributed(node, k); notify(); return true; }, deleteProperty: (t, k) => { delete t[k]; attributed(node, k); notify(); return true; } });
  }

  const media = { '(min-width: 900px)': wide, '(max-width: 639.98px)': stacked, '(prefers-color-scheme: light)': false, '(min-width: 1600px)': max4,
    '(prefers-reduced-motion: reduce)': reducedMotion };
  const mediaListeners = {};
  // innerWidth / innerHeight: the modeled window's viewport (MSGR-14.4-DESKTOP quote.js keeps its menu inside it).
  // MSGR-19.3-DESKTOP: window focus / blur fire only through setFocus(); every other window event (MSGR-14.24-DESKTOP
  // voice.js's pagehide) is heard on the document root, where the tests dispatch it.
  const windowListeners = {};
  const window = { innerWidth: 1280, innerHeight: 800, addEventListener: (type, fn) => {
    if (type === 'focus' || type === 'blur') (windowListeners[type] ??= []).push(fn); else root.addEventListener(type, fn); },
    matchMedia: (q) => ({ get matches() { return media[q] ?? false; },
    addEventListener(type, fn) { if (type === 'change') (mediaListeners[q] ??= []).push(fn); } }) };
  const setMedia = (q, value) => { media[q] = value; for (const fn of mediaListeners[q] ?? []) fn({ matches: value, media: q }); };
  class MutationObserver { constructor(fn) { this.fn = fn; }
    observe(target, options) {
      if (options.childList) childObservers.push({ target, fn: this.fn, subtree: options.subtree === true, queued: false });
      if (options.attributeFilter) observers.push({ target, filter: options.attributeFilter, fn: this.fn, queued: false });
    }
    disconnect() {
      for (const list of [childObservers, observers]) for (let i = list.length - 1; i >= 0; i--) if (list[i].fn === this.fn) list.splice(i, 1);
    } }
  class ResizeObserver { constructor(fn) { this.fn = fn; this.targets = new Set(); resizers.push(this); }
    observe(target) { this.targets.add(target); } unobserve(target) { this.targets.delete(target); } disconnect() { this.targets.clear(); } }
  // MSGR-22.5-DESKTOP: the platform IntersectionObserver (`intersection: true`), observed targets kept per observer.
  const intersectors = [];
  class IntersectionObserver { constructor(fn) { this.fn = fn; this.targets = new Set(); intersectors.push(this); }
    observe(target) { this.targets.add(target); } unobserve(target) { this.targets.delete(target); } disconnect() { this.targets.clear(); } }
  /** The platform's intersection step: `nodes` (observed rows) entered (`on`) or left the viewport; one callback per observer. */
  const intersect = (nodes, on) => { for (const o of intersectors) { const entries = nodes.filter((n) => o.targets.has(n)).map((target) => ({ target, isIntersecting: on }));
    if (entries.length > 0) o.fn(entries); } notify(); };
  /** The platform's resize step after a layout change: every ResizeObserver with targets gets one callback. */
  const relayout = () => { for (const r of resizers) if (r.targets.size > 0) r.fn([...r.targets].map((target) => ({ target }))); notify(); };
  const calls = [], gifResourceEvents = []; let inflight = 0;
  // `inflight` counts bridge calls not yet answered (idle() waits on it), so a test can let the dispatcher's writes land first.
  const invoke = async (channel, payload) => {
    const gifLoad = channel === 'attachments.animation' && payload.cancel === false && payload.messageRef !== '';
    if (gifLoad) gifResourceEvents.push({ kind: 'load', ref: payload.requestRef });
    calls.push({ channel, payload: JSON.stringify(payload) }); inflight++; notify();
    try { return await answer(channel, structuredClone(payload)); } finally {
      if (gifLoad) gifResourceEvents.push({ kind: 'settled', ref: payload.requestRef });
      inflight--; notify();
    }
  };
  window.msgr = Object.freeze({ invoke });
  const timers = []; let armedTotal = 0, clock = 0;
  const setTimeout = (fn, ms) => { armedTotal++; timers.push({ fn, ms, at: clock + ms, id: armedTotal }); notify(); return armedTotal; };
  const clearTimeout = (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); };
  let pageHidden = false;
  const document = { body, documentElement: html, getElementById: (id) => byId.get(id) ?? null, createElement: (tag) => element(tag),
    createElementNS: (_ns, tag) => element(tag), createComment: (text) => element('#comment'), addEventListener: (type, fn) => root.addEventListener(type, fn),
    hasFocus: () => windowFocused,
    get activeElement() { return focused; },
    get hidden() { return pageHidden; }, get visibilityState() { return pageHidden ? 'hidden' : 'visible'; } };
  /** The page is hidden (minimized, another tab/space) or shown again: document.hidden, then one visibilitychange. */
  const setHidden = (value) => { pageHidden = Boolean(value); root.dispatch('visibilitychange'); notify(); };
  const setFocus = (value) => { windowFocused = Boolean(value); for (const fn of windowListeners[windowFocused ? 'focus' : 'blur'] ?? []) fn(); notify(); };
  // MSGR-14.10-DESKTOP: the platform's FileReader over the fake File below (readAsDataURL answers in a later microtask, as the
  // platform answers asynchronously; every read is recorded in `reads`, its slice range and size).
  const reads = [];
  class FileReader {
    readAsDataURL(blob) { reads.push({ start: blob.start, size: blob.size }); queueMicrotask(() => { this.result = `data:${blob.type || 'application/octet-stream'};base64,${blob.bytes.toString('base64')}`; this.onload?.(); notify(); }); }
  }
  // getComputedStyle: the two QR colors safety.js reads (MSGR-15.2-DESKTOP), link.css's QR pair.
  const qrColors = { '--link-qr-light': '#EEF1EC', '--link-qr-dark': '#111A00' };
  const getComputedStyle = () => ({ getPropertyValue: (name) => qrColors[name] ?? '' });
  window.crypto = webcrypto;
  // Track actual renderer RGBA allocations and explicit zeroing, independently of the player's private counters.
  const rgbaAllocations = [];
  class RendererRgba extends Uint8ClampedArray {
    static get [Symbol.species]() { return Uint8ClampedArray; }
    constructor(...args) { super(...args); rgbaAllocations.push(this); gifResourceEvents.push({ kind: 'allocate', array: this }); notify(); }
    fill(...args) {
      const result = super.fill(...args);
      if (args.length === 1 && args[0] === 0) gifResourceEvents.push({ kind: 'zero', array: this });
      notify(); return result;
    }
  }
  // MSGR-14.25-DESKTOP: the platform CustomEvent (type, detail, bubbles; isTrusted false: a script made it), for dispatchEvent.
  class CustomEvent { constructor(type, init = {}) { this.type = String(type); this.detail = init.detail ?? null; this.bubbles = init.bubbles === true; this.cancelable = init.cancelable === true;
    this.isTrusted = false; this.defaultPrevented = false; this.target = null; } preventDefault() { if (this.cancelable) this.defaultPrevented = true; } }
  // MSGR-19.3-DESKTOP: performance.now() is the harness's controlled clock (toasts.js measures its remaining time on it).
  const context = vm.createContext({ window, document, MutationObserver, ResizeObserver, setTimeout, clearTimeout, FileReader, atob: globalThis.atob,
    Uint8ClampedArray: RendererRgba, getComputedStyle, CustomEvent, performance: { now: () => clock }, ...(intersection ? { IntersectionObserver } : {}),
    navigator: { mac: { platform: 'MacIntel', userAgentData: { platform: 'macOS' } }, windows: { platform: 'Win32', userAgentData: { platform: 'Windows' } },
      linux: { platform: 'Linux x86_64', userAgentData: { platform: 'Linux' } } }[platform] });
  // multichat.js runs after search.js, as in index.html, so its row-click listener follows ui.js's and search.js's; then transcript.js.
  if (badgeSource !== '') vm.runInContext(badgeSource, context);
  if (shotsSource !== '') vm.runInContext(shotsSource, context);
  if (shortcutsSource !== '') vm.runInContext(shortcutsSource, context); // MSGR-13.9-DESKTOP: after shots-dot.js, before chats.js, as in index.html
  vm.runInContext(uiSource, context); vm.runInContext(chatsSource, context);
  if (search && emojiSource !== '') vm.runInContext(emojiSource, context);
  if (search && gapsSource !== '') vm.runInContext(gapsSource, context); // MSGR-34.3-DESKTOP: loaded right after emoji-only.js, before search.js
  else if (search && !timeGaps) vm.runInContext('Object.defineProperty(window, "msgrTimeGaps", { value: Object.freeze({ place: (nodes) => nodes }) })', context); // the pass-through (see above)
  if (search) vm.runInContext(searchSource, context);
  if (multichat) vm.runInContext(multiSource, context);
  if (folders && foldersSource !== '') vm.runInContext(foldersSource, context);
  if (search && transcriptSource !== '') vm.runInContext(transcriptSource, context);
  if (withRequests && requestsSource !== '') vm.runInContext(requestsSource, context);
  // MSGR-14.1-DESKTOP: with `composer: true` the production composer script (src/renderer/compose.js) runs last, as in index.html;
  // every #composer data-* write (state, sends, draft, saves) wakes until(). MSGR_RENDERER_SRC without a compose.js runs nothing.
  const composerNode = byId.get('composer'), composerData = composerNode.dataset;
  // MSGR-14.16-DESKTOP: the writes reach attributeFilter observers too (preview.js observes data-sends).
  composerNode.dataset = new Proxy(composerData, { set: (t, k, v) => { t[k] = String(v); attributed(composerNode, k); notify(); return true; } });
  if (withComposer && composeSource !== '') vm.runInContext(composeSource, context);
  // MSGR-14.3-DESKTOP: with `typing: true` the production typing-indicator script (src/renderer/typing.js) runs after
  // compose.js, as in index.html; every #typing data-* write (state, ref, polls, phrases) wakes until(), and each one with
  // what the row then SHOWS is logged in signals.typing. MSGR_RENDERER_SRC without a typing.js runs nothing.
  signals.typing = [];
  const typingNode = byId.get('typing') ?? null;
  // `live` is the phrase screen readers have (#typing-live's text), null when empty.
  const showTyping = () => (typingNode ? { hidden: typingNode.hidden, text: byId.get('typing-text').textContent, live: byId.get('typing-live').textContent || null,
    state: typingNode.dataset.state, ref: typingNode.dataset.ref } : null);
  if (typingNode) {
    const plain = typingNode.dataset;
    typingNode.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); signals.typing.push({ key: k, ...showTyping() }); notify(); return true; } });
  }
  if (withTyping && typingSource !== '') vm.runInContext(typingSource, context);
  // MSGR-14.4-DESKTOP: with `quotes: true` the production quote script (src/renderer/quote.js) runs after typing.js, as in
  // index.html; every #composer-quote data-* write wakes until(). MSGR_RENDERER_SRC without a quote.js runs nothing (the pre-fix renderer).
  if (withQuotes) {
    const chip = byId.get('composer-quote'), plain = chip.dataset;
    chip._hidden = true; byId.get('quote-menu')._hidden = true; byId.get('quote-menu-save')._hidden = true; // index.html: Save starts hidden (quote.js shows it for a savable row)
    chip.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } });
    const live = byId.get('quote-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
    if (quoteSource !== '') vm.runInContext(quoteSource, context);
  }
  // MSGR-14.11-DESKTOP: with `viewer: true` the production viewer script runs last, as in index.html.
  signals.viewer = [];
  const viewerNode = byId.get('viewer') ?? null;
  const showViewer = () => (viewerNode ? { state: viewerNode.dataset.state, open: !viewerNode.hidden, note: byId.get('viewer-note').hidden ? null : byId.get('viewer-note').textContent,
    count: byId.get('viewer-count').textContent, prev: !byId.get('viewer-prev').disabled, next: !byId.get('viewer-next').disabled } : null);
  if (viewerNode) watch(viewerNode, signals.viewer, showViewer);
  if (withViewer && viewerSource !== '') vm.runInContext(viewerSource, context);
  const showViewOnce = runViewOnce({ byId, watch, signals, context, source: viewOnceSource }); // MSGR-14.14-DESKTOP: the production view-once script, its data-state writes logged in signals.viewOnce
  if (withGif && gifSource !== '') vm.runInContext(gifSource, context);
  // MSGR-14.16-DESKTOP: with `preview: true` the production link preview script (src/renderer/preview.js) runs after gif.js, as in
  // index.html; every #composer-preview data-* write (state, answers) wakes until(). MSGR_RENDERER_SRC without a preview.js runs nothing.
  if (withPreview) {
    const chip = byId.get('composer-preview'), plain = chip.dataset;
    chip._hidden = true; chip.dataset.state = 'none'; byId.get('composer-preview-remove')._hidden = true;
    byId.get('composer-preview-generate').textContent = 'Generate preview';
    chip.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } });
    if (previewSource !== '') vm.runInContext(previewSource, context);
  }
  // MSGR-14.5-DESKTOP: with `reactions: true` the production reaction script (src/renderer/reactions.js) runs after preview.js, as in
  // index.html; every #reaction-bar / #reaction-picker / #reaction-live data-* write wakes until(). MSGR_RENDERER_SRC without a
  // reactions.js runs nothing for it (the pre-fix renderer).
  if (withReactions) {
    const live = byId.get('reaction-live'), picker = byId.get('reaction-picker');
    byId.get('reaction-bar')._hidden = true; picker._hidden = true;
    byId.get('reaction-bar').setAttribute('role', 'toolbar'); picker.setAttribute('role', 'dialog'); picker.setAttribute('aria-modal', 'true');
    live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
    for (const node of [byId.get('reaction-bar'), picker, live]) { const plain = node.dataset; node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } }); }
    if (reactionsSource !== '') vm.runInContext(reactionsSource, context);
  }
  // MSGR-14.8-DESKTOP: with `pins: true` the production pin script (src/renderer/pins.js) runs after reactions.js, as in index.html;
  // every #conversation-pinned / #pin-replace / #pin-live data-* write wakes until(). MSGR_RENDERER_SRC without a pins.js runs nothing.
  if (withPins) {
    const live = byId.get('pin-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
    for (const id of ['pin-replace', 'quote-menu-pin', 'message-menu-pin']) if (byId.get(id)) byId.get(id)._hidden = true;
    for (const id of ['conversation-pinned', 'conversation-pinned-open', 'pin-replace', 'pin-live']) { const node = byId.get(id), plain = node.dataset; node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } }); }
    if (pinsSource !== '') vm.runInContext(pinsSource, context);
  }
  // MSGR-14.9-DESKTOP: with `timer: true` the production timer script (src/renderer/timer.js) runs after reactions.js, as in
  // index.html; every #conversation-timer-button / #timer-menu / #timers data-* write wakes until(). MSGR_RENDERER_SRC without a
  // timer.js runs nothing for it (the pre-fix renderer).
  if (withTimer) {
    const live = byId.get('timer-live');
    byId.get('conversation-timer-button')._hidden = true; byId.get('timer-menu')._hidden = true; byId.get('timers')._hidden = true;
    byId.get('conversation-timer-button').setAttribute('aria-expanded', 'false'); byId.get('timer-menu').setAttribute('role', 'menu');
    byId.get('timers-options').setAttribute('role', 'radiogroup'); byId.get('timers-status').setAttribute('role', 'status');
    live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
    for (const node of [byId.get('conversation-timer-button'), byId.get('timer-menu'), byId.get('timers')]) {
      const plain = node.dataset; node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } });
    }
    if (timerSource !== '') vm.runInContext(timerSource, context);
  }
  // MSGR-16.1-DESKTOP: with `privacy: true` the production privacy script runs after timer.js, as in index.html; every #privacy
  // data-* write (state, reads, sends) wakes until(). MSGR_RENDERER_SRC without a privacy.js runs nothing (the pre-fix renderer).
  if (withPrivacy && privacySource !== '') vm.runInContext(privacySource, context);
  // MSGR-15.2-DESKTOP: with `safety: true` the production safety-number script runs last, as in index.html; every #safety
  // data-* write (state, loads) wakes until(). MSGR_RENDERER_SRC without a safety.js runs nothing for it (the pre-fix renderer).
  if (withSafety) {
    const node = byId.get('safety'), plain = node.dataset;
    node.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } });
    if (safetySource !== '') vm.runInContext(safetySource, context);
  }
  // MSGR-14.7-DESKTOP: with `deletes: true` the production Delete for me script (src/renderer/delete.js) runs last, as in
  // index.html. MSGR_RENDERER_SRC without a delete.js runs nothing for it (the pre-fix renderer).
  if (withDeletes && deleteSource !== '') vm.runInContext(deleteSource, context);
  // MSGR-19.3-DESKTOP: with `toasts: true` the production toast script runs after delete.js, as in index.html.
  if (withToasts) {
    const region = byId.get('toasts'), plain = region.dataset;
    region.dataset = new Proxy(plain, { set: (t, k, v) => { t[k] = String(v); notify(); return true; } });
    if (toastSource !== '') vm.runInContext(toastSource, context);
  }
  // MSGR-15.7-DESKTOP: with `block: true` the production Block / Unblock script runs after the toasts, as in index.html.
  if (withBlock && blockSource !== '') vm.runInContext(blockSource, context);
  // MSGR-18.3-DESKTOP: with `contactProfile: true` the production contact profile script runs right after block.js, as in index.html.
  if (contactSource !== '') vm.runInContext(contactSource, context);
  // MSGR-14.24-DESKTOP: with `voice: true` the production voice-note controls run last, as in index.html.
  if (withVoice) vm.runInContext(voiceSource, context);
  if (profileSource) {
    for (const node of [body, workspace, byId.get('sync'), byId.get('conversation-avatar')]) {
      node.dataset = new Proxy(node.dataset, { set(t, key, value) { t[key] = String(value); attributed(node, key); notify(); return true; } });
    }
    vm.runInContext(profileSource, context);
  }

  // `ms` (optional) widens the stall bound for a wait behind a real main-process round trip.
  // Bounded and named (a stall detector, never a sleep): 20 s (was the shared 5 s within() default), because an answer behind a wait
  // here can be real libsignal + sealed-store work (an attachment upload) sharing the host with every suite of `npm run check`.
  const until = (ok, name, ms = 20000) => within(new Promise((resolve) => { const w = () => { if (ok()) { waiters.delete(w); resolve(); } }; waiters.add(w); w(); }), name, ms);
  /** The n-th list render (1-based) / picker step. */
  const rendered = async (n) => { await until(() => signals.rows.length >= n, `chat list render ${n}`); return signals.rows[n - 1]; };
  const pickerStep = async (n) => { await until(() => signals.picker.length >= n, `picker step ${n}`); return signals.picker[n - 1]; };
  /** The n-th poll timer (counted over the whole run) has been armed. */
  const armed = (n) => until(() => armedTotal >= n, `chat list poll ${n} armed`);
  const tick = () => { const due = timers.splice(0); for (const t of due) t.fn(); return due.length; };
  /** Every bridge call answered, and still none after the answers' continuations ran (a follow-up call they make counts). */
  const idle = async () => { do { await until(() => inflight === 0, 'every bridge call answered'); await new Promise(setImmediate); } while (inflight !== 0); };
  /** Deadline-aware time for notification tests; tick() retains its legacy "fire the armed timers" semantics. Each due
   * callback and its bridge continuations settle before the next deadline, including timers those continuations re-arm. */
  const advance = async (ms) => {
    const target = clock + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      clock = due.at; timers.splice(timers.indexOf(due), 1); due.fn(); await idle();
    }
    clock = target; await idle();
  };
  const key = (node, k) => node.dispatch('keydown', { key: k });
  /** MSGR-16.1-DESKTOP: Privacy's bounded DISPLAY model over the shipped workspace.css (fixtures/privacy/privacy-dom.mjs). */
  const privacyDisplay = (node, css = privacyCss) => {
    return displayFromCss(node, css);
  };
  /** Native button default action: Enter activates at keydown, Space at keyup; a synthetic key has no trusted default click. */
  const activateButton = (node, key, trusted = true) => {
    if (node.tagName !== 'BUTTON' || node.disabled || !['Enter', ' '].includes(key)) throw new Error('not a button activation');
    node.focus();
    const down = node.dispatch('keydown', { key, isTrusted: trusted });
    if (trusted && key === 'Enter' && !down.defaultPrevented) node.dispatch('click', { isTrusted: true, detail: 0 });
    const up = node.dispatch('keyup', { key, isTrusted: trusted });
    if (trusted && key === ' ' && !down.defaultPrevented && !up.defaultPrevented) node.dispatch('click', { isTrusted: true, detail: 0 });
  };
  const type = (text) => { const f = byId.get('picker-filter'); f.value = text; f.dispatch('input'); };
  const row = (title) => rowsNode.children.find((r) => r.dataset.title === title) ?? null;
  return { by: (id) => byId.get(id), body, workspace, rows: rowsNode, compose, picker, signals, calls, timers, until, rendered, pickerStep, armed, tick, key, activateButton, type, row,
    showRows, showPicker, focused: () => focused, focusCalls, scrolls, root, showResults, showTranscript, showChatSearch, setMedia, columns, conversation,
    scrollWrites, relayout, setHidden, privacyDisplay, rgbaAllocations, gifResourceEvents, setFocus, advance, now: () => clock, toastsLoaded: toastSource !== '', transcriptLoaded: transcriptSource !== '', foldersLoaded: foldersSource !== '',
    showRequestsPanel, requestsLoaded: requestsSource !== '', composeLoaded: composeSource !== '', typingLoaded: typingSource !== '', showTyping, announced, reads,
    privacyLoaded: privacySource !== '', viewerLoaded: viewerSource !== '', reactionsLoaded: reactionsSource !== '', pinsLoaded: pinsSource !== '', timerLoaded: timerSource !== '', gifLoaded: gifSource !== '', previewLoaded: previewSource !== '', showViewer, idle, safetyLoaded: safetySource !== '', quoteLoaded: quoteSource !== '', deleteLoaded: deleteSource !== '', blockLoaded: blockSource !== '', contactLoaded: contactSource !== '', document,
    /** MSGR-14.14-DESKTOP: what #view-once shows now, whether its script loaded, and a bare document event (the preload's `view-once:clear`). */
    showViewOnce, viewOnceLoaded: viewOnceSource !== '', fire: (type) => { root.dispatch(type); notify(); },
    /** MSGR-20.3-DESKTOP: the vm context, so fixtures/sounds/sounds-ui.mjs can add the platform's Audio / focus and run sounds.js last. */
    context,
    /** MSGR-22.5-DESKTOP: the rows titled `titles` entered (`on`) or left the viewport (`intersection: true`). */
    intersect: (titles, on) => intersect(titles.map((t) => row(t)).filter((n) => n !== null), on),
    /** MSGR-14.10-DESKTOP: a dropped or pasted file as the platform's File (name, type, size, slice()). */
    file: (name, type, bytes) => fakeFile(name, type, Buffer.from(bytes), 0),
    /** A drag over then a drop of `files` on `target` (the platform's DataTransfer with types ['Files']); the drop event. */
    drop(target, files) { const dataTransfer = { types: ['Files'], files, dropEffect: 'none' }; target.dispatch('dragover', { dataTransfer }); return target.dispatch('drop', { dataTransfer }); },
    /** A paste of `files` into the composer field (clipboardData.files); the paste event. */
    paste: (files) => byId.get('composer-field').dispatch('paste', { clipboardData: { files } }),
    /** The n-th requests panel step (1-based). */
    requestStep: async (n) => { await until(() => signals.requests.length >= n, `requests step ${n}`); return signals.requests[n - 1]; } };
}
