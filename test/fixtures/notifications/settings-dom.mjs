// TEST BUILD ONLY (MSGR-11.291-DESKTOP): the Settings > Notifications page (src/renderer/notification-settings.js, the production script
// unchanged, in a vm) over a fake DOM that follows the two browser FOCUS rules the older fakes of notification-settings-ui.test.mjs skip:
//   - a trusted mouse click on a <button> FOCUSES it first (Chromium focuses a clicked button, even one with tabIndex -1), then fires `click`;
//   - replaceChildren() that removes document.activeElement leaves focus on <body>.
// It also gives the page a MutationObserver (the script's "Settings was opened" re-read), driven by `reread()`. NAMED GAP: this is element focus and
// tabIndex STATE in a fake DOM, not a measured Electron focus or layout.
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

export const source = await readFile(new URL('../../../src/renderer/notification-settings.js', import.meta.url), 'utf8');

class El {
  constructor(tag, id = '') { Object.assign(this, { tagName: tag.toUpperCase(), id, dataset: {}, children: [], parentNode: null, attrs: new Map(), listeners: new Map(), textContent: '', className: '', type: '', disabled: false, hidden: false, tabIndex: 0 }); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  append(...nodes) { for (const n of nodes) { n.parentNode = this; this.children.push(n); } return this; }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  replaceChildren(...nodes) {
    const doc = this.ownerDocument;
    if (doc && doc.activeElement !== this && this.contains(doc.activeElement)) doc.activeElement = doc.body; // the focused child is removed: focus drops to <body>
    this.children = []; this.append(...nodes);
  }
  closest(selector) { for (let n = this; n; n = n.parentNode) if (selector === '[data-value]' && n.dataset?.value !== undefined) return n; return null; }
  focus() { this.ownerDocument.activeElement = this; }
}
export const labels = 'Name and message\nName only\nNo name or message';
export const status = (over = {}) => ({ schemaVersion: 1, level: 'nameAndMessage', levels: 'nameAndMessage name nothing', labels, state: 'ready', note: '', ...over });
export const unavailableAt = 'Notifications are not available on this computer yet.';

export function page({ answer = status() } = {}) {
  const document = { hidden: false, activeElement: null, byId: new Map(), body: new El('body') };
  document.body.ownerDocument = document; document.body.dataset.view = 'settings'; document.activeElement = document.body;
  const make = (tag, id, parent = document.body) => { const e = new El(tag, id); e.ownerDocument = document; if (id) document.byId.set(id, e); parent.append(e); return e; };
  document.getElementById = (id) => document.byId.get(id) ?? null;
  document.createElement = (tag) => { const e = new El(tag); e.ownerDocument = document; return e; };
  const section = make('section', 'notifications'); section.dataset.state = 'unavailable';
  const options = make('div', 'notifications-options', section); options.hidden = true;
  const said = make('p', 'notifications-status', section); said.textContent = unavailableAt;
  const other = make('input', 'somewhere-else');
  const invokes = [], answers = { 'notifications.status': answer, 'notifications.set': { schemaVersion: 1, done: true, state: 'saved' } };
  const win = { msgr: { invoke: async (channel, payload) => { invokes.push([channel, JSON.parse(JSON.stringify(payload))]); const a = answers[channel]; if (a instanceof Error) throw a; return typeof a === 'function' ? a(payload) : a; } } };
  const observers = [];
  class MutationObserver { constructor(callback) { observers.push(callback); } observe() {} }
  const context = vm.createContext({ document, window: win, Element: El, MutationObserver, Number, Array, String, Object, Promise });
  vm.runInContext(source, context);
  const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
  const fire = async (node, type, event = {}) => {
    const ev = { isTrusted: true, target: node, preventDefault() { this.prevented = true; }, ...event };
    for (const fn of node.listeners.get(type) ?? []) await fn(ev);
    await flush();
    return ev;
  };
  /** A mouse click on `radio`: the browser focuses the button first, then the page's listener on the group hears the bubbled click. */
  const click = (radio, event = {}) => { if (event.isTrusted !== false) radio.focus(); return fire(options, 'click', { target: radio, ...event }); };
  /** What Settings being opened again does: the script's MutationObserver callback, then its one status read. */
  const reread = async () => { for (const cb of observers) cb(); await flush(); };
  return { document, section, options, said, other, invokes, answers, flush, fire, click, reread, radios: () => options.children,
    sets: () => invokes.filter(([c]) => c === 'notifications.set') };
}
