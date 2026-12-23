// TEST BUILD ONLY (MSGR-33.11-DESKTOP): loads the production renderer script src/renderer/screenshot-lock.js verbatim into a vm context
// over a minimal DOM shaped like index.html's conversation (header, #transcript, #screenshot-lock-card, #screenshot-banner, the composer),
// the chat rows and the two switches. It models only what the script touches: getElementById, dataset, attributes, hidden / disabled,
// textContent, children (document order is the array order of `order`), bubbling click events with `isTrusted`, document.hidden +
// visibilitychange and CONTROLLED timers (tick()). The bridge is `answer(channel, payload)`; every call is recorded. The DOM does no
// layout: presence, order and hidden state are what it can prove; the measured geometry is not claimed here. MSGR_RENDERER_SRC (a directory)
// replaces src/renderer as the script source, so the pre-fix renderer (no such file) can be run against this suite.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

class Element {
  constructor(id, tag = 'div') {
    this.id = id; this.tagName = tag.toUpperCase(); this.hidden = false; this.disabled = false; this.children = []; this.parentNode = null;
    this.dataset = {}; this.attributes = new Map(); this.listeners = new Map(); this._text = '';
    this.className = ''; this.style = {}; this.offsetTop = 0; this.offsetHeight = 0; // MSGR-33.12: the cover's CSSOM top reads the header's box
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  addEventListener(type, fn) { (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)).push(fn); }
  append(child) { child.parentNode = this; this.children.push(child); }
  // MSGR-16.3-DESKTOP: the few tree operations screenshot-lock.js's locked-column note and kept-transcript removal use.
  get nextSibling() { const p = this.parentNode, i = p ? p.children.indexOf(this) : -1; return i < 0 ? null : p.children[i + 1] ?? null; }
  insertBefore(child, ref) { child.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(child); else this.children.splice(i, 0, child); }
  remove() { const p = this.parentNode; if (p) { const i = p.children.indexOf(this); if (i >= 0) p.children.splice(i, 1); } this.parentNode = null; }
  replaceChildren(...nodes) { for (const c of this.children) c.parentNode = null; this.children.length = 0; for (const n of nodes) this.append(n); }
  removeAttribute(name) { this.attributes.delete(name); }
  /** MSGR-11.289-DESKTOP: the DOM's synchronous dispatch to the TARGET's own listeners for event.type (no bubbling); screenshot-lock.js's lane handshake and refresh use it. */
  dispatchEvent(event) { for (const fn of this.listeners.get(event.type) ?? []) fn(event); return true; }
  /** A bubbling event: the target's listeners, then each ancestor's. Resolves once every async listener settled. */
  async dispatch(type, { isTrusted = true, ...init } = {}) {
    const event = { type, isTrusted, target: this, ...init }, pending = [];
    for (let node = this; node; node = node.parentNode) for (const fn of node.listeners.get(type) ?? []) pending.push(fn(event));
    await Promise.all(pending);
  }
}

/** MSGR-11.289-DESKTOP: the part of CustomEvent the script builds (a type and a detail). */
class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail ?? null; } }

/** The page: `order` is the conversation column's DOM order (what "above the composer" is judged on). */
// MSGR-11.289-DESKTOP: the optional `lane` {readWindow, reconcile} answers the `msgr:arrivals-lane` handshake on #transcript exactly as search.js does (it fills
// event.detail); without it no listener exists and the page is what it was before.
export async function loadScreenshotUi(answer, { rowsOnPage = true, focused: startFocused = true, lane = null } = {}) {
  const dir = process.env.MSGR_RENDERER_SRC ? pathToFileURL(`${process.env.MSGR_RENDERER_SRC.replace(/\/$/, '')}/`) : new URL('../../../src/renderer/', import.meta.url);
  const source = await readFile(new URL('screenshot-lock.js', dir), 'utf8').catch(() => '');
  const byId = new Map(), el = (id, tag) => { const e = new Element(id, tag); byId.set(id, e); return e; };
  const conversation = el('conversation', 'section'), rows = el('chat-rows'), columns = el('columns');
  columns.append(conversation);
  const names = ['conversation-head', 'transcript', 'transcript-jump', 'screenshot-lock-card', 'screenshot-lock-title', 'screenshot-lock-body', 'composer-quote',
    'composer-preview', 'screenshot-banner', 'composer-note', 'composer'];
  for (const id of names) el(id, id === 'screenshot-banner' || id.endsWith('title') || id.endsWith('body') || id === 'composer-note' ? 'p' : 'div');
  for (const id of ['transcript-jump', 'composer-quote', 'composer-preview', 'composer-note', 'screenshot-lock-card', 'screenshot-banner']) byId.get(id).hidden = true;
  const order = ['conversation-head', 'transcript', 'transcript-jump', 'screenshot-lock-card', 'composer-quote', 'composer-preview', 'screenshot-banner', 'composer-note', 'composer'];
  for (const id of order) conversation.append(byId.get(id));
  byId.get('conversation-head').className = 'conversation-head'; byId.get('conversation-head').offsetTop = 0; byId.get('conversation-head').offsetHeight = 56;
  byId.get('screenshot-lock-card').append(byId.get('screenshot-lock-title')); byId.get('screenshot-lock-card').append(byId.get('screenshot-lock-body'));
  const direct = el('contact-profile-shots', 'button'), group = el('group-shots-switch', 'button'), groupBox = el('group-shots'), note = el('group-shots-note', 'p');
  direct.disabled = true; group.disabled = true; groupBox.hidden = true; note.hidden = true; direct.setAttribute('aria-checked', 'false'); group.setAttribute('aria-checked', 'false');
  groupBox.append(group);
  // MSGR-33.12: `window` is an event target (blur / focus), `document` also takes keydown / keyup and answers hasFocus() and createElement().
  let focused = startFocused;
  const calls = [], timers = [], document = new Element('document'), window = Object.assign(new Element('window'), { msgr: { invoke: async (channel, payload) => { calls.push({ channel, payload }); return answer(channel, payload); } } });
  Object.assign(document, { hidden: false, getElementById: (id) => byId.get(id) ?? null, hasFocus: () => focused, createElement: (tag) => new Element('', tag) });
  if (lane) byId.get('transcript').addEventListener('msgr:arrivals-lane', (event) => { Object.assign(event.detail, lane); });
  const context = vm.createContext({ document, window, console, Promise, String, Array, Number, Symbol, Object, Set, Math, CustomEvent,
    setTimeout: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.cancelled = true; } });
  if (rowsOnPage) vm.runInContext(source, context);
  // Settled = no bridge call started and none answered for several event-loop turns (a real dispatcher answer takes more than one turn).
  let answered = 0, inflight = 0;
  const inner = window.msgr.invoke;
  // A request made inside the vm context has that realm's Object.prototype, which the production dispatcher (rightly) refuses as not a plain record:
  // the bridge (Electron's structured clone) hands main a plain copy, so this fake does too.
  window.msgr.invoke = async (channel, payload) => { inflight++; try { return await inner(channel, JSON.parse(JSON.stringify(payload))); } finally { inflight--; answered++; } };
  const settle = async () => {
    for (let quiet = 0, last = -1; quiet < 6;) {
      await new Promise((resolve) => setImmediate(resolve));
      const now = calls.length * 1000 + answered;
      quiet = now === last && inflight === 0 ? quiet + 1 : 0; last = now;
    }
  };
  const select = (ref) => {
    for (const r of rows.children) r.setAttribute('aria-selected', 'false');
    let row = rows.children.find((r) => r.dataset.ref === ref);
    if (!row) { row = new Element(`row-${ref}`, 'button'); row.dataset.ref = ref; rows.append(row); }
    row.setAttribute('aria-selected', 'true');
    return row;
  };
  return { by: (id) => byId.get(id), conversation, rows, calls, source, order, settle, select, document,
    /** A trusted (or forged) click on the chat rows' selected row, then the script's ask. */
    async choose(ref, isTrusted = true) { const row = select(ref); await row.dispatch('click', { isTrusted }); await settle(); },
    /** Fires every armed, not cancelled timer once (the script's poll), then settles. */
    async tick() { const due = timers.splice(0).filter((t) => !t.cancelled); for (const t of due) t.fn(); await settle(); },
    armed: () => timers.filter((t) => !t.cancelled).length,
    setHidden(value) { document.hidden = value; return document.dispatch('visibilitychange'); },
    // MSGR-33.12: the window loses / regains focus, a key goes down / up, and preview columns (each a section carrying data-ref and a header)
    // are put in #columns beside the active conversation (refs [] removes them).
    columns,
    blur() { focused = false; return window.dispatch('blur'); },
    focus() { focused = true; return window.dispatch('focus'); },
    key(type, init = {}) { return document.dispatch(type, { key: '', code: '', metaKey: false, shiftKey: false, ctrlKey: false, isTrusted: true, ...init }); },
    // MSGR-16.3-DESKTOP: `kept` > 0 gives each preview column a `.transcript` log holding that many kept message nodes (multichat.js keeps the moved transcript there).
    openColumns(refs, kept = 0) {
      columns.children.splice(0, columns.children.length, conversation);
      for (const ref of refs) {
        const node = new Element(`column-${ref}`, 'section'), head = new Element(`head-${ref}`, 'header'), log = new Element(`log-${ref}`, 'div');
        node.className = 'conversation column column-preview'; node.dataset.ref = ref; head.className = 'conversation-head'; head.offsetHeight = 56; log.className = 'transcript';
        for (let i = 0; i < kept; i++) { const m = new Element(`msg-${ref}-${i}`, 'div'); m.className = 'msg'; m.textContent = `kept ${i}`; log.append(m); }
        node.append(head); node.append(log); node.parentNode = columns; columns.children.push(node);
      }
    } };
}
