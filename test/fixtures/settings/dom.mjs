// TEST BUILD ONLY (MSGR-16.12-DESKTOP): a small DOM fake built from PRODUCTION index.html markup, for running the shipped renderer
// scripts verbatim in a node:vm context. It models what the settings scripts use and the tests measure: elements parsed from the
// shipped markup (tags, ids, attributes, text), attribute-backed hidden / disabled / dataset (a data-* write is an attribute
// write), textContent (setting it replaces the children, as the DOM does), createElement / appendChild, bubbling events whose
// isTrusted the test chooses, keyboard focus (document.activeElement, moved only by focus()), and MutationObserver over
// attribute writes (delivered in a microtask, as the real one). Visibility is MEASURED as the element and every ancestor not
// hidden; settings.css's [hidden] rules are pinned separately against the shipped stylesheet.
// MSGR-11.172-DESKTOP: a minimal MEASURED page layout for main.link-page, the document being the scroll container in the
// settings view (settings.css): its children stack from the page padding, each `heights[id] ?? defaultHeight` px tall, 0 while
// hidden (itself or an ancestor), the settings column 0 (it sits in its own grid column beside the sections) and .link-layout 0
// in the settings view (workspace.css). getBoundingClientRect() is that offset minus the document's scrollTop (a nested node
// reports its page-level block's box); scrollIntoView() and scrollTo() clamp scrollTop to the page's end and, only when it moved,
// deliver ONE 'scroll' event to the document's listeners in a microtask (the browser's next frame), as a real scroll does.
const pagePadding = 48, defaultHeight = 240, viewportHeight = 600;
const voids = new Set(['input', 'br', 'img', 'meta', 'link', 'hr']);
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attrsOf = (text) => Object.fromEntries([...text.matchAll(/([a-zA-Z:-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], decode(m[2] ?? '')]));
const camel = (name) => name.slice(5).replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
const kebab = (key) => `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

export function createDom() {
  const byId = new Map(), observers = [];
  const document = { activeElement: null, hidden: false, focused: [] };
  const notify = (target, name) => {
    for (const o of observers) {
      if (o.target !== target || (o.options.attributeFilter && !o.options.attributeFilter.includes(name))) continue;
      queueMicrotask(() => o.fn([{ type: 'attributes', attributeName: name, target }], o.observer));
    }
  };
  const element = (tag, attrs = {}) => {
    let own = '';
    const node = {
      tagName: tag.toUpperCase(), localName: tag, attrs: { ...attrs }, children: [], parentNode: null, listeners: {},
      get id() { return this.attrs.id ?? ''; },
      get className() { return this.attrs.class ?? ''; }, set className(v) { this.setAttribute('class', v); },
      get hidden() { return 'hidden' in this.attrs; }, set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); },
      get disabled() { return 'disabled' in this.attrs; }, set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); },
      get textContent() { return [own, ...this.children.map((c) => c.textContent)].filter((t) => t !== '').join(' '); },
      set textContent(v) { for (const c of this.children) c.parentNode = null; this.children = []; own = String(v); },
      appendText(t) { own = own === '' ? t : `${own} ${t}`; },
      hasAttribute(k) { return k in this.attrs; }, getAttribute(k) { return this.attrs[k] ?? null; },
      setAttribute(k, v) { const was = this.attrs[k]; this.attrs[k] = String(v); if (k === 'id') byId.set(String(v), this); if (was !== this.attrs[k]) notify(this, k); },
      removeAttribute(k) { if (k in this.attrs) { delete this.attrs[k]; notify(this, k); } },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      appendChild(child) { child.parentNode = this; this.children.push(child); if (child.id) byId.set(child.id, child); return child; },
      // MSGR-30.3-DESKTOP: the platform's ParentNode.append(...nodes) and ChildNode.remove(), as verified-badge.js uses them.
      append(...kids) { for (const kid of kids) this.appendChild(kid); },
      remove() { const parent = this.parentNode; if (parent) parent.children.splice(parent.children.indexOf(this), 1); this.parentNode = null; },
      contains(other) { for (let at = other; at; at = at.parentNode) if (at === this) return true; return false; },
      focus() { document.activeElement = this; document.focused.push(this); },
      scrollIntoView() { this.scrolled = (this.scrolled ?? 0) + 1; const block = blockOf(this); if (block) scrollTo(offsetOf(block)); },
      getBoundingClientRect() {
        const block = blockOf(this);
        const top = this === pageRoot() ? -scroll.top : block ? offsetOf(block) - scroll.top : 0, height = block ? heightOf(block) : 0;
        return { top, bottom: top + height, height, left: 0, right: 0, width: 0 };
      },
      // MSGR-23.4-DESKTOP: as HTMLElement.click(), a SCRIPT-made click (isTrusted false) that bubbles.
      click() { dispatch(this, 'click', { isTrusted: false }); },
    };
    node.dataset = new Proxy({}, {
      get: (_t, key) => (typeof key === 'string' ? node.attrs[kebab(key)] : undefined),
      set: (_t, key, value) => { node.setAttribute(kebab(String(key)), value); return true; },
      deleteProperty: (_t, key) => { node.removeAttribute(kebab(String(key))); return true; },
      has: (_t, key) => typeof key === 'string' && kebab(key) in node.attrs,
      ownKeys: () => Object.keys(node.attrs).filter((k) => k.startsWith('data-')).map(camel),
      getOwnPropertyDescriptor: (_t, key) => (typeof key === 'string' && kebab(key) in node.attrs
        ? { enumerable: true, configurable: true, value: node.attrs[kebab(key)] } : undefined),
    });
    if (node.id) byId.set(node.id, node);
    return node;
  };
  /** Parses one balanced fragment of the shipped markup (from `<tag ...` to its closing tag) into elements; returns its root. */
  const parse = (html, startMarker, endTag) => {
    const start = html.indexOf(startMarker), end = html.indexOf(`</${endTag}>`, start);
    if (start < 0 || end < 0) throw new Error(`index.html has no ${startMarker}`);
    const stack = [];
    let root = null;
    for (const m of html.slice(start, end + endTag.length + 3).matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"]|"[^"]*")*)>([^<]*)/g)) {
      const [, closing, tag, rest, text] = m;
      if (closing) stack.pop();
      else {
        const node = element(tag.toLowerCase(), attrsOf(rest.replace(/\/$/, '')));
        if (stack.length) stack[stack.length - 1].appendChild(node); else root = node;
        if (!voids.has(tag.toLowerCase()) && !rest.endsWith('/')) stack.push(node);
      }
      const top = stack[stack.length - 1];
      if (top && text.trim() !== '') top.appendText(decode(text.trim().replace(/\s+/g, ' ')));
    }
    return root;
  };
  class MutationObserver { constructor(fn) { this.fn = fn; } observe(target, options = {}) { observers.push({ fn: this.fn, target, options, observer: this }); } disconnect() {} }
  const html = element('html'), body = element('body');
  html.appendChild(body);
  // MSGR-11.172-DESKTOP: only 'scroll' reaches the document's listeners (no other event is routed to the document).
  const documentListeners = {};
  Object.assign(document, { documentElement: html, body, getElementById: (id) => byId.get(id) ?? null, createElement: (tag) => element(tag),
    addEventListener: (type, fn) => { (documentListeners[type] ??= []).push(fn); } });
  /** MSGR-11.172-DESKTOP: the measured page layout (see the header). */
  const scroll = { top: 0 }, heights = {};
  const pageRoot = () => body.children.find((n) => n.localName === 'main' && n.className.split(' ').includes('link-page')) ?? null;
  const blockOf = (node) => { const main = pageRoot(); for (let at = node; at; at = at.parentNode) if (at.parentNode === main && main) return at; return null; };
  const heightOf = (block) => {
    for (let at = block; at; at = at.parentNode) if (at.hidden) return 0;
    if (block.id === 'settings-nav' || (block.className.split(' ').includes('link-layout') && body.attrs['data-view'] === 'settings')) return 0;
    return heights[block.id] ?? defaultHeight;
  };
  const offsetOf = (block) => {
    let top = pagePadding;
    for (const child of pageRoot().children) { if (child === block) return top; top += heightOf(child); }
    return top;
  };
  const scrollMax = () => { const main = pageRoot(); return main ? Math.max(0, main.children.reduce((sum, c) => sum + heightOf(c), 2 * pagePadding) - viewportHeight) : 0; };
  const scrollTo = (y) => {
    const next = Math.min(Math.max(0, y), scrollMax());
    if (next === scroll.top) return;
    scroll.top = next;
    queueMicrotask(() => { for (const fn of documentListeners.scroll ?? []) fn({ type: 'scroll', target: document, isTrusted: true }); });
  };
  /** Dispatches a bubbling event; `isTrusted` false is a script-made event. MSGR-23.20-DESKTOP: other fields (ctrlKey, metaKey, shiftKey) are copied onto it. */
  const dispatch = (node, type, { isTrusted = true, key, ...fields } = {}) => {
    const event = { ...fields, type, target: node, isTrusted, key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (let at = node; at; at = at.parentNode) for (const fn of at.listeners[type] ?? []) fn(event);
    return event;
  };
  const visible = (node) => { for (let at = node; at; at = at.parentNode) if (at.hidden) return false; return true; };
  const all = (node) => [node, ...node.children.flatMap(all)];
  /** MSGR-11.172-DESKTOP: the document's scroll position and each page block's measured offset, for the scroll tests. */
  const geometry = { scrollTo, scrollTop: () => scroll.top, scrollMax, offsetOf: (node) => offsetOf(blockOf(node)), heights, viewportHeight };
  return { document, html, body, parse, element, dispatch, visible, all, MutationObserver, byId, geometry };
}
