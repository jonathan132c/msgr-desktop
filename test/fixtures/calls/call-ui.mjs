// TEST BUILD ONLY (MSGR-15.9-DESKTOP): the PRODUCTION call script (src/renderer/call.js) run verbatim in a vm context over
// fixtures/settings/dom.mjs, built from the SHIPPED index.html: the conversation header (<header class="conversation-head">,
// holding #call-place), the call card (#call-panel) and #call-live. The chat list is one #chat-rows container whose rows a case
// adds (data-ref, data-kind, aria-selected, as chats.js / ui.js write them) and selects with a trusted click, as ui.js's own row
// listener hears it. The canvas is the platform's as far as call.js paints the peer's picture (getContext('2d'),
// createImageData / putImageData over ONE bitmap; a width or height assignment resets it). The bridge is `invoke` (a case
// routes it through the production dispatcher, given { trustedCall }); the bridge object and the Call / Accept listeners are the
// shipped preload's; every bridge call is recorded; call.js's poll timer runs only on tick();
// every wait is bounded and named.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createDom } from '../settings/dom.mjs';
import { within } from '../settings/settings-ui.mjs';

const repo = new URL('../../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');

export async function loadCallUi({ invoke = null } = {}) {
  const html = await read('src/renderer/index.html');
  const dom = createDom();
  // MSGR-15.10-DESKTOP: the camera list's rows are made by call.js (createElement) and the preload finds one with Element.closest(.class).
  const createElement = dom.document.createElement;
  dom.document.createElement = (tag) => {
    const node = createElement(tag);
    node.closest = (selector) => { for (let at = node; at; at = at.parentNode) if ((at.className ?? '').split(' ').includes(selector.replace(/^\./, ''))) return at; return null; };
    return node;
  };
  const header = dom.parse(html, '<header class="conversation-head"', 'header');
  const panel = dom.parse(html, '<section id="call-panel"', 'section'), live = dom.parse(html, '<p id="call-live"', 'p');
  const rows = dom.element('div', { id: 'chat-rows', role: 'listbox' });
  for (const node of [panel, live, rows, header]) dom.body.appendChild(node);
  dom.body.dataset.view = 'workspace';
  const canvas = dom.byId.get('call-picture');
  let width = 0, height = 0;
  Object.defineProperty(canvas, 'width', { get: () => width, set: (v) => { width = Number(v); canvas.bitmap = null; } });
  Object.defineProperty(canvas, 'height', { get: () => height, set: (v) => { height = Number(v); canvas.bitmap = null; } });
  canvas.bitmap = null; canvas.paints = 0;
  canvas.getContext = (kind) => (kind === '2d' ? { createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (img) => { canvas.bitmap = Uint8ClampedArray.from(img.data); canvas.paints++; } } : null);
  const calls = [], inflight = new Set(), timers = [];
  // The bridge is the SHIPPED preload's (src/preload/preload.cjs, run verbatim): its invoke refuses call.place / call.accept, and
  // its own trusted listeners send the routes call:trusted-place / call:trusted-accept, relayed as the channel with trustedCall
  // (bindWorkspaceCapabilities' rule) and recorded as that channel.
  // MSGR-15.10-DESKTOP: the camera routes (the toggle and a row of the call card's camera list) are trusted the same way.
  const routed = { 'call:trusted-place': 'call.place', 'call:trusted-accept': 'call.accept', 'call:trusted-camera': 'call.camera', 'call:trusted-switch-camera': 'call.switchCamera',
    'calls:trusted-allow': 'calls.allow' }; // MSGR-15.14's in-context consent route, the Choose camera press (recorded as the channel)
  const ipcInvoke = (route, payload) => {
    const channel = routed[route] ?? route, trustedCall = Object.hasOwn(routed, route);
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = Promise.resolve().then(() => invoke(channel, structuredClone(payload), { trustedCall })).then((v) => structuredClone(v));
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  let bridge = null;
  const preloadListeners = {};
  const preloadDocument = { get hidden() { return dom.document.hidden; }, body: dom.body, getElementById: (id) => dom.byId.get(id) ?? null,
    addEventListener: (type, fn) => { (preloadListeners[type] ??= []).push(fn); } };
  for (const id of ['call-place', 'call-accept', 'call-video', 'call-camera', 'call-cameras']) { const node = dom.byId.get(id); node.dispatchEvent = (event) => dom.dispatch(node, event.type, { isTrusted: false }); }
  if (invoke) {
    vm.runInNewContext(await read('src/preload/preload.cjs'), { require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
      ipcRenderer: { invoke: ipcInvoke } }), document: preloadDocument, Event: class { constructor(type) { this.type = type; } } }, { filename: 'preload.cjs' });
    for (const fn of preloadListeners.DOMContentLoaded ?? []) fn({ type: 'DOMContentLoaded' });
  }
  const window = bridge ? { msgr: bridge } : {};
  // MSGR-15.10-DESKTOP: the platform's ResizeObserver as far as call.js uses it (observe); resize() fires every observer, as a reflow would.
  const observers = [];
  class ResizeObserver { constructor(fn) { this.fn = fn; observers.push(this); } observe() {} disconnect() {} }
  const context = vm.createContext({ window, document: dom.document, MutationObserver: dom.MutationObserver, ResizeObserver, Promise, atob, Uint8ClampedArray, queueMicrotask,
    setTimeout: (fn) => { const t = { fn, cancelled: false }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.cancelled = true; } });
  vm.runInContext(await read('src/renderer/call.js'), context, { filename: 'call.js' });
  const by = (id) => dom.byId.get(id) ?? null;
  /** Every bridge call answered and the script's reactions run (microtasks, one macrotask turn), bounded and named. */
  const idle = (name) => within((async () => {
    for (let turn = 0; turn < 3; turn++) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
    }
  })(), name);
  /** call.js's next poll (its armed timer), then idle. */
  const tick = async (name = 'poll') => { const due = timers.splice(0).filter((t) => !t.cancelled); for (const t of due) t.fn(); await idle(name); };
  /** One chat row as chats.js renders it; `select` marks it as ui.js does on its click and dispatches the trusted click. */
  const row = (ref, kind) => { const r = dom.element('div', { role: 'option', 'aria-selected': 'false', 'data-ref': ref, 'data-kind': kind }); rows.appendChild(r); return r; };
  const select = async (r) => { for (const other of rows.children) other.setAttribute('aria-selected', String(other === r)); dom.dispatch(r, 'click', { isTrusted: true }); await idle('selected'); };
  /** A trusted click is a real one: the document hears the primary-button press and release on the node first (the preload's rule). */
  // MSGR-11.282-DESKTOP: `settle: false` dispatches the whole click but does NOT wait for the bridge to go idle, so a second trusted click can land
  // while a deferred answer (a pending calls.allow) is still in flight.
  const click = async (node, { untrusted = false, settle = true } = {}) => {
    if (!untrusted) {
      for (const fn of preloadListeners.pointerdown ?? []) fn({ type: 'pointerdown', isTrusted: true, button: 0, composedPath: () => [node] });
      for (const fn of preloadListeners.pointerup ?? []) fn({ type: 'pointerup', isTrusted: true, button: 0, composedPath: () => [node] });
    }
    // The preload's own capture-phase click listener (the Choose gesture of calls.allow) hears a real click before the node does.
    if (!untrusted) for (const fn of preloadListeners.click ?? []) fn({ type: 'click', isTrusted: true, target: node });
    dom.dispatch(node, 'click', { isTrusted: !untrusted });
    if (settle) await idle('clicked');
  };
  const shows = () => ({ place: dom.visible(by('call-place')) ? (by('call-place').disabled ? 'disabled' : 'enabled') : 'hidden', panel: dom.visible(panel),
    peer: by('call-peer').textContent, initials: dom.visible(by('call-initials')) ? by('call-initials').textContent : null, picture: dom.visible(canvas),
    state: by('call-state').textContent, accept: dom.visible(by('call-accept')), mute: dom.visible(by('call-mute')) ? by('call-mute').textContent : null,
    end: dom.visible(by('call-end')) ? by('call-end').textContent : null, live: live.textContent });
  /** MSGR-15.10-DESKTOP: the video controls as the card shows them. */
  const video = () => ({ place: dom.visible(by('call-video')) ? (by('call-video').disabled ? 'disabled' : 'enabled') : 'hidden', area: dom.visible(by('call-video-area')),
    camera: dom.visible(by('call-camera')) ? by('call-camera').textContent : null, choose: dom.visible(by('call-camera-choose')), list: dom.visible(by('call-cameras')),
    options: by('call-cameras').children.map((o) => [o.textContent, o.getAttribute('aria-selected'), o.dataset.ref]) });
  /** A layout change of the observed area: every ResizeObserver callback runs, then idle. */
  const resize = async () => { for (const o of observers) o.fn([]); await idle('resized'); };
  /** MSGR-15.11-DESKTOP: the card's mode (card | banner) and which of its controls it shows. */
  const banner = () => ({ mode: panel.dataset.mode ?? null, ret: dom.visible(by('call-return')) ? by('call-return').textContent : null, mute: dom.visible(by('call-mute')), camera: dom.visible(by('call-camera')),
    choose: dom.visible(by('call-camera-choose')), area: dom.visible(by('call-video-area')), accept: dom.visible(by('call-accept')), end: dom.visible(by('call-end')) ? by('call-end').textContent : null,
    peer: by('call-peer').textContent, state: by('call-state').textContent, panel: dom.visible(panel) });
  await idle('call.js loaded (its first call.status answered, the poll armed)');
  return { dom, by, idle, tick, row, select, click, shows, video, calls, canvas, window, resize, banner };
}
