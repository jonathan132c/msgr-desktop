// MSGR-13.11-DESKTOP: the workspace's keyboard and accessible-tree proofs over the PRODUCTION markup (src/renderer/index.html, parsed into
// test/fixtures/a11y/dom.mjs) and the PRODUCTION script src/renderer/focus-trap.js (run in a vm over that tree, with a native-Tab model
// that walks the document's own tab order). Names come from test/fixtures/verified-badge/accname.mjs. What this CANNOT show, named: real
// Chromium focus / AX tree and real assistive technology (docs/manual-tests.md MSGR-13.11, PENDING, attended; MSGR-16.14-DESKTOP certifies).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { accessibleName } from './fixtures/verified-badge/accname.mjs';
import { byIdMap, el, fakeDocument, parseHtml } from './fixtures/a11y/dom.mjs';
import { desktopFloor, menus, modals, nonModal, runtimeNamed, successorOwned, touchFloor } from './fixtures/a11y/inventory.mjs';

const await_ = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'); // the owners' proof files, read once, synchronously
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const html = await read('src/renderer/index.html');
// '' when the file is absent (the base tree of the pre-fix red run): the trap tests then fail on behaviour (Tab walks out), not on a read error.
const trapSource = await read('src/renderer/focus-trap.js').catch(() => '');
const page = () => { const tree = parseHtml(html); return { tree, byId: byIdMap(tree), all: [...tree.walk()] }; };
const classes = (n) => (n.getAttribute('class') ?? '').split(/\s+/);
const find = (all, id) => all.find((n) => n.id === id) ?? all.find((n) => classes(n)[0] === id) ?? null;
const isDialog = (n) => ['dialog', 'alertdialog'].includes(n.getAttribute('role'));

// ---- accessible names -------------------------------------------------------------------------------------------------------------------
const interactiveRoles = new Set(['button', 'menuitem', 'option', 'tab', 'switch', 'radio', 'checkbox', 'link', 'slider', 'textbox', 'combobox']);
const isControl = (n) => (['button', 'select', 'textarea', 'summary'].includes(n.tag) || (n.tag === 'a' && n.hasAttribute('href'))
  || (n.tag === 'input' && n.getAttribute('type') !== 'hidden') || interactiveRoles.has(n.getAttribute('role')));
/** The accessible name of a control: accname, else its <label for> / wrapping label, else title, else placeholder (the browsers' fallbacks). */
function nameOf(node, tree, byId) {
  const direct = accessibleName(node, byId);
  if (direct !== '') return direct;
  const labelled = [...tree.walk()].find((l) => l.tag === 'label' && node.id && l.getAttribute('for') === node.id);
  let wrap = node.parentNode; while (wrap && wrap.tag !== 'label') wrap = wrap.parentNode;
  const label = labelled ?? wrap;
  if (label) { const text = label.textContent.replace(/\s+/g, ' ').trim(); if (text !== '') return text; }
  if (node.tag === 'input' || node.tag === 'textarea') return (node.getAttribute('title') ?? node.getAttribute('placeholder') ?? '').trim();
  if (node.tag === 'button' || node.tag === 'a') { const text = node.textContent.replace(/\s+/g, ' ').trim(); return text !== '' ? text : (node.getAttribute('title') ?? '').trim(); }
  return '';
}
/** Every problem in the markup, as strings: an unnamed control, an unnamed dialog / menu, an aria reference that does not resolve, a duplicate id. */
function problems({ tree, byId, all }) {
  const found = [];
  const seen = new Set();
  for (const n of all) { if (n.id) { if (seen.has(n.id)) found.push(`duplicate id ${n.id}`); seen.add(n.id); } }
  for (const n of all) {
    const where = n.id ? `#${n.id}` : `<${n.tag} class="${n.getAttribute('class') ?? ''}">`;
    if (n.tag === 'root' || runtimeNamed.some((r) => r.id === n.id)) continue; // named at run time by its owner (checked below)
    let hiddenUp = false; for (let a = n; a; a = a.parentNode) if (a.getAttribute?.('aria-hidden') === 'true') hiddenUp = true;
    if (!hiddenUp && isControl(n) && nameOf(n, tree, byId) === '') found.push(`unnamed control ${where}`);
    if (isDialog(n) && accessibleName(n, byId) === '') found.push(`unnamed dialog ${where}`);
    if (['menu', 'menubar', 'toolbar', 'listbox', 'radiogroup', 'tablist'].includes(n.getAttribute('role')) && accessibleName(n, byId) === '' && !(n.getAttribute('aria-labelledby') ?? '').trim()) found.push(`unnamed ${n.getAttribute('role')} ${where}`);
    for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
      for (const id of (n.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean)) if (!byId.has(id)) found.push(`${where} ${attr} -> missing #${id}`);
    }
    if (n.tag === 'button' && !n.hasAttribute('type')) found.push(`button without type ${where}`);
  }
  return found;
}

test('MSGR-13.11 AC1 the inventory is the production markup: every listed dialog and menu exists with its kind, and none of the page is missing from it', () => {
  const { all } = page();
  for (const id of modals) { const n = find(all, id); assert.ok(n, id); assert.equal(n.getAttribute('aria-modal'), 'true', `${id} is modal`); assert.ok(isDialog(n), `${id} role`); }
  for (const { id, proof } of nonModal) {
    const n = find(all, id); assert.ok(n, id); assert.ok(isDialog(n), `${id} role`); assert.equal(n.hasAttribute('aria-modal'), false, `${id} is a non-modal popover`);
    if (proof) { assert.match(await_(proof), /Escape/, `${id}'s proof ${proof} exercises Escape`); }
  }
  for (const { id, proof } of menus) { assert.equal(find(all, id)?.getAttribute('role'), 'menu', id); assert.match(await_(proof), /Escape/, `${id}'s proof ${proof} exercises Escape`); }
  const listed = new Set([...modals, ...nonModal.map((d) => d.id)]);
  for (const n of all.filter(isDialog)) assert.ok(listed.has(n.id) || listed.has(classes(n)[0]), `a dialog the inventory does not list: ${n.id || classes(n)[0]}`);
  for (const n of all.filter((x) => x.getAttribute('aria-modal') === 'true')) assert.ok(isDialog(n), `aria-modal on a non-dialog ${n.id}`);
  const menuIds = new Set([...menus.map((m) => m.id), 'member-menu']); // member-menu is built by groups-members.js, not by the markup
  for (const n of all.filter((x) => x.getAttribute('role') === 'menu')) assert.ok(menuIds.has(n.id), `a menu the inventory does not list: ${n.id}`);
  assert.ok(successorOwned.every((s) => /^MSGR-\d+\.\d+-DESKTOP$/.test(s.owner)), 'every exclusion names the ticket that owns it');
  assert.ok(desktopFloor === 32 && touchFloor === 44);
});

test('MSGR-13.11 AC1 every control, dialog and menu of the workspace has a meaningful accessible name; every aria reference resolves', () => {
  const p = page();
  assert.deepEqual(problems(p), []);
});

test('MSGR-13.11 AC1 a control the markup leaves empty is named at run time by its owner script, which reads the node and writes the name', async () => {
  const { byId } = page();
  for (const { id, owner, writes } of runtimeNamed) {
    assert.ok(byId.has(id), id);
    const src = await read(`src/renderer/${owner}`);
    assert.match(src, writes, `${owner} writes the name of #${id}`);
  }
});

test('MSGR-13.11 AC1 icon-only buttons are named by their aria-label (the svg is aria-hidden), and the name is words, not an id or a glyph', () => {
  const p = page();
  const icons = p.all.filter((n) => n.tag === 'button' && n.textContent.trim() === '' && n.children.some((c) => c.tag === 'svg'));
  assert.ok(icons.length >= 10, `the page has icon-only buttons (${icons.length})`);
  for (const b of icons.filter((x) => !runtimeNamed.some((r) => r.id === x.id))) {
    const label = b.getAttribute('aria-label') ?? '';
    assert.match(label, /^[A-Z][A-Za-z0-9 ,.'-]+$/, `#${b.id || classes(b)[0]} aria-label`);
    for (const svg of b.children.filter((c) => c.tag === 'svg')) assert.equal(svg.getAttribute('aria-hidden'), 'true', `#${b.id} svg hidden`);
  }
});

test('MSGR-13.11 AC1 negative control: a stripped aria-label, a dangling reference and an unnamed dialog are each reported', () => {
  const p = page();
  const close = p.all.find((n) => n.id === 'picker-close'); delete close.attrs['aria-label'];
  const dialog = p.all.find((n) => n.id === 'viewer'); dialog.attrs['aria-labelledby'] = 'nobody';
  const found = problems(p);
  assert.ok(found.includes('unnamed control #picker-close'), found.join('\n'));
  assert.ok(found.includes('#viewer aria-labelledby -> missing #nobody'));
  assert.ok(found.includes('unnamed dialog #viewer'));
});

test('MSGR-13.11 AC1 typing is announced as ONE phrase: the visible row and its dots are out of the accessibility tree, one polite atomic status holds the phrase', () => {
  const p = page();
  const live = p.byId.get('typing-live'), row = p.byId.get('typing');
  assert.deepEqual([live.getAttribute('role'), live.getAttribute('aria-live'), live.getAttribute('aria-atomic'), live.hasAttribute('hidden')], ['status', 'polite', 'true', false]);
  assert.equal(row.getAttribute('aria-hidden'), 'true');
  for (const n of row.walk()) assert.equal(accessibleName(n, p.byId), '', `nothing under #typing is named (${n.tag})`);
  // The write-once behaviour (one text change per phrase, a group's "Ines and Jonas are typing") is proven on the production script by
  // test/typing-ui.test.mjs and test/chat-list-typing-ui.test.mjs; this suite pins the markup that makes it one phrase.
});

test('MSGR-13.11 AC1 numbered columns keep their accessible names: "Window N: <title>", "Close window N", "Message <title>", "Open in window N"', async () => {
  const src = await read('src/renderer/multichat.js');
  for (const text of ['`Window ${i + 1}: ${title}`', '`Close window ${i + 1}`', '`Message ${title}`', '`Open in window ${at + 1}`', "'aria-description'"]) assert.ok(src.includes(text), text);
});

// ---- focus traps ------------------------------------------------------------------------------------------------------------------------
const tabbableSelector = (n) => (['button', 'input', 'select', 'textarea'].includes(n.tag) || (n.tag === 'a' && n.hasAttribute('href')) || n.hasAttribute('tabindex') || n.isContentEditable)
  && n.tabIndex >= 0 && !n.disabled && n.getAttribute('type') !== 'hidden';
const reachable = (n) => { for (let a = n; a; a = a.parentNode) if (a.hidden === true || a.hasAttribute?.('inert')) return false; return true; };
/** The browser's own Tab order over the whole document (the model the trap runs against), wrapping at the ends. */
function nativeTab(doc, back) {
  const order = [...doc.body.walk()].filter((n) => tabbableSelector(n) && reachable(n));
  const at = order.indexOf(doc.activeElement);
  let next;
  if (at >= 0) next = order[(at + (back ? -1 : 1) + order.length) % order.length];
  else { const all = [...doc.body.walk()], from = all.indexOf(doc.activeElement); next = back ? [...order].reverse().find((n) => all.indexOf(n) < from) ?? order.at(-1) : order.find((n) => all.indexOf(n) > from) ?? order[0]; }
  next.focus();
}
/** Where focus is, by NAME: a failed node-to-node comparison would print both whole trees (parents and all), minutes of output. */
const label = (n) => (n ? `${n.tag}#${n.id || classes(n)[0] || ''}` : 'nothing');
const focusOn = (doc, node, message = 'focus') => assert.ok(doc.activeElement === node, `${message}: focus is on ${label(doc.activeElement)}, expected ${label(node)}`);
/** Press Tab (or Shift+Tab): the page's keydown listeners first, then the browser's default step unless one prevented it. */
const press = (doc, back = false) => { const event = doc.key('Tab', { shift: back }); if (!event.defaultPrevented) nativeTab(doc, back); return event; };
function opened(id, withTrap = true) {
  const { tree, all } = page();
  for (const n of all) if (n.hasAttribute('data-was-hidden')) n.hidden = true; // as loaded: every dialog closed
  const dialog = find(all, id); for (let a = dialog; a; a = a.parentNode) a.hidden = false; // opened by its owner
  const doc = fakeDocument(tree);
  if (withTrap) vm.runInNewContext(trapSource, { document: doc, window: doc.window });
  const items = [...dialog.walk()].filter((n) => n !== dialog && tabbableSelector(n) && reachable(n));
  return { doc, dialog, items, tree };
}

for (const id of modals) {
  test(`MSGR-13.11 AC1 modal trap: focus never leaves #${id} on Tab or Shift+Tab, and wraps first <-> last`, () => {
    const { doc, dialog, items } = opened(id);
    assert.ok(items.length >= 1, `#${id} has a tabbable control in the markup`);
    const first = items[0], last = items.at(-1);
    last.focus(); press(doc); focusOn(doc,first, 'Tab on the last control wraps to the first');
    first.focus(); press(doc, true); focusOn(doc,last, 'Shift+Tab on the first control wraps to the last');
    for (let i = 0; i < 20; i++) { press(doc); assert.ok(dialog.contains(doc.activeElement), `Tab ${i + 1} stayed inside`); }
    for (let i = 0; i < 20; i++) { press(doc, true); assert.ok(dialog.contains(doc.activeElement), `Shift+Tab ${i + 1} stayed inside`); }
    doc.focused = doc.body; press(doc); focusOn(doc,first, 'focus that escaped to the page comes back to the first control');
  });
}

test('MSGR-13.11 AC1 without the trap, Tab leaves a modal dialog (the signal the trap tests are red against)', () => {
  const { doc, dialog, items } = opened('story-discard', false); // the script is not loaded
  items.at(-1).focus();
  assert.equal(press(doc).defaultPrevented, false);
  assert.equal(dialog.contains(doc.activeElement), false, 'the browser alone walks out of the dialog');
});

test('MSGR-13.11 AC1 the trap is the last word, never the first: an owner that already handled Tab is not doubled, a popover and a closed page are never trapped', () => {
  const build = (attrs) => {
    const a = el('button', { id: 'a' }, ['A']), b = el('button', { id: 'b' }, ['B']), outside = el('button', { id: 'out' }, ['Out']);
    const dialog = el('div', { role: 'dialog', 'aria-label': 'D', ...attrs }, [a, b]);
    const tree = el('root', {}, [dialog, outside]); const doc = fakeDocument(tree);
    vm.runInNewContext(trapSource, { document: doc, window: doc.window });
    return { doc, dialog, a, b, outside };
  };
  // The owner's own handler (like delete.js's Cancel <-> OK) prevents the default and moves focus: the trap leaves it alone.
  let t = build({ 'aria-modal': 'true' });
  t.dialog.addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); t.a.focus(); } });
  t.b.focus(); assert.equal(press(t.doc).defaultPrevented, true); focusOn(t.doc,t.a);
  // The same for a document-level owner listener that registered AFTER the trap's script: the window is the last stop, so it is still seen first.
  t = build({ 'aria-modal': 'true' });
  t.doc.addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); t.a.focus(); } });
  t.b.focus(); press(t.doc); focusOn(t.doc, t.a, 'a later document listener keeps its own wrap');
  // A non-modal popover is never trapped: Tab from its last control goes on to the page.
  t = build({}); t.b.focus(); press(t.doc); focusOn(t.doc,t.outside);
  // A modal that is hidden (closed) traps nothing.
  t = build({ 'aria-modal': 'true', hidden: '' }); t.dialog.hidden = true; t.b.focus(); press(t.doc); focusOn(t.doc,t.outside);
  // Modifier chords, other keys and an IME composition are never touched.
  t = build({ 'aria-modal': 'true' }); t.b.focus();
  for (const init of [{ key: 'Enter' }, { key: 'Tab', ctrl: true }, { key: 'Tab', composing: true }]) { const e = t.doc.key(init.key, init); assert.equal(e.defaultPrevented, false, JSON.stringify(init)); }
  focusOn(t.doc,t.b);
});

test('MSGR-13.11 AC1 the trap skips disabled, hidden and inert controls, wraps from a roving tabindex=-1 item, and honours the topmost of two modals', () => {
  const mk = (tag, attrs, text) => el(tag, attrs, [text]);
  const first = mk('button', { id: 'f' }, 'F'), off = mk('button', { id: 'off', disabled: '' }, 'X'), gone = mk('button', { id: 'gone' }, 'G');
  gone.hidden = true;
  const rove = mk('button', { id: 'rove', tabindex: '-1' }, 'R'), last = mk('button', { id: 'l' }, 'L');
  const under = el('div', { id: 'under', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Under' }, [first, off, gone, rove, last]);
  const topFirst = mk('button', { id: 'tf' }, 'TF'), topLast = mk('button', { id: 'tl' }, 'TL');
  const top = el('div', { id: 'top', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': 'Top' }, [topFirst, topLast]);
  const tree = el('root', {}, [under, top]); const doc = fakeDocument(tree);
  vm.runInNewContext(trapSource, { document: doc, window: doc.window });
  // Two modals: the later one in the document is on top; focus on the lower one is pulled into it.
  first.focus(); press(doc); focusOn(doc,topFirst, 'the topmost modal owns Tab');
  top.hidden = true;
  // With the top one closed the lower one traps: the disabled and hidden controls are never chosen, the roving item counts as inside.
  last.focus(); press(doc); focusOn(doc,first);
  first.focus(); press(doc, true); focusOn(doc,last);
  rove.focus(); press(doc); focusOn(doc,last, 'forward from the roving item reaches the next tabbable');
  // An inert modal (behind the app-lock cover) is skipped: the lock's own dialog is the one that traps.
  top.hidden = false; top.attrs.inert = ''; last.focus(); press(doc); focusOn(doc,first);
});

test('MSGR-13.11 AC1 the trap adds no authority: no bridge, storage, network, global or markup writes', () => {
  assert.doesNotMatch(trapSource.replace(/^\s*\/\/.*$/gm, ''), /window\.msgr|localStorage|sessionStorage|fetch\(|XMLHttpRequest|WebSocket|innerHTML|insertAdjacentHTML|eval\(|new Function|setTimeout|setInterval/);
  assert.match(trapSource, /^'use strict';\n/); assert.match(trapSource, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/);
  const doc = fakeDocument(el('root'));
  const context = vm.createContext({ document: doc, window: doc.window });
  vm.runInContext(trapSource, context);
  assert.deepEqual(Object.keys(context), ['document', 'window'], 'adds no global');
});
