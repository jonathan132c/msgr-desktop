// TEST BUILD ONLY (MSGR-15.9-DESKTOP): the PRODUCTION call script (src/renderer/call.js) run verbatim in a vm context over
// fixtures/settings/dom.mjs, built from the SHIPPED index.html: the conversation header (<header class="conversation-head">,
// holding #call-place), the call card (#call-panel) and #call-live. The chat list is one #chat-rows container whose rows a case
// adds (data-ref, data-kind, aria-selected, as chats.js / ui.js write them) and selects with a trusted click, as ui.js's own row
// listener hears it. The canvas is the platform's as far as call.js paints the peer's picture (getContext('2d'),
// createImageData / putImageData over ONE bitmap; a width or height assignment resets it). The bridge is `invoke` (a case
// routes it through the production dispatcher); every bridge call is recorded; call.js's poll timer runs only on tick();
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
  const bridge = invoke && Object.freeze({ invoke: (channel, payload) => {
    calls.push({ channel, payload: structuredClone(payload) });
    const answer = Promise.resolve().then(() => invoke(channel, structuredClone(payload))).then((v) => structuredClone(v));
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  } });
  const window = bridge ? { msgr: bridge } : {};
  const context = vm.createContext({ window, document: dom.document, MutationObserver: dom.MutationObserver, Promise, atob, Uint8ClampedArray, queueMicrotask,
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
  const click = async (node, { untrusted = false } = {}) => { dom.dispatch(node, 'click', { isTrusted: !untrusted }); await idle('clicked'); };
  const shows = () => ({ place: dom.visible(by('call-place')) ? (by('call-place').disabled ? 'disabled' : 'enabled') : 'hidden', panel: dom.visible(panel),
    peer: by('call-peer').textContent, initials: dom.visible(by('call-initials')) ? by('call-initials').textContent : null, picture: dom.visible(canvas),
    state: by('call-state').textContent, accept: dom.visible(by('call-accept')), mute: dom.visible(by('call-mute')) ? by('call-mute').textContent : null,
    end: dom.visible(by('call-end')) ? by('call-end').textContent : null, live: live.textContent });
  await idle('call.js loaded (its first call.status answered, the poll armed)');
  return { dom, by, idle, tick, row, select, click, shows, calls, canvas };
}
