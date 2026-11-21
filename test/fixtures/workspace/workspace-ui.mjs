// TEST BUILD ONLY (MSGR-13.1-DESKTOP): loads the production workspace script (src/renderer/ui.js, verbatim) in a vm
// context over a minimal DOM shaped like src/renderer/index.html: the rail, the workspace regions and slots, and the link
// page's linked-state regions in their real order. It models only what ui.js touches (getElementById, dataset,
// attributes, hidden, textContent, className, appendChild/insertBefore/nextSibling, closest('[role="option"]'), focus,
// bubbling click, createComment, matchMedia with `change` listeners and a MutationObserver over `hidden` and data-*). ui.js is synchronous, so every effect
// is observable as soon as the triggering call returns; nothing waits on time.
// MSGR-12.13-DESKTOP: `onboarding: true` adds the #onboarding section (hidden, as in index.html) beside the workspace; its
// data-state (onboarding.js writes it) is observed like `hidden`, so a test can drive ui.js's onboarding routing alone.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

export async function loadWorkspaceUi({ wide = true, stacked = false, osLight = false, onboarding = false } = {}) {
  const source = await readFile(new URL('../../../src/renderer/ui.js', import.meta.url), 'utf8');
  const byId = new Map(); const observers = []; let focused = null;
  const notify = (node, attributeName) => { for (const o of observers) if (o.target === node && o.filter.includes(attributeName)) o.fn([{ attributeName }]); };
  const element = (tag, id = null, attrs = {}) => {
    const dataset = new Proxy({}, { set: (t, k, v) => { const changed = t[k] !== String(v); t[k] = String(v);
      if (changed && typeof k === 'string') notify(node, `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`); return true; } });
    const node = { tagName: tag, id, dataset, attrs: { ...attrs }, textContent: '', className: '', children: [], parentNode: null,
      listeners: {}, _hidden: false,
      get hidden() { return this._hidden; },
      set hidden(value) { const changed = this._hidden !== Boolean(value); this._hidden = Boolean(value);
        if (changed) for (const o of observers) if (o.target === this && o.filter.includes('hidden')) o.fn([{ attributeName: 'hidden' }]); },
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      appendChild(child) { detach(child); child.parentNode = this; this.children.push(child); return child; },
      // As the DOM does, inserting a node before itself keeps it in place (its next sibling becomes the reference).
      insertBefore(child, ref) { if (ref === child) ref = child.nextSibling; detach(child); const at = ref === null ? this.children.length : this.children.indexOf(ref);
        this.children.splice(at < 0 ? this.children.length : at, 0, child); child.parentNode = this; return child; },
      get nextSibling() { const s = this.parentNode?.children; return s ? s[s.indexOf(this) + 1] ?? null : null; },
      closest(selector) { if (selector !== '[role="option"]') throw new Error(`unsupported selector ${selector}`);
        for (let e = this; e; e = e.parentNode) if (e.attrs?.role === 'option') return e; return null; },
      focus() { focused = this; },
      click() { const event = { target: this }; for (let e = this; e; e = e.parentNode) for (const fn of e.listeners.click ?? []) fn(event); } };
    if (id !== null) byId.set(id, node);
    return node;
  };
  const detach = (child) => { if (child.parentNode) child.parentNode.children.splice(child.parentNode.children.indexOf(child), 1); child.parentNode = null; };
  const tree = (parent, ...kids) => { for (const k of kids) parent.appendChild(k); return parent; };

  const html = element('html'); const body = element('body'); body.dataset.view = 'link'; tree(html, body);
  const ids = (...list) => list.map((id) => element('div', id));
  const rail = tree(element('nav', 'rail'), ...ids('rail-chats', 'rail-calls', 'rail-stories', 'rail-theme', 'rail-settings'));
  const workspace = element('div', 'workspace'); workspace.dataset.pane = 'list'; workspace.dataset.details = 'open';
  // MSGR-11.70-DESKTOP: #ws-update-slot sits between the Messages and footer slots, as in index.html.
  const list = tree(element('aside'), ...ids('ws-banner-slot', 'ws-sync-slot', 'chat-rows', 'ws-delivery-slot', 'ws-update-slot', 'ws-footer-slot'));
  const conversation = tree(element('section'), ...ids('conversation-back', 'conversation-avatar', 'conversation-name', 'conversation-verified',
    'conversation-timer-line', 'conversation-timer', 'conversation-call', 'details-toggle', 'conversation-pinned', 'conversation-pinned-text',
    'conversation-pinned-count', 'composer-field'));
  for (const id of ['conversation-verified', 'conversation-timer-line', 'conversation-call', 'conversation-pinned']) byId.get(id)._hidden = true;
  const details = tree(element('aside', 'details'), ...ids('details-title', 'details-close'));
  byId.get('details-title').textContent = 'Details';
  tree(workspace, list, conversation, details);
  // The link page's real order: banner, the link layout, Messages, Conversations, Updates, footer.
  const page = tree(element('main'), ...ids('idle-banner', 'link-layout', 'delivery', 'sync', 'update', 'idle-footer'));
  for (const id of ['idle-banner', 'delivery', 'sync', 'idle-footer']) byId.get(id)._hidden = true;
  const app = tree(element('div'), rail, workspace);
  if (onboarding) { const section = element('section', 'onboarding'); section._hidden = true; app.appendChild(section); }
  tree(body, tree(app, page));

  // Controlled media queries: setMedia() changes one and fires its `change` listeners synchronously, as a window resize
  // across the breakpoint does.
  const media = { '(min-width: 900px)': wide, '(max-width: 639.98px)': stacked, '(prefers-color-scheme: light)': osLight };
  const mediaListeners = {};
  const window = { matchMedia: (q) => ({ get matches() { return media[q] ?? false; },
    addEventListener(type, fn) { if (type === 'change') (mediaListeners[q] ??= []).push(fn); } }) };
  const setMedia = (q, value) => { media[q] = value; for (const fn of mediaListeners[q] ?? []) fn({ matches: value, media: q }); };
  class MutationObserver { constructor(fn) { this.fn = fn; }
    observe(target, options) { observers.push({ target, filter: options.attributeFilter ?? [], fn: this.fn }); } }
  const document = { body, documentElement: html, getElementById: (id) => byId.get(id) ?? null, createComment: (text) => element('#comment', null, { text }) };
  vm.runInNewContext(source, { window, document, MutationObserver });

  /** A chat row as a later list ticket renders it: a [role="option"] in #chat-rows carrying its data-* (fixture values). */
  const addRow = (data) => { const row = element('button', null, { role: 'option', 'aria-selected': 'false' });
    Object.assign(row.dataset, data); const label = element('span'); row.appendChild(label); byId.get('chat-rows').appendChild(row); return { row, label }; };
  const order = (node) => node.children.map((c) => c.id ?? (c.attrs.text ? `<!--${c.attrs.text}-->` : c.tagName));
  return { by: (id) => byId.get(id), body, html, workspace, page, list, addRow, order, setMedia, focused: () => focused };
}
