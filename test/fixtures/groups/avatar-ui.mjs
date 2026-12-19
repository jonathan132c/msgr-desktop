// MSGR-6.15-DESKTOP (moved here unchanged by MSGR-11.280-DESKTOP so two suites share it): the PRODUCTION src/renderer/group-avatar.js (verbatim,
// in a vm context) over the shipped index.html's markup, every bridge call answered by the production dispatcher over the production group
// service handlers. MSGR-11.280-DESKTOP adds `columns: [[ref, kind], ...]`: an empty #columns (index.html's attributes) plus one preview column per
// entry, built exactly as multichat.js preview() builds one (section.conversation.column.column-preview[data-ref] > header.conversation-head >
// span.avatar[aria-hidden] + .conversation-title + .column-slot + .column-close). The fake DOM delivers attribute mutations only, so a
// #columns childList change is never delivered; tests drive the poll with tick().
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { dispatchCapability } from '../../../dist/main/security.js';
import { createDom } from '../settings/dom.mjs';
import { within } from './state.mjs';

const entry = 'file:///app/dist/renderer/index.html';
export const read = (path) => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');

/** The production group-avatar.js over a fake DOM: a Book club row, an Alice row, the header avatar, the details avatar and #workspace. */
export async function loadAvatarUi(x, refs, { columns = null } = {}) {
  const [html, script] = await Promise.all([read('src/renderer/index.html'), read('src/renderer/group-avatar.js')]);
  const dom = createDom(), body = dom.body;
  body.appendChild(dom.parse(html, '<aside id="chat-list"', 'aside'));
  const header = dom.parse(html, '<span id="conversation-avatar"', 'span'), portrait = dom.parse(html, '<span id="details-avatar"', 'span');
  const workspace = dom.element('div', { id: 'workspace' });
  for (const n of [header, portrait, workspace]) body.appendChild(n);
  // #columns holds the active column (its header avatar is #conversation-avatar, parsed above) and the preview columns; only the previews are
  // built here, as an empty div, because parsing index.html's #columns would register a second #conversation-avatar.
  const columnsNode = columns ? dom.element('div', { id: 'columns', class: 'columns', 'data-region': 'columns', role: 'group', 'aria-label': 'Open chats' }) : null;
  if (columnsNode) body.appendChild(columnsNode);
  body.dataset.view = 'workspace';
  // The platform canvas as far as group-avatar.js paints: getContext('2d') over ONE bitmap, reset by a width / height assignment.
  dom.document.createElement = (tag) => {
    const node = dom.element(tag);
    if (tag === 'canvas') {
      let width = 300, height = 150;
      Object.defineProperty(node, 'width', { get: () => width, set: (v) => { width = Number(v); node.bitmap = null; } });
      Object.defineProperty(node, 'height', { get: () => height, set: (v) => { height = Number(v); node.bitmap = null; } });
      node.bitmap = null;
      node.getContext = (kind) => (kind === '2d' ? { createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (img) => { node.bitmap = Uint8ClampedArray.from(img.data); } } : null);
    }
    return node;
  };
  const rows = dom.byId.get('chat-rows'), inflight = new Set(), timers = [], calls = [], documentListeners = {};
  const addDocumentListener = dom.document.addEventListener;
  dom.document.addEventListener = (type, fn) => { (documentListeners[type] ??= []).push(fn); addDocumentListener(type, fn); };
  const invoke = (channel, payload) => {
    const call = { channel, payload: structuredClone(payload), answer: null }; // `answer` = {state, found, stamp, bytes} once the dispatcher answered
    calls.push(call);
    const answer = (async () => structuredClone(await dispatchCapability(x.handlers, { senderUrl: entry, entrypoint: entry, channel, payload: structuredClone(payload) })))();
    void answer.then((a) => { call.answer = { state: a.state, found: a.found, stamp: a.stamp, bytes: a.rgba?.length ?? 0 }; }, () => undefined);
    const settled = answer.then(() => undefined, () => undefined);
    inflight.add(settled); void settled.then(() => inflight.delete(settled));
    return answer;
  };
  rows.dispatchEvent = (event) => dom.dispatch(rows, event.type, { detail: event.detail });
  const rowFor = (title, ref, kind) => {
    const row = dom.element('div', { class: 'chat-row', 'data-kind': kind, 'data-title': title });
    const avatar = dom.element('span', { class: 'avatar', 'data-profile-ref': ref }); avatar.textContent = title.slice(0, 2).toUpperCase();
    row.appendChild(avatar); row.appendChild(dom.element('span', { class: 'chat-row-text' }));
    return { row, avatar };
  };
  const list = refs.map(([title, ref, kind]) => rowFor(title, ref, kind));
  for (const r of list) rows.appendChild(r.row);
  /** One preview column as multichat.js preview() builds it (the active column is #conversation-avatar's, not one of these). */
  const previewColumn = (ref, kind) => {
    const section = dom.element('section', { class: 'conversation column column-preview', 'data-ref': ref, 'data-kind': kind });
    const head = dom.element('header', { class: 'conversation-head' }), avatar = dom.element('span', { class: 'avatar', 'aria-hidden': 'true' });
    avatar.textContent = 'BO';
    for (const n of [avatar, dom.element('div', { class: 'conversation-title' }), dom.element('span', { class: 'column-slot' }), dom.element('button', { class: 'column-close' })]) head.appendChild(n);
    section.appendChild(head); section.appendChild(dom.element('div', { class: 'transcript' }));
    return { section, avatar };
  };
  const previews = (columns ?? []).map(([ref, kind]) => previewColumn(ref, kind));
  for (const p of previews) columnsNode.appendChild(p.section);
  const context = vm.createContext({ window: { msgr: Object.freeze({ invoke }) }, document: dom.document, setTimeout: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cancelled = true; }, MutationObserver: dom.MutationObserver, atob: globalThis.atob, Promise });
  vm.runInContext(script, context, { filename: 'group-avatar.js' });
  const idle = (name) => within((async () => { for (;;) { while (inflight.size > 0) await Promise.all([...inflight]); await new Promise((r) => setImmediate(r)); if (inflight.size === 0) return; } })(), name);
  const canvases = (node) => node.children.filter((c) => c.localName === 'canvas');
  return { dom, list, rows, header, portrait, workspace, columns: columnsNode, previews, previewColumn, calls, idle, canvases, timers,
    tick() { const due = timers.splice(0).filter((t) => !t.cancelled); for (const t of due) t.fn(); return due.length; },
    announce: () => dom.dispatch(rows, 'msgr:chats', { detail: {} }),
    /** The page's visibility: document.hidden, then the document's visibilitychange listeners (the platform event). */
    setHidden: (v) => { dom.document.hidden = Boolean(v); for (const fn of documentListeners.visibilitychange ?? []) fn({ type: 'visibilitychange' }); } };
}
