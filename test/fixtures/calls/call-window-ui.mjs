// TEST BUILD ONLY (MSGR-15.11-DESKTOP): the PRODUCTION call window script (src/renderer/call-window.js) run verbatim in a vm context over
// fixtures/settings/dom.mjs, built from the SHIPPED src/renderer/call-window.html (header, stage, footer, #call-live). The bridge is the
// SHIPPED call window preload's (src/preload/call-window.cjs, run verbatim): its generic invoke carries the ordinary channels only, and its
// own trusted listeners send call:trusted-camera / call:trusted-switch-camera / calls:trusted-allow, relayed to `invoke` as the channel
// with { trustedCall } (bindWorkspaceCapabilities' rule) and recorded as that channel. Every bridge call is recorded; the script's poll
// timer runs only on tick(); every wait is bounded and named (the call-ui.mjs pattern).
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createDom } from '../settings/dom.mjs';
import { within } from '../settings/settings-ui.mjs';

const repo = new URL('../../../', import.meta.url);
const read = (path) => readFile(new URL(path, repo), 'utf8');

export async function loadCallWindowUi({ invoke }) {
  const html = await read('src/renderer/call-window.html');
  const dom = createDom();
  const createElement = dom.document.createElement;
  dom.document.createElement = (tag) => {
    const node = createElement(tag);
    node.closest = (selector) => { for (let at = node; at; at = at.parentNode) if ((at.className ?? '').split(' ').includes(selector.replace(/^\./, ''))) return at; return null; };
    return node;
  };
  for (const node of [dom.parse(html, '<p id="call-live"', 'p'), dom.parse(html, '<header class="cw-header"', 'header'), dom.parse(html, '<main class="cw-stage"', 'main'),
    dom.parse(html, '<footer class="cw-footer"', 'footer')]) dom.body.appendChild(node);
  const canvas = dom.byId.get('call-picture');
  let width = 0, height = 0;
  Object.defineProperty(canvas, 'width', { get: () => width, set: (v) => { width = Number(v); } });
  Object.defineProperty(canvas, 'height', { get: () => height, set: (v) => { height = Number(v); } });
  canvas.getContext = () => ({ createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => undefined });
  // The video area's box as a layout would measure it (the platform's getBoundingClientRect); a case moves it, then resize() reports it.
  const box = { left: 12, top: 30, width: 320, height: 240 };
  dom.byId.get('call-video-area').getBoundingClientRect = () => ({ ...box });
  const calls = [], inflight = new Set(), timers = [];
  // MSGR-15.12-DESKTOP: the share's two trusted routes (the preload's call:trusted-share-list / call:trusted-share).
  const routed = { 'call:trusted-camera': 'call.camera', 'call:trusted-switch-camera': 'call.switchCamera', 'calls:trusted-allow': 'calls.allow',
    'call:trusted-share-list': 'call.shareList', 'call:trusted-share': 'call.share' };
  const ipcInvoke = (route, payload) => {
    const channel = routed[route] ?? route, trustedCall = Object.hasOwn(routed, route);
    calls.push({ channel, payload: structuredClone(payload), trustedCall });
    const answer = Promise.resolve().then(() => invoke(channel, structuredClone(payload), { trustedCall })).then((v) => structuredClone(v));
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  let bridge = null;
  const preloadListeners = {};
  const preloadDocument = { get hidden() { return dom.document.hidden; }, body: dom.body, getElementById: (id) => dom.byId.get(id) ?? null,
    addEventListener: (type, fn) => { (preloadListeners[type] ??= []).push(fn); } };
  for (const id of ['call-camera', 'call-cameras', 'call-share-sources']) { const node = dom.byId.get(id); node.dispatchEvent = (event) => dom.dispatch(node, event.type, { isTrusted: false }); }
  vm.runInNewContext(await read('src/preload/call-window.cjs'), { require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
    ipcRenderer: { invoke: ipcInvoke } }), document: preloadDocument, Event: class { constructor(type) { this.type = type; } }, Date }, { filename: 'call-window.cjs' });
  for (const fn of preloadListeners.DOMContentLoaded ?? []) fn({ type: 'DOMContentLoaded' });
  const window = { msgr: bridge };
  const observers = [];
  class ResizeObserver { constructor(fn) { this.fn = fn; observers.push(this); } observe() {} disconnect() {} }
  const context = vm.createContext({ window, document: dom.document, ResizeObserver, Promise, atob, Uint8ClampedArray, queueMicrotask,
    setTimeout: (fn) => { const t = { fn, cancelled: false }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.cancelled = true; } });
  const source = await read('src/renderer/call-window.js');
  vm.runInContext(source, context, { filename: 'call-window.js' });
  const by = (id) => dom.byId.get(id) ?? null;
  const idle = (name) => within((async () => {
    for (let turn = 0; turn < 3; turn++) {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await new Promise((resolve) => setImmediate(resolve));
    }
  })(), name);
  // MSGR-11.282-DESKTOP: `settle: false` runs the due poll without waiting for the bridge to go idle (a deferred calls.allow may still be pending).
  const tick = async (name = 'poll', { settle = true } = {}) => { const due = timers.splice(0).filter((t) => !t.cancelled); for (const t of due) t.fn(); if (settle) await idle(name); };
  /** A trusted click is a real one: the document hears the primary-button press and release on the node first (the preload's rule). */
  // MSGR-11.282-DESKTOP: `settle: false` dispatches the whole click but does NOT wait for the bridge to go idle (a deferred calls.allow may be pending).
  const click = async (node, { untrusted = false, settle = true } = {}) => {
    if (!untrusted) {
      for (const fn of preloadListeners.pointerdown ?? []) fn({ type: 'pointerdown', isTrusted: true, button: 0, composedPath: () => [node] });
      for (const fn of preloadListeners.pointerup ?? []) fn({ type: 'pointerup', isTrusted: true, button: 0, composedPath: () => [node] });
      for (const fn of preloadListeners.click ?? []) fn({ type: 'click', isTrusted: true, target: node });
    }
    dom.dispatch(node, 'click', { isTrusted: !untrusted });
    if (settle) await idle('clicked');
  };
  const shows = () => ({ peer: by('call-peer').textContent, state: by('call-state').textContent, live: by('call-live').textContent, note: by('call-note').textContent,
    mute: { name: by('call-mute').getAttribute('aria-label'), pressed: by('call-mute').getAttribute('aria-pressed'), disabled: by('call-mute').disabled },
    camera: dom.visible(by('call-camera')) ? by('call-camera').getAttribute('aria-label') : null, choose: dom.visible(by('call-camera-choose')), area: dom.visible(by('call-video-area')),
    // MSGR-11.285-DESKTOP nit 4: `leave` is Leave's ACCESSIBLE NAME (it is icon-only while live); `leaveText` is its visible text (only an ended call's Close).
    leave: by('call-leave').getAttribute('aria-label'), leaveText: by('call-leave-text')?.textContent ?? null, bodyState: dom.body.dataset.state });
  /** A layout change of the observed area: every ResizeObserver callback runs, then idle. */
  const resize = async () => { for (const o of observers) o.fn([]); await idle('resized'); };
  await idle('call-window.js loaded (its first call.status answered, the poll armed)');
  return { dom, by, idle, tick, click, shows, calls, source, window, box, resize };
}
