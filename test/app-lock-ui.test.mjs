// MSGR-16.2-DESKTOP: the renderer half of the app lock (src/renderer/app-lock.js, app-lock.css and the two pages' markup) in a vm over a small
// fake DOM, the production script unchanged. The renderer has NO authority here (main's gate refuses every content channel while locked); these
// tests pin that the cover covers, that nothing can be typed into it, that a refused status fails open, and that every word shown is main's.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

// A missing renderer file (the retained pre-fix run, on a base with no app lock) reads as '': each test then fails on its own missing behavior.
const read = (name) => readFile(new URL(`../src/renderer/${name}`, import.meta.url), 'utf8').catch(() => '');
const [source, css, indexHtml, callHtml] = await Promise.all([read('app-lock.js'), read('app-lock.css'), read('index.html'), read('call-window.html')]);

class El {
  constructor(tag, id = '') { Object.assign(this, { tagName: tag.toUpperCase(), id, dataset: {}, children: [], parentNode: null, attrs: new Map(), listeners: new Map(), textContent: '', className: '', type: '', inert: false, disabled: false, _hidden: false }); }
  get hidden() { return this._hidden; }
  set hidden(value) { this._hidden = value === true; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  append(...nodes) { for (const n of nodes) { n.parentNode = this; this.children.push(n); } return this; }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  closest(selector) { for (let n = this; n; n = n.parentNode) if (selector === '[data-value]' && n.dataset?.value !== undefined) return n; return null; }
  focus() { this.ownerDocument.activeElement = this; }
  * walk() { yield this; for (const c of this.children) yield* c.walk(); }
}
function page({ status, armedCard = true } = {}) {
  const document = { hidden: false, listeners: new Map(), activeElement: null, byId: new Map(), documentElement: new El('html'), body: new El('body') };
  document.body.ownerDocument = document;
  const make = (tag, id, parent = document.body) => { const e = new El(tag, id); e.ownerDocument = document; if (id) document.byId.set(id, e); parent.append(e); return e; };
  document.getElementById = (id) => document.byId.get(id) ?? null;
  document.createElement = (tag) => { const e = new El(tag); e.ownerDocument = document; return e; };
  document.contains = (node) => { for (let n = node; n; n = n.parentNode) if (n === document.body) return true; return false; };
  document.addEventListener = (type, fn) => { document.listeners.set(type, [...(document.listeners.get(type) ?? []), fn]); };
  const toasts = make('div', 'toasts'), app = make('div', 'app'), composer = make('textarea', 'composer', app); composer.value = 'a private draft';
  app.setAttribute('aria-hidden', 'false'); make('script', '');
  const cover = make('div', 'app-lock'); cover.hidden = true; cover.dataset.state = 'unlocked';
  const unlock = make('button', 'app-lock-unlock', cover), said = make('p', 'app-lock-note', cover);
  const card = armedCard ? { sw: make('button', 'lock-switch'), label: make('span', 'lock-label'), hint: make('span', 'lock-hint'), note: make('p', 'lock-note'), options: make('div', 'lock-options'), now: make('button', 'lock-now') } : {};
  if (card.options) card.options.hidden = true;
  const invokes = []; const answers = { 'lock.status': status, 'lock.unlock': { schemaVersion: 1, state: 'unlocked', reason: 'none', note: '' }, 'lock.set': { schemaVersion: 1, done: true, state: 'saved', note: '' }, 'lock.now': { schemaVersion: 1, locked: true } };
  const win = { listeners: new Map(), addEventListener: (type, fn) => { win.listeners.set(type, [...(win.listeners.get(type) ?? []), fn]); },
    msgr: { invoke: async (channel, payload) => { invokes.push([channel, JSON.parse(JSON.stringify(payload))]); /* a realm-free copy */ const a = answers[channel]; if (a instanceof Error) throw a; return typeof a === 'function' ? a(payload) : a; } } };
  const timers = [];
  const context = vm.createContext({ document, window: win, HTMLElement: El, Element: El, Number, Array, String, Math, Object, Promise,
    setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout: () => undefined });
  vm.runInContext(source, context);
  const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
  const fire = async (node, type, event = {}) => { for (const fn of node.listeners.get(type) ?? []) await fn({ isTrusted: true, target: node, ...event }); await flush(); };
  return { document, win, toasts, app, composer, cover, unlock, said, card, invokes, answers, timers, flush, fire,
    emit: async (type) => { for (const fn of document.listeners.get(type) ?? []) await fn({}); await flush(); } };
}
const status = (over = {}) => ({ schemaVersion: 1, state: 'unlocked', armed: true, enabled: true, idleMinutes: 5, presets: '1 5 15 30 60', presetLabels: '1 minute\n5 minutes\n15 minutes\n30 minutes\n60 minutes',
  label: 'Lock after 5 minutes idle', hint: 'Ask for Touch ID to reopen', availability: 'ready', note: '', reason: 'none', revision: 0, ...over });

test('MSGR-16.2 AC1 hidden: a locked answer covers the window, makes every other page child inert and aria-hidden, and focuses Unlock; unlocking restores exactly that', async () => {
  const p = page({ status: status() }); p.composer.focus(); await p.flush();
  assert.equal(p.cover.hidden, true, 'unlocked: no cover'); assert.equal(p.app.inert, false);
  p.answers['lock.status'] = status({ state: 'locked', reason: 'manual' });
  await p.emit('app-lock:changed');
  assert.equal(p.cover.hidden, false); assert.equal(p.cover.dataset.state, 'locked'); assert.equal(p.document.documentElement.dataset.appLock, 'locked');
  for (const child of [p.toasts, p.app]) { assert.equal(child.inert, true); assert.equal(child.getAttribute('aria-hidden'), 'true'); }
  assert.equal(p.document.activeElement, p.unlock, 'Unlock takes the focus'); assert.equal(p.unlock.disabled, false);
  p.answers['lock.status'] = status(); await p.emit('app-lock:changed');
  assert.equal(p.cover.hidden, true); assert.equal(p.document.documentElement.dataset.appLock, 'unlocked');
  assert.equal(p.app.inert, false); assert.equal(p.app.getAttribute('aria-hidden'), 'false', 'what was there is restored, not cleared'); assert.equal(p.toasts.getAttribute('aria-hidden'), null);
  assert.equal(p.document.activeElement, p.composer, 'focus returns to where it was');
  assert.equal(p.composer.value, 'a private draft', 'the page was only covered, never rebuilt');
});

test('MSGR-16.2 AC1 hidden: the cover holds no field of any kind to type a credential into, in either window', () => {
  const p = page({ status: status() });
  for (const node of p.cover.walk()) assert.equal(['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName), false, node.tagName);
  for (const [name, html] of [['index.html', indexHtml], ['call-window.html', callHtml]]) {
    const markup = html.match(/<div id="app-lock"[\s\S]*?<\/p><\/div><\/div>/)?.[0] ?? '';
    assert.ok(markup.length > 100, `${name} carries the cover`);
    assert.doesNotMatch(markup, /<input|<textarea|<select|contenteditable|type="password"/i, name);
    assert.match(markup, /id="app-lock-unlock"[^>]*>Unlock<\/button>/);
    assert.match(markup, /role="alertdialog"[^>]*aria-modal="true"/); assert.match(markup, /\shidden>/);
    assert.match(html, /<link rel="stylesheet" href="\.\/app-lock\.css">/); assert.match(html, /<script src="\.\/app-lock\.js" defer><\/script>/);
  }
  assert.doesNotMatch(source, /keypress|keyup|type = 'password'|<input|createElement\('(input|textarea)'|createElement\("(input|textarea)"|innerHTML|localStorage|sessionStorage/, 'no key capture, no field, no storage');
  assert.deepEqual([...source.matchAll(/(\w+)\.addEventListener\('keydown'/g)].map((m) => m[1]), ['options'], 'the only key listener is the Settings chooser\'s arrow-key navigation, never the cover');
  assert.deepEqual([...source.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]).sort(), ['lock.now', 'lock.set', 'lock.set', 'lock.status', 'lock.unlock'], 'its only authority: lock.*');
});

test('MSGR-16.2 AC2 credential: Unlock asks main ONCE with an empty request on a trusted click only, shows main\'s closed note on a refusal and keeps the cover', async () => {
  const p = page({ status: status({ state: 'locked', reason: 'idle' }) }); await p.flush();
  assert.equal(p.cover.hidden, false);
  await p.fire(p.unlock, 'click', { isTrusted: false }); assert.equal(p.invokes.filter(([c]) => c === 'lock.unlock').length, 0, 'a synthetic click asks nothing');
  p.answers['lock.unlock'] = { schemaVersion: 1, state: 'locked', reason: 'cancelled', note: 'Unlock cancelled' };
  await p.fire(p.unlock, 'click');
  const asks = p.invokes.filter(([c]) => c === 'lock.unlock'); assert.deepEqual(asks, [['lock.unlock', {}]], 'an empty request: nothing a user typed or the page held');
  assert.equal(p.said.textContent, 'Unlock cancelled'); assert.equal(p.cover.hidden, false); assert.equal(p.unlock.disabled, false); assert.equal(p.cover.dataset.state, 'locked');
  p.answers['lock.unlock'] = new Error('refused'); await p.fire(p.unlock, 'click'); assert.match(p.said.textContent, /Couldn't unlock/); assert.equal(p.cover.hidden, false);
  p.answers['lock.unlock'] = { schemaVersion: 1, state: 'unlocked', reason: 'none', note: '' }; p.answers['lock.status'] = status();
  await p.fire(p.unlock, 'click'); assert.equal(p.cover.hidden, true); assert.equal(p.said.textContent, '');
});

test('MSGR-16.2 AC1 hidden: the renderer fails OPEN on a refused status (main\'s gate is the authority), but keeps main\'s own `locked` word when the status cannot be read', async () => {
  const p = page({ status: new Error('capability refused') }); await p.flush(); await p.emit('app-lock:changed');
  assert.equal(p.cover.hidden, true); assert.equal(p.app.inert, false); assert.equal(p.unlock.disabled, false);
  p.document.documentElement.dataset.appLock = 'locked'; await p.emit('app-lock:changed');
  assert.equal(p.cover.hidden, false, 'main said locked (its fixed script), and the status is unreadable: stay covered');
  const garbage = page({ status: 'nope' }); await garbage.flush(); assert.equal(garbage.cover.hidden, true);
});

test('MSGR-16.2 AC1 hidden: the page asks main again on focus and visibility changes and arms no poll (MSGR-11.288 nit 2)', async () => {
  const p = page({ status: status() }); await p.flush();
  const before = p.invokes.length; await p.emit('visibilitychange'); assert.ok(p.invokes.length > before, 'visibilitychange refreshes');
  const mid = p.invokes.length; for (const fn of p.win.listeners.get('focus') ?? []) await fn({}); await p.flush(); assert.ok(p.invokes.length > mid, 'focus refreshes');
  assert.equal(p.timers.length, 0, 'no poll is armed');
});

const statusAsks = (p) => p.invokes.filter(([channel]) => channel === 'lock.status').length;
const focusEvent = async (p) => { for (const fn of p.win.listeners.get('focus') ?? []) await fn({}); await p.flush(); };

test('MSGR-11.288 N2a the page never schedules a timer: not at load, not on main\'s signal, focus or visibility', async () => {
  const p = page({ status: status() }); await p.flush();
  assert.equal(p.timers.length, 0, 'load');
  await p.emit('app-lock:changed'); await focusEvent(p); await p.emit('visibilitychange');
  assert.equal(p.timers.length, 0, 'after every refresh trigger');
  assert.doesNotMatch(source, /setTimeout|setInterval|requestAnimationFrame/, 'and the script holds no timer at all');
});

test('MSGR-11.288 N2b guard: each trigger asks lock.status exactly once, and a hidden page asks nothing', async () => {
  const p = page({ status: status() }); await p.flush();
  assert.equal(statusAsks(p), 1, 'the load asks once');
  await p.emit('app-lock:changed'); assert.equal(statusAsks(p), 2);
  await focusEvent(p); assert.equal(statusAsks(p), 3);
  await p.emit('visibilitychange'); assert.equal(statusAsks(p), 4);
  p.document.hidden = true; await p.emit('visibilitychange'); await p.emit('app-lock:changed'); await focusEvent(p); assert.equal(statusAsks(p), 4, 'hidden: no ask');
  p.document.hidden = false; await p.emit('visibilitychange'); assert.equal(statusAsks(p), 5, 'visible again: one ask');
});

test('MSGR-11.288 N2c guard: with no poll, main\'s locked signal still covers, makes the other children inert and focuses Unlock, and the unlocked signal restores them', async () => {
  const p = page({ status: status() }); await p.flush();
  p.answers['lock.status'] = status({ state: 'locked', reason: 'idle' }); await p.emit('app-lock:changed');
  assert.equal(p.cover.hidden, false); assert.equal(p.app.inert, true); assert.equal(p.toasts.inert, true); assert.equal(p.document.activeElement, p.unlock);
  p.answers['lock.status'] = status(); await p.emit('app-lock:changed');
  assert.equal(p.cover.hidden, true); assert.equal(p.app.inert, false); assert.equal(p.toasts.inert, false);
});

test('MSGR-16.2 AC1 settings: an unarmed lock shows main\'s availability note LOUDLY and its switch and chooser are disabled (the dormant production state)', async () => {
  const note = 'Unavailable on this computer: its sign-in is not yet verified';
  const p = page({ status: status({ armed: false, availability: 'uncertified', note }) }); await p.flush();
  assert.equal(p.card.note.textContent, note); assert.equal(p.card.sw.disabled, true); assert.equal(p.card.sw.getAttribute('aria-checked'), 'false'); assert.equal(p.card.now.disabled, true);
  assert.equal(p.card.label.textContent, 'Lock after 5 minutes idle'); assert.equal(p.card.hint.textContent, 'Ask for Touch ID to reopen');
  assert.equal(p.card.options.children.length, 5); for (const b of p.card.options.children) assert.equal(b.disabled, true);
  await p.fire(p.card.sw, 'click'); assert.equal(p.invokes.filter(([c]) => c === 'lock.set').length, 0, 'a disabled switch asks nothing');
  assert.equal(p.cover.hidden, true, 'and nothing is covered: the lock is not engaged');
});

test('MSGR-16.2 AC1 settings: an armed lock shows the switch on, the closed presets as a radiogroup (N), and Lock now; each asks main by name', async () => {
  const p = page({ status: status({ idleMinutes: 15, label: 'Lock after 15 minutes idle' }) }); await p.flush();
  assert.equal(p.card.note.textContent, ''); assert.equal(p.card.sw.disabled, false); assert.equal(p.card.sw.getAttribute('aria-checked'), 'true'); assert.equal(p.card.label.textContent, 'Lock after 15 minutes idle');
  const opts = Array.from(p.card.options.children); assert.deepEqual(opts.map((b) => b.textContent), ['1 minute', '5 minutes', '15 minutes', '30 minutes', '60 minutes']);
  assert.deepEqual(opts.map((b) => b.getAttribute('aria-checked')), ['false', 'false', 'true', 'false', 'false']); assert.ok(opts.every((b) => b.getAttribute('role') === 'radio'));
  await p.fire(opts[0], 'click', { isTrusted: false, target: opts[0] }); // listener sits on the group, not the button
  await p.fire(p.card.options, 'click', { isTrusted: false, target: opts[4] }); assert.equal(p.invokes.filter(([c]) => c === 'lock.set').length, 0, 'untrusted: ignored');
  await p.fire(p.card.options, 'click', { target: opts[4] }); assert.deepEqual(p.invokes.filter(([c]) => c === 'lock.set').at(-1), ['lock.set', { enabled: true, idleMinutes: 60 }]);
  await p.fire(p.card.sw, 'click'); assert.deepEqual(p.invokes.filter(([c]) => c === 'lock.set').at(-1), ['lock.set', { enabled: false, idleMinutes: 15 }]);
  await p.fire(p.card.now, 'click'); assert.deepEqual(p.invokes.at(-2), ['lock.now', {}]);
});

test('MSGR-16.2 AC1 settings: the N radiogroup has ONE tab stop (the checked preset) and arrow keys / Home / End move focus with it, as privacy.js does', async () => {
  const p = page({ status: status({ idleMinutes: 15 }) }); await p.flush();
  const opts = Array.from(p.card.options.children), stops = () => opts.map((b) => b.tabIndex);
  assert.deepEqual(stops(), [-1, -1, 0, -1, -1], 'only the checked preset is a Tab stop');
  const key = async (target, k) => { let prevented = false; await p.fire(p.card.options, 'keydown', { target, key: k, preventDefault: () => { prevented = true; } }); return prevented; };
  assert.equal(await key(opts[2], 'ArrowDown'), true); assert.equal(p.document.activeElement, opts[3]); assert.deepEqual(stops(), [-1, -1, -1, 0, -1]);
  await key(opts[3], 'ArrowLeft'); assert.equal(p.document.activeElement, opts[2]);
  await key(opts[2], 'End'); assert.equal(p.document.activeElement, opts[4]); await key(opts[4], 'ArrowRight'); assert.equal(p.document.activeElement, opts[0], 'wraps');
  await key(opts[0], 'ArrowUp'); assert.equal(p.document.activeElement, opts[4]); await key(opts[4], 'Home'); assert.equal(p.document.activeElement, opts[0]);
  assert.equal(await key(opts[0], 'a'), false, 'any other key is left alone');
  await p.emit('app-lock:changed'); assert.deepEqual(stops(), [0, -1, -1, -1, -1], 'a refresh keeps the tab stop on the focused preset');
  assert.equal(p.invokes.filter(([c]) => c === 'lock.set').length, 0, 'moving focus changes no setting');
});

test('MSGR-16.2 AC1 settings: a change main would not confirm shows main\'s closed note and the switch is not claimed changed', async () => {
  const p = page({ status: status() }); await p.flush();
  p.answers['lock.set'] = { schemaVersion: 1, done: false, state: 'unconfirmed', note: 'Not changed: the sign-in was not confirmed' };
  await p.fire(p.card.sw, 'click');
  assert.equal(p.card.note.textContent, 'Not changed: the sign-in was not confirmed'); assert.equal(p.card.sw.getAttribute('aria-checked'), 'true', 'still on: main kept it');
});

test('MSGR-16.2 AC1 hidden: app-lock.css is the ONE style file, uses existing tokens only and hides every other page child while main says locked', () => {
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no colour literal: every colour is a tokens.css property');
  assert.match(css, /html\[data-app-lock="locked"\] body > \*:not\(\.app-lock\) \{ visibility: hidden; \}/);
  assert.match(css, /html\[data-app-lock="locked"\] \.app-lock\[hidden\] \{ display: flex !important; \}/, 'also over call-window.css\'s [hidden] { display: none !important }');
  assert.match(css, /\.app-lock \{[^}]*position: fixed; inset: 0;[^}]*background: var\(--color-bg\)/, 'an opaque, full-window cover');
  assert.match(css, /\.app-lock-unlock \{[^}]*min-height: var\(--size-control\)/, 'a 44 px target');
  const used = new Set([...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]));
  return readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8').then((tokens) => { for (const name of used) assert.match(tokens, new RegExp(`${name}:`), `${name} is a tokens.css property`); });
});
