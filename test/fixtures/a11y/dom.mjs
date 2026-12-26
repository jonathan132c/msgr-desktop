// TEST BUILD ONLY (MSGR-13.11-DESKTOP): the thin DOM the accessibility proofs run on.
//  - parseHtml(): the PRODUCTION src/renderer/index.html parsed into a node tree (tags, attributes, text) that test/fixtures/verified-badge/
//    accname.mjs can name; every element's initial `hidden` is IGNORED (hidden: false, data `wasHidden`) because a dialog is hidden until
//    its owner opens it and its markup is what must carry the name and role.
//  - fakeDocument(): a minimal live document (tree, activeElement, focus(), keydown dispatch in capture/bubble order, compareDocumentPosition,
//    querySelectorAll over a small selector set) that the REAL src/renderer/focus-trap.js runs in, over a tree the test builds by `el()`.
// No renderer logic is duplicated here: the trap, the names and the roles are the production ones.
const VOID = new Set(['meta', 'link', 'input', 'br', 'hr', 'img', 'source', 'col', 'area', 'base', 'wbr']);

export class Node {
  constructor(tag, attrs = {}, parentNode = null) {
    this.tagName = tag.toUpperCase(); this.tag = tag; this.attrs = { ...attrs }; this.children = []; this.parentNode = parentNode;
    this.hidden = 'hidden' in attrs; this.textValue = ''; this.listeners = {};
  }
  getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  setAttribute(name, value) { this.attrs[name] = String(value); if (name === 'hidden') this.hidden = true; }
  removeAttribute(name) { delete this.attrs[name]; if (name === 'hidden') this.hidden = false; }
  get id() { return this.attrs.id ?? ''; }
  get tabIndex() { return this.attrs.tabindex !== undefined ? Number(this.attrs.tabindex) : ['button', 'a', 'input', 'select', 'textarea'].includes(this.tag) ? 0 : -1; }
  get disabled() { return 'disabled' in this.attrs; }
  get isContentEditable() { return this.attrs.contenteditable === 'true'; }
  get parentElement() { return this.parentNode?.tag ? this.parentNode : null; }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.textValue; }
  contains(other) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; }
  *walk() { yield this; for (const c of this.children) if (c.tag) yield* c.walk(); }
  append(child) { child.parentNode = this; this.children.push(child); return child; }
  compareDocumentPosition(other) {
    if (other === this) return 0;
    if (this.contains(other)) return 16 | 4; // CONTAINED_BY | FOLLOWING
    if (other.contains(this)) return 8 | 2; // CONTAINS | PRECEDING
    const order = [...root(this).walk()];
    return order.indexOf(other) > order.indexOf(this) ? 4 : 2;
  }
  matches(selector) { return selector.split(',').some((part) => matchOne(this, part.trim())); }
  querySelectorAll(selector) { return [...this.walk()].filter((n) => n !== this && n.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type, fn, options) { (this.listeners[type] ??= []).push({ fn, capture: options === true || options?.capture === true }); }
  focus() { const doc = root(this).document; if (doc) doc.focused = this; }
}
const root = (node) => { let n = node; while (n.parentNode) n = n.parentNode; return n; };
// The selector subset the trap uses: tag, [attr], [attr=value] (quotes optional), :not([attr]).
function matchOne(node, part) {
  const nots = [...part.matchAll(/:not\(\[([a-z-]+)\]\)/g)].map((m) => m[1]);
  const bare = part.replace(/:not\(\[[a-z-]+\]\)/g, '');
  if (nots.some((name) => node.hasAttribute(name))) return false;
  const tag = /^[a-z][a-z0-9]*/i.exec(bare)?.[0];
  if (tag && tag.toLowerCase() !== node.tag) return false;
  for (const m of bare.matchAll(/\[([a-z-]+)(?:=["']?([^\]"']*)["']?)?\]/g)) {
    if (!node.hasAttribute(m[1])) return false;
    if (m[2] !== undefined && node.getAttribute(m[1]) !== m[2]) return false;
  }
  return true;
}

/** Parse markup into a tree under a synthetic #root node. Scripts and comments are dropped. */
export function parseHtml(source, { ignoreHidden = true } = {}) {
  const top = new Node('root'); let at = top;
  const body = source.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[\s\S]*?<\/script>/g, '').replace(/<style\b[\s\S]*?<\/style>/g, '');
  const token = /<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  for (const m of body.matchAll(token)) {
    if (m[5] !== undefined) { if (m[5].trim() !== '' && at.tag) { const t = new Node('#text'); t.tagName = undefined; t.tag = undefined; t.textValue = m[5].replace(/&amp;/g, '&').replace(/&middot;/g, '·').replace(/\s+/g, ' '); at.append(t); } continue; }
    if (m[1]) { const name = m[1].toLowerCase(); let up = at; while (up && up.tag !== name) up = up.parentNode; if (up?.parentNode) at = up.parentNode; continue; }
    const name = m[2].toLowerCase(), attrs = {};
    for (const a of m[3].matchAll(/([a-zA-Z][\w:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
    const node = at.append(new Node(name, attrs));
    if (ignoreHidden && node.hidden) { node.hidden = false; node.attrs['data-was-hidden'] = ''; }
    if (!VOID.has(name) && m[4] !== '/') at = node;
  }
  return top;
}
export const byIdMap = (tree) => new Map([...tree.walk()].filter((n) => n.id).map((n) => [n.id, n]));

/** A tiny element factory for hand-built trees: el('div', {role: 'dialog'}, [children]). */
export function el(tag, attrs = {}, children = []) {
  const node = new Node(tag, attrs);
  for (const c of children) node.append(typeof c === 'string' ? Object.assign(new Node('#text'), { tag: undefined, tagName: undefined, textValue: c }) : c);
  return node;
}

/** A live document over `tree` for focus-trap.js: addEventListener, activeElement, getElementById/querySelectorAll, key dispatch. */
export function fakeDocument(tree) {
  const doc = Object.assign(new Node('document'), { focused: null });
  tree.parentNode = null; tree.document = doc;
  const body = tree;
  doc.window = new Node('window');
  Object.defineProperty(doc, 'activeElement', { get: () => doc.focused ?? body });
  Object.assign(doc, {
    body, documentElement: body, children: [body], defaultView: null,
    getElementById: (id) => [...body.walk()].find((n) => n.id === id) ?? null,
    querySelectorAll: (selector) => [...body.walk()].filter((n) => n.matches(selector)),
    walk: function* () { yield* body.walk(); },
  });
  body.parentNode = null;
  const focusOf = (n) => { n.focus = () => { doc.focused = n; }; };
  for (const n of body.walk()) focusOf(n);
  /** Dispatch a keydown on the focused element: capture listeners on the document, then the target's own, then document bubble listeners. */
  doc.key = (key, { shift = false, ctrl = false, composing = false, trusted = true } = {}) => {
    const target = doc.activeElement;
    const event = { type: 'keydown', key, shiftKey: shift, ctrlKey: ctrl, metaKey: false, altKey: false, isTrusted: trusted, isComposing: composing, target, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    const run = (node, capture) => { for (const l of node.listeners.keydown ?? []) if (l.capture === capture && !event.stopped) l.fn(event); };
    run(doc, true);
    for (let n = target; n && n !== body; n = n.parentNode) run(n, false);
    run(doc, false);
    run(doc.window, false); // the window is the last stop of a bubbling event
    return event;
  };
  return doc;
}
