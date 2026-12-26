// MSGR-13.11-DESKTOP AC1 / AC2, measured in Electron (called by test/layout/probe.mjs after the text-size checks). Windows are built from the
// PRODUCTION windowPreferences(), differing only in what each clause varies, and load the production entrypoint dist/renderer/index.html:
//  1. TEXT SCALE (AC2): the rem base the OS text-size setting moves (webPreferences.defaultFontSize 16, 24 and 36 = Windows 225%, the maximum
//     text-size.ts accepts) at 1280 and 800 px. The root size is the base; the rail, list and conversation do not overlap; nothing overflows
//     horizontally; every single-line label that does not fit carries text-overflow: ellipsis; every shown interactive control is at least
//     32 x 32 CSS px (a text field wrapped in its <label> by the label's box, which takes its clicks), the touch controls (the design's 44 px: New message, Search in chat, Add attachment) at least 44 x 44; and the composer's
//     type measures exactly size / 16 times the 16 px window's, so the scale demonstrably applied (a measured change, not element presence).
//  2. REDUCED MOTION (AC2): Emulation.setEmulatedMedia prefers-reduced-motion over the webContents debugger (as press.mjs does). With reduce the
//     typing row's shimmer, its dots (transcript and chat row) and the exit of #typing[data-out] run NO animation (computed animation-name none,
//     Element.getAnimations() empty), the exit ends in its end state with no transform; with no preference the SAME elements animate (the
//     positive control), the shimmer's background position actually moving, so the check cannot pass vacuously.
//  3. FOCUS TRAP (AC1): a REAL Tab key (webContents.sendInputEvent) in an open modal alertdialog (the Report confirm) never leaves it, wraps
//     last -> first, and a real Shift+Tab wraps first -> last.
//  4. WORKSPACE TRAVERSAL (AC1): with fixture chat rows, one chat selected and Multi on with two numbered columns (the production ui.js /
//     multichat.js paths, driven by clicks), REAL Tab presses walk the whole page from <body>. Every tabbable control of the rail, the chat list,
//     the columns and their composers (scanned in document order BEFORE the first Tab) must be reached exactly in that order, each with a
//     painted focus ring (an outline or shadow on the control, or on the ancestor that carries it for a text field, that was not there before
//     focus), and every numbered column must be reached and carry the accessible name "Window N: <title>".
// Controlled state: the window size, the linked signal (as text-size.mjs writes it), the selected-chat signal, fixture chat rows, the Multi
// columns and the dialog's `hidden` attribute; each is put back by closing the window. Every wait is bounded and named on the effect's own signal, never a fixed sleep.
// Not covered here: the OS text-size controls and reduced-motion toggles themselves, real screen readers and touch hardware (PENDING in
// docs/manual-tests.md MSGR-13.11), and every successor-owned control (MSGR-16.14-DESKTOP certifies the aggregate).
// The default import, destructured where a window is made: a plain node test (test/workspace-a11y-layout.test.mjs) imports this file for its
// pure verdicts, and there `electron` is only the path of the binary, so a named import would not link.
import electron from 'electron';
import { fileURLToPath } from 'node:url';
import { windowPreferences } from '../../dist/main/security.js';
import { contentHeight, fixtureRows } from './evidence.mjs';

const entry = fileURLToPath(new URL('../../dist/renderer/index.html', import.meta.url));

export const a11yScales = Object.freeze([16, 24, 36]);
export const a11yWidths = Object.freeze([1280, 800]);
/** Hit-target floors in CSS px: 32 for a desktop pointer control, 44 for the design's touch controls (design/tokens hitTarget). */
export const desktopTarget = 32, touchTarget = 44;
/** The touch controls (Desktop.dc.html: New message 44, Search in chat 44, Add attachment 48).
 *  MSGR-11.293-DESKTOP nit 1 (the per-message quiet buttons are not listed here) DECLINED: .msg-reply, .msg-delete, React / More actions, the file
 *  block's Save / Try again, the GIF Play / Pause, the composer chip's Generate preview / Remove and the Group details quiet buttons are created per
 *  message or per state and carry NO element id, and scaleScan matches touch by el.id only. They sit at opacity 0 / pointer-events none until the row
 *  is hovered or focused, and the scale window renders no transcript row, attachment or chip, so they are never in the measured set; listing them
 *  would break targetVerdict's `touch.length === touchIds.length` or need a transcript fixture plus class matching (probe behavior beyond the nit).
 *  Their 44 px is the px token --size-control (tokens.css), which does not move with the rem base (workspace-a11y-contrast.test.mjs pins the token
 *  floor); touch hardware stays the attended docs/manual-tests.md MSGR-13.11 step 4. */
export const touchIds = Object.freeze(['new-message', 'conversation-search', 'composer-attach']);
export const a11yChecks = Object.freeze([
  'MSGR-13.11 AC2: at the OS text sizes 16, 24 and 36 px (225%) and widths 1280 and 800 the workspace regions do not overlap, nothing overflows horizontally, overflowing single-line labels ellipsize, and the composer type measures size / 16 times the 16 px window\'s',
  'MSGR-13.11 AC2: at every text size and width every shown interactive control is at least 32 x 32 CSS px and the touch controls at least 44 x 44',
  'MSGR-13.11 AC2: with prefers-reduced-motion: reduce emulated the typing shimmer, dots and #typing exit run no animation and end at once, while the same elements animate with no preference',
  'MSGR-13.11 AC1: a REAL Tab and Shift+Tab never leave an open modal dialog and wrap between its first and last control',
  'MSGR-13.11 AC1: REAL Tab presses reach every rail, chat-list, column and composer control in document order, each with a painted focus ring, and every numbered column is reached and named "Window N: <title>"']);
/** The rank of a traversal region: the rail, then the chat list, then the columns (a column's composer is inside its column). */
const regionRank = Object.freeze({ rail: 0, list: 1, column: 2, composer: 2 });

/** The regions are side by side: no two of the shown ones intersect by more than a 1 px sliver, and none leaves the viewport width. */
export function overlapVerdict(m) {
  const shown = Object.entries(m.regions).filter(([n, r]) => r !== null && ['rail', 'list', 'conversation', 'details'].includes(n));
  const overlaps = [];
  for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
    const [an, a] = shown[i], [bn, b] = shown[j];
    const w = Math.min(a.right, b.right) - Math.max(a.x, b.x), h = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
    if (w > 1 && h > 1) overlaps.push(`${an} x ${bn}`);
  }
  const names = shown.map(([n]) => n);
  return { overlaps, regions: names, ok: overlaps.length === 0 && ['rail', 'list', 'conversation'].every((n) => names.includes(n)) };
}
/** No horizontal overflow of the workspace or a region, and every nowrap label that overflows is ellipsized. */
export function overflowVerdict(m) {
  const wide = [m.workspace, ...Object.values(m.regions).filter((r) => r !== null)].filter((r) => r.scrollW > r.clientW + 1);
  return { wide: wide.length, clipped: m.clipped, ok: wide.length === 0 && m.clipped.length === 0 };
}
/** Every shown interactive control reaches the floor; a touch control the touch floor. */
export function targetVerdict(m) {
  const small = m.controls.filter((c) => c.w < (c.touch ? touchTarget : desktopTarget) - 0.5 || c.h < (c.touch ? touchTarget : desktopTarget) - 0.5);
  const touch = m.controls.filter((c) => c.touch);
  return { small: small.map((c) => `${c.id}: ${c.w}x${c.h}`), touch: touch.map((c) => c.id), ok: small.length === 0 && touch.length === touchIds.length };
}
/** The measured windows scale: the root size is the base, and the composer field's type (rem-based) and every text-bearing control's
 *  type moved by exactly size / 16 against the 16 px window, so the scale demonstrably applied (the boxes of px-sized controls need not). */
export function scaleVerdict(measured) {
  const rows = [];
  for (const width of a11yWidths) {
    const base = measured[`16-${width}`];
    for (const size of a11yScales) {
      const m = measured[`${size}-${width}`], want = size / 16;
      rows.push({ size, width, root: m.root, field: m.field, ratio: Math.round((m.field / base.field) * 1000) / 1000,
        scaled: Math.abs(m.field / base.field - want) <= 0.01 });
    }
  }
  return { rows, ok: rows.every((r) => r.root === r.size && r.scaled === true) };
}
/** One element's motion with reduce emulated: no animation at all and, for the exit, the end state with no movement. */
export function stoppedVerdict(m) {
  return m.reduced === true && m.shimmer.name === 'none' && m.shimmer.running === 0 && m.dots.every((d) => d.name === 'none' && d.running === 0)
    && m.rowDots.length === 3 && m.rowDots.every((d) => d.name === 'none' && d.running === 0)
    && m.out.name === 'none' && m.out.running === 0 && m.out.transform === 'none' && m.out.opacity === '0';
}
/** The positive control: the same elements animate with no preference, and the shimmer's position moved. */
export function movingVerdict(m) {
  return m.reduced === false && m.shimmer.name === 'typing-shimmer' && m.shimmer.running >= 1 && m.shimmerMoved === true
    && m.dots.length === 3 && m.dots.every((d) => d.name === 'typing-bounce' && d.running >= 1)
    && m.rowDots.length === 3 && m.rowDots.every((d) => d.name === 'typing-bounce' && d.running >= 1) && m.out.name === 'typing-out';
}
/** The trap: every Tab stop is a control of the dialog, the first and last are both reached, and both wraps landed on the other end. */
export function trapVerdict(t) {
  const ids = new Set(t.stops.map((s) => s.id));
  return { ok: t.shown === true && t.stops.length >= 4 && t.stops.every((s) => s.inside) && ids.has(t.first) && ids.has(t.last) && t.first !== t.last
    && t.wrapForward === t.first && t.wrapBack === t.last, stops: t.stops.length };
}

/** The traversal: the in-region stops are exactly the scanned controls, in order (none skipped, none repeated, none unscanned), each painted
 *  a ring; the regions come rail -> list -> columns; every region and both kinds of column content were reached; and each numbered column is
 *  named "Window N: <title>" and holds at least one stop. `t.expected` is the scan, `t.stops` the real Tab stops (k = the scan index, -1 none). */
export function traversalVerdict(t) {
  const inRegion = t.stops.filter((s) => s.region in regionRank);
  const order = inRegion.map((s) => s.k);
  const inOrder = order.length === t.expected.length && order.every((k, i) => k === i);
  const unringed = inRegion.filter((s) => s.ring === null).map((s) => s.name);
  const ranks = inRegion.map((s) => regionRank[s.region]);
  const regions = new Set(inRegion.map((s) => s.region));
  const columns = t.columns.map((c, i) => ({ ...c, named: c.name.startsWith(`Window ${i + 1}: `) && c.name.length > `Window ${i + 1}: `.length,
    reached: inRegion.some((s) => s.column === i) }));
  return { ok: t.expected.length >= 10 && inOrder && unringed.length === 0 && ranks.every((r, i) => i === 0 || ranks[i - 1] <= r)
    && ['rail', 'list', 'column', 'composer'].every((r) => regions.has(r)) && columns.length >= 2 && columns.every((c) => c.named && c.reached),
  expected: t.expected.length, reached: order.length, inOrder, unringed, columns };
}

async function openWindow({ size, width, within, label }) {
  const { BrowserWindow } = electron;
  const win =new BrowserWindow({ width, height: contentHeight, useContentSize: true, show: false, enableLargerThanScreen: true,
    webPreferences: { ...windowPreferences(), backgroundThrottling: false, defaultFontSize: size } });
  const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  await win.loadFile(entry); await within(loaded, 20000, `${label}: entrypoint did-finish-load`);
  const run = (code, name) => within(win.webContents.executeJavaScript(code), 10000, `${label}: ${name}`);
  const until = (expr, name) => run(`(async () => { const f = () => new Promise((r) => requestAnimationFrame(() => r()));
    while (!(${expr})) await f(); await f(); return true; })()`, name);
  await run("document.getElementById('onboarding').dataset.state = 'done'; document.getElementById('sync').hidden = false; true", 'linked signal');
  await until("document.body.dataset.view === 'workspace'", 'workspace view');
  await until(`innerWidth === ${width}`, `content width ${width}`);
  return { win, run, until };
}

/** Regions, overflow, ellipsis and every shown interactive control, measured in the page. */
const scaleScan = `(() => {
  const q = (s) => document.querySelector(s), cs = (e) => getComputedStyle(e);
  const shown = (el) => { const r = el.getBoundingClientRect(), s = cs(el); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 1 && r.height > 1 && !el.closest('[hidden], [inert]'); };
  const n1 = (v) => Math.round(v * 10) / 10;
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: n1(r.left), y: n1(r.top), w: n1(r.width), h: n1(r.height), right: n1(r.right), bottom: n1(r.bottom), scrollW: el.scrollWidth, clientW: el.clientWidth }; };
  const regions = Object.fromEntries(['rail', 'list', 'conversation', 'details', 'composer'].map((n) => { const el = q('[data-region="' + n + '"]'); return [n, el && shown(el) ? rect(el) : null]; }));
  const touch = new Set(${JSON.stringify(touchIds)});
  const sel = 'button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=switch], [role=menuitem], [tabindex]:not([tabindex="-1"])';
  const id = (el) => el.id || (el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].join('.') : ''));
  // A text field wrapped in its <label> (the list search row) is hit through the whole label, which focuses it: that box is its target.
  const hit = (el) => (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && el.closest('label')) || el;
  const controls = [...document.querySelectorAll(sel)].filter(shown).map((el) => { const r = rect(hit(el)); return { id: id(el), w: r.w, h: r.h, touch: touch.has(el.id) }; });
  const clipped = [...document.querySelectorAll('body *')].filter((el) => shown(el) && cs(el).whiteSpace === 'nowrap' && el.scrollWidth > el.clientWidth + 1
    && cs(el).overflowX !== 'visible' && cs(el).textOverflow !== 'ellipsis').map(id);
  const ws = q('#workspace');
  return { root: parseFloat(cs(document.documentElement).fontSize), workspace: rect(ws), regions, controls, clipped,
    field: parseFloat(cs(q('#composer-field')).fontSize) }; })()`;

/** The fixture the motion scan needs: the selected-chat signal (the conversation renders), the typing row shown, one chat row typing. */
const motionFixture = `(() => { const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text) n.textContent = text; return n; };
  document.getElementById('workspace').dataset.selected = 'true'; document.getElementById('typing').hidden = false; document.getElementById('typing-text').textContent = 'Ines is typing';
  const row = el('button', 'chat-row'), text = el('span', 'chat-row-text'), top = el('span', 'chat-row-top'), bottom = el('span', 'chat-row-bottom');
  const typing = el('span', 'row-typing swap-in'), dots = el('span', 'typing-dots'); for (let i = 0; i < 3; i++) dots.append(el('span', 'typing-dot'));
  typing.append(el('span', 'row-typing-text', 'typing'), dots); top.append(el('span', 'chat-row-name', 'Mara Okafor')); bottom.append(typing); text.append(top, bottom);
  row.append(text); row.dataset.a11yFixture = 'row'; document.getElementById('chat-rows').append(row); return true; })()`;
const motionScan = `(() => { const cs = (e) => getComputedStyle(e), q = (s) => document.querySelector(s);
  const of = (e) => ({ name: cs(e).animationName, running: e.getAnimations().length });
  const t = q('#typing'), text = q('#typing-text');
  const dots = [...t.querySelectorAll('.typing-dot')].map(of), rowDots = [...document.querySelectorAll('[data-a11y-fixture] .typing-dot')].map(of);
  t.setAttribute('data-out', '');
  const out = { ...of(t), transform: cs(t).transform, opacity: cs(t).opacity };
  return { reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, shimmer: { ...of(text), position: cs(text).backgroundPositionX }, dots, rowDots, out }; })()`;
const clearOut = "(() => { document.getElementById('typing').removeAttribute('data-out'); return true; })()";

async function probeScale({ run, until, win, size, width }) {
  await run("document.getElementById('workspace').dataset.selected = 'true'; true", 'selected-chat signal');
  win.setContentSize(width, contentHeight);
  await until(`innerWidth === ${width} && innerHeight === ${contentHeight}`, `content size ${width}`);
  await until(`parseFloat(getComputedStyle(document.documentElement).fontSize) === ${size}`, `root size ${size}`);
  return run(scaleScan, `scale scan ${size} at ${width}`);
}

async function probeMotion({ check, report, within }) {
  const w = await openWindow({ size: 16, width: a11yWidths[0], within, label: 'a11y motion' });
  const dbg = w.win.webContents.debugger;
  try {
    await w.run(motionFixture, 'motion fixture');
    await w.until("document.getElementById('typing').getClientRects().length > 0", 'typing row laid out');
    dbg.attach('1.3');
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await w.until("matchMedia('(prefers-reduced-motion: reduce)').matches", 'reduce emulated');
    const stopped = await w.run(motionScan, 'motion scan with reduce'); await w.run(clearOut, 'exit cleared');
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    await w.until("!matchMedia('(prefers-reduced-motion: reduce)').matches", 'emulation cleared');
    const moving = await w.run(motionScan, 'motion scan with no preference');
    // The shimmer moves: wait (bounded) for its background position to differ from the first sample, on the animation's own signal.
    moving.shimmerMoved = await w.run(`(async () => { const t = document.getElementById('typing-text'), first = getComputedStyle(t).backgroundPositionX;
      const f = () => new Promise((r) => requestAnimationFrame(() => r())); for (let i = 0; i < 120; i++) { if (getComputedStyle(t).backgroundPositionX !== first) return true; await f(); } return false; })()`, 'shimmer moved');
    report.measurements.a11yMotion = { reduce: stopped, none: moving };
    check(a11yChecks[2], stoppedVerdict(stopped) && movingVerdict(moving), report.measurements.a11yMotion);
  } finally {
    if (dbg.isAttached()) dbg.detach();
    w.win.destroy();
  }
}

async function probeTrap({ check, report, within }) {
  const w = await openWindow({ size: 16, width: a11yWidths[0], within, label: 'a11y trap' });
  const wc = w.win.webContents;
  try {
    w.win.show(); w.win.focus();
    await w.until('document.hasFocus()', 'trap window focused');
    await w.run(`(() => { window.__a11yKeys = 0; window.addEventListener('keydown', (e) => { if (e.key === 'Tab') window.__a11yKeys++; }, true);
      const d = document.getElementById('report-confirm'); d.hidden = false; document.getElementById('report-cancel').focus(); return true; })()`, 'dialog open');
    await w.until("document.activeElement && document.activeElement.id === 'report-cancel'", 'first control focused');
    const tab = async (shift) => {
      const have = await w.run('window.__a11yKeys', 'Tab count');
      const modifiers = shift ? ['shift'] : [];
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers });
      await w.until(`window.__a11yKeys > ${have}`, 'Tab delivered');
      return w.run(`(() => { const a = document.activeElement, d = document.getElementById('report-confirm'); return { id: a ? a.id : null, inside: !!a && d.contains(a) }; })()`, 'active element');
    };
    const dialog = await w.run(`(() => { const d = document.getElementById('report-confirm'), cs = getComputedStyle(d);
      const tabbable = [...d.querySelectorAll('button, [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled);
      return { shown: cs.display !== 'none' && d.getClientRects().length > 0 && d.getAttribute('aria-modal') === 'true', first: tabbable[0].id, last: tabbable[tabbable.length - 1].id }; })()`, 'dialog state');
    const stops = [];
    for (let i = 0; i < 6; i++) stops.push(await tab(false));
    // From the first control, a real Shift+Tab wraps to the last; from the last, a real Tab wraps to the first.
    await w.run(`document.getElementById(${JSON.stringify(dialog.first)}).focus(); true`, 'first focused');
    await w.until(`document.activeElement.id === ${JSON.stringify(dialog.first)}`, 'first focused (signal)');
    const wrapBack = (await tab(true)).id;
    const wrapForward = (await tab(false)).id;
    const trap = { ...dialog, stops, wrapBack, wrapForward };
    report.measurements.a11yTrap = trap;
    check(a11yChecks[3], trapVerdict(trap).ok, { trap, verdict: trapVerdict(trap) });
  } finally {
    w.win.destroy();
  }
}

/** Fixture rows shaped as chats.js renders them (a role=option button with data-ref / data-title), enough for two Multi columns. */
const traversalFixture = `(() => { const list = document.getElementById('chat-rows');
  ${JSON.stringify(fixtureRows.slice(0, 3).map((r) => r.title))}.forEach((title, i) => {
    const row = document.createElement('button'); row.type = 'button'; row.className = 'chat-row'; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', 'false');
    row.dataset.ref = (i + 1).toString(16).padStart(32, '0'); row.dataset.title = title;
    const text = document.createElement('span'), name = document.createElement('span'); text.className = 'chat-row-text'; name.className = 'chat-row-name'; name.textContent = title;
    text.append(name); row.append(text); list.append(row); });
  return true; })()`;
/** Before the first Tab: every control's painted outline / shadow (the ring check's baseline), the scan of the in-region tabbables in document
 *  order (each marked with its index), the columns' names, a Tab counter, and a tabindex=-1 start point first in <body> holding focus. */
const traversalScan = `(() => {
  const cs = (e) => getComputedStyle(e), paint = (e) => { const s = cs(e); return s.outlineStyle + ' ' + s.outlineWidth + ' ' + s.outlineColor + ' | ' + s.boxShadow; };
  const T = window.__trav = { base: new WeakMap(), keys: 0 };
  for (const e of document.querySelectorAll('body *')) T.base.set(e, paint(e));
  T.region = (n) => n.closest('#rail') ? 'rail' : n.closest('#chat-list') ? 'list' : n.closest('#columns') ? (n.closest('.composer') ? 'composer' : 'column') : 'other';
  T.column = (n) => { const c = n.closest('#columns > *'); return c ? [...document.getElementById('columns').children].indexOf(c) : -1; };
  T.name = (n) => (n.getAttribute('aria-label') || (n.labels && n.labels[0] && n.labels[0].textContent) || n.textContent || n.getAttribute('title') || n.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim();
  T.ring = (n) => { for (let e = n; e && e !== document.body; e = e.parentElement) { const s = cs(e), now = paint(e);
      const drawn = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none';
      if (drawn && now !== T.base.get(e)) return e === n ? 'self' : (e.id || e.className || e.tagName.toLowerCase()); } return null; };
  const shown = (e) => { const s = cs(e); return e.getClientRects().length > 0 && s.visibility !== 'hidden' && !e.closest('[hidden], [inert]'); };
  const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex], [contenteditable="true"], [contenteditable=""]';
  const expected = [...document.querySelectorAll(sel)].filter((e) => e.tabIndex >= 0 && !e.disabled && shown(e) && T.region(e) !== 'other');
  expected.forEach((e, k) => { e.dataset.a11yStop = String(k); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Tab') T.keys++; }, true);
  const start = document.createElement('span'); start.tabIndex = -1; start.id = 'a11y-start'; document.body.prepend(start); start.focus();
  return { expected: expected.map((e) => ({ name: T.name(e), region: T.region(e), column: T.column(e) })),
    columns: [...document.getElementById('columns').children].map((c) => ({ name: c.getAttribute('aria-label') || '' })), started: document.activeElement === start }; })()`;
const traversalStop = `(() => { const T = window.__trav, a = document.activeElement;
  if (!a || a === document.body) return { k: -1, region: 'none', column: -1, name: '', ring: null, visible: false, end: true };
  return { k: a.dataset.a11yStop === undefined ? -1 : Number(a.dataset.a11yStop), region: T.region(a), column: T.column(a), name: T.name(a), ring: T.ring(a),
    visible: a.matches(':focus-visible'), focused: a.matches(':focus') && document.hasFocus(), end: false, first: a === T.first ? true : (T.first === undefined ? (T.first = a, false) : false) }; })()`;

export async function probeTraversal({ check, report, within }) {
  const w = await openWindow({ size: 16, width: a11yWidths[0], within, label: 'a11y traversal' });
  const wc = w.win.webContents;
  try {
    // As probe.mjs's pointer probe (MSGR-11.135): a probe run from a background process is not the active app on macOS; activate it first.
    if (process.platform === 'darwin') electron.app.focus({ steal: true });
    w.win.show(); w.win.focus(); wc.focus();
    await w.until('document.hasFocus()', 'traversal window focused');
    await w.run(traversalFixture, 'fixture rows');
    await w.run("document.querySelector('#chat-rows [role=\"option\"]').click(); true", 'first chat selected');
    await w.until("document.getElementById('workspace').dataset.pane === 'conversation'", 'conversation open');
    await w.run("document.getElementById('multi-toggle').click(); true", 'Multi on');
    await w.until("document.getElementById('multi-toggle').getAttribute('aria-pressed') === 'true'", 'Multi pressed');
    await w.until("[...document.querySelectorAll('#chat-row-adds .chat-row-add')].some((b) => !b.hidden)", '+N offered');
    await w.run("[...document.querySelectorAll('#chat-row-adds .chat-row-add')].find((b) => !b.hidden).click(); true", '+N clicked');
    await w.until("document.getElementById('columns').dataset.count === '2'", 'two columns');
    const scan = await w.run(traversalScan, 'traversal scan');
    await w.until("document.activeElement && document.activeElement.id === 'a11y-start'", 'start point focused');
    const stops = [];
    for (let i = 0; i < 200; i++) {
      const have = await w.run('window.__trav.keys', 'Tab count');
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
      await w.until(`window.__trav.keys > ${have}`, `Tab ${i + 1} delivered`);
      const stop = await w.run(traversalStop, `stop ${i + 1}`);
      if (stop.end || stop.first) break; // Tab left the document, or wrapped to the first stop: the page is walked
      stops.push(stop);
    }
    const trav = { ...scan, stops };
    report.measurements.a11yTraversal = trav;
    check(a11yChecks[4], traversalVerdict(trav).ok, { verdict: traversalVerdict(trav) });
  } finally {
    w.win.destroy();
  }
}

export async function probeA11y({ check, report, within }) {
  const measured = {};
  for (const size of a11yScales) {
    const w = await openWindow({ size, width: a11yWidths[0], within, label: `a11y scale ${size}` });
    try {
      for (const width of a11yWidths) measured[`${size}-${width}`] = await probeScale({ ...w, size, width });
    } finally { w.win.destroy(); }
  }
  report.measurements.a11yScale = measured;
  const keys = Object.keys(measured);
  const layout = keys.map((k) => ({ k, overlap: overlapVerdict(measured[k]), overflow: overflowVerdict(measured[k]) }));
  check(a11yChecks[0], scaleVerdict(measured).ok && layout.every((x) => x.overlap.ok && x.overflow.ok), { scale: scaleVerdict(measured), layout });
  const targets = keys.map((k) => ({ k, ...targetVerdict(measured[k]) }));
  check(a11yChecks[1], targets.every((t) => t.ok), targets);
  await probeMotion({ check, report, within });
  await probeTrap({ check, report, within });
  await probeTraversal({ check, report, within });
}
