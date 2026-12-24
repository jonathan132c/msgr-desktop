// MSGR-16.8-DESKTOP: Settings > Notifications' "When the window is closed" card MEASURED in the production-sandboxed layout window at every probe width (no
// Electron import at module level: the gate, test/background-layout.test.mjs, re-derives the verdicts from the retained measurements). The design of record has
// no tray, menu bar, dock badge or login-item artboard and no Settings row for them (named gap: Desktop.dc.html, DesktopSettings.dc.html), so what is checked is
// the Privacy card vocabulary the two switches reuse: each switch's hit target is at least the control-size TOKEN tall (--size-control, read from the page, never a
// literal here), each row is at least the switch-row token tall, the two rows do not overlap, switches and rows sit inside #notifications, and a REAL click
// (mouse input) toggles a switch while a real Tab moves focus to the next with a visible focus ring. The probe window has no preload bridge, so the entrypoint's
// background.js returned at load; the probe runs the SAME shipped source once more with a controlled layout-only bridge. Whether main answers ready is
// test/background-capability.test.mjs's; the script's behaviour is test/background-ui.test.mjs's.
import { readFile } from 'node:fs/promises';

export const backgroundChecks = Object.freeze([
  'MSGR-16.8: Settings > Notifications shows two role=switch rows with main\'s words, each switch at least the control-size token tall and each row at least the switch-row token tall, the rows not overlapping, all inside the section, at every probe width',
  'MSGR-16.8: a real click toggles the switch (aria-checked from the controlled answer) and a real Tab moves focus to the next switch with a visible focus ring']);

const intersects = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
const inside = (inner, outer) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.w <= outer.x + outer.w + 1 && inner.y + inner.h <= outer.y + outer.h + 1;
/** One width, judged. `placeholder` is the unavailable section's height; `m` the ready measurement. */
export function switchesVerdict(placeholder, m) {
  if (!placeholder || !m || !Array.isArray(m.switches) || !Array.isArray(m.rows)) return { ok: false };
  const token = parseFloat(m.token), count = m.switches.length === 2 && m.rows.length === 2;
  const tall = count && m.switches.every((s) => s.h >= token - 0.5 && s.w > 0);
  const apart = count && !intersects(m.rows[0], m.rows[1]) && !intersects(m.switches[0], m.switches[1]);
  const within = count && m.switches.every((s) => inside(s, m.section)) && m.rows.every((r) => inside(r, m.section)) && inside(m.card, m.section);
  // The card's rows exist in both states (its markup is static) and the unavailable note is the longer text, so the section does not grow past the placeholder:
  // what the ready state adds is main's words in each row (`labelled`) and a row at least the switch-row TOKEN tall (--ws-privacy-switch-row) in a laid-out section.
  const rowToken = parseFloat(m.rowToken), rowsTall = count && Number.isFinite(rowToken) && m.rows.every((r) => r.h >= rowToken - 0.5) && m.section.h > 0 && placeholder.shown === true;
  const marked = count && m.roles.every((r) => r === 'switch') && m.labelled.every((l) => l === true) && m.state === 'ready';
  return { ok: Number.isFinite(token) && tall && apart && within && rowsTall && marked, tall, apart, within, rowsTall, marked };
}
/** The interaction clause: a real click flipped the first switch; a real Tab then focused the second, with a visible ring. */
export function interactionVerdict(k) {
  if (!k) return { ok: false };
  const toggled = k.clicked.before !== k.clicked.after && k.clicked.sets === 1;
  const moved = k.tab.focus === 1 && k.tab.focusVisible === true;
  const ring = k.tab.outlineStyle !== 'none' && parseFloat(k.tab.outlineWidth) > 0;
  return { ok: toggled && moved && ring, toggled, moved, ring };
}

const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
// The bridge is installed ONCE (the script holds it from load): a stateful controlled background.status / background.set.
const bridge = `(() => {
  window.__bgState = { enabled: false, openAtLogin: false }; window.__bgSets = 0; window.__bgLive = true;
  window.msgr = Object.freeze({ invoke: async (channel, payload) => {
    if (!window.__bgLive) throw new Error('layout probe over');
    if (channel === 'background.set') { window.__bgSets++; window.__bgState = { enabled: payload.enabled, openAtLogin: payload.openAtLogin }; return { schemaVersion: 1, done: true, state: 'saved' }; }
    return { schemaVersion: 1, ...window.__bgState, loginSupported: true, label: 'Keep Messenger in the tray when closed', loginLabel: 'Open Messenger when you sign in to this computer',
      hint: 'Messages and calls keep arriving while the window is closed. Quit Messenger from its menu to stop.', state: 'ready', note: '' }; } });
  return true; })()`;
const show = `(() => { const s = document.getElementById('notifications'); window.__bgBefore = { view: document.body.dataset.view ?? null, hidden: s.hidden };
  document.body.dataset.view = 'settings'; s.hidden = false; return true; })()`;
const measure = `(() => {
  const by = (id) => document.getElementById(id), section = by('notifications'), card = by('background-card');
  const box = (n) => { const b = n.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
  const switches = [by('background-switch'), by('background-login')], rows = switches.map((s) => s.closest('.privacy-row')), root = getComputedStyle(document.documentElement);
  return { token: root.getPropertyValue('--size-control').trim(), rowToken: root.getPropertyValue('--ws-privacy-switch-row').trim(), section: box(section), card: box(card), shown: card.getClientRects().length > 0, state: card.dataset.state,
    roles: switches.map((s) => s.getAttribute('role')), labelled: switches.map((s) => (s.getAttribute('aria-labelledby') ?? '').split(' ').every((id) => (by(id)?.textContent ?? '') !== '')),
    switches: switches.map((s) => ({ ...box(s), checked: s.getAttribute('aria-checked') })), rows: rows.map(box) }; })()`;
const placeholderMeasure = `(() => { const s = document.getElementById('notifications'); const b = s.getBoundingClientRect(); return { h: b.height, shown: s.getClientRects().length > 0, state: document.getElementById('background-card').dataset.state }; })()`;
const keyState = `(() => { const list = [document.getElementById('background-switch'), document.getElementById('background-login')], on = document.activeElement, c = getComputedStyle(on);
  return { focus: list.indexOf(on), outlineStyle: c.outlineStyle, outlineWidth: c.outlineWidth, focusVisible: on.matches(':focus-visible') }; })()`;

export async function probeBackground({ win, run, until, check, report, resize, widths }) {
  const source = await readFile(new URL('../../src/renderer/background.js', import.meta.url), 'utf8');
  const wc = win.webContents;
  win.show(); win.focus();
  await resize(widths[0]);
  await run(show, 'Settings > Notifications shown');
  await run(frames, 'background placeholder painted');
  // The unavailable placeholder (no bridge yet): its section height is the control the ready section must exceed at every width.
  const placeholders = {};
  for (const w of widths) { await resize(w); await run(frames, `placeholder at ${w}`); placeholders[w] = await run(placeholderMeasure, `placeholder at ${w}`); }
  await run(bridge, 'controlled layout-only background bridge');
  await run(source, 'production background script for measurements');
  await until(`document.getElementById('background-card').dataset.state === 'ready'`, 'the switches enabled by the production script');
  const perWidth = {};
  for (const w of widths) {
    await resize(w); await run(frames, `ready at ${w}`);
    const m = await run(measure, `background ready at ${w}`);
    perWidth[w] = { placeholder: placeholders[w], ready: m, verdict: switchesVerdict(placeholders[w], m) };
  }
  // The real pointer: a left click on the first switch (a trusted click), then a real Tab through the input pipeline.
  await resize(widths[0]);
  const p = await run(`(() => { window.__bgScroll = []; for (let n = document.getElementById('background-switch'); n; n = n.parentElement) window.__bgScroll.push([n, n.scrollTop]);
    document.getElementById('background-switch').scrollIntoView({ block: 'center' }); const r = document.getElementById('background-switch').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`, 'where the first switch is');
  const before = await run(`document.getElementById('background-switch').getAttribute('aria-checked')`, 'the switch before the click');
  wc.sendInputEvent({ type: 'mouseMove', ...p }); wc.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
  await until(`window.__bgSets === 1 && document.getElementById('background-switch').getAttribute('aria-checked') !== ${JSON.stringify(before)}`, 'the real click toggled the switch through main\'s answer');
  const after = await run(`document.getElementById('background-switch').getAttribute('aria-checked')`, 'the switch after the click');
  const sets = await run('window.__bgSets', 'background.set calls');
  await run(`(() => { document.getElementById('background-switch').focus(); window.__bgKeys = 0; document.addEventListener('keydown', () => { window.__bgKeys++; }, { once: true, capture: true }); return true; })()`, 'first switch focused');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
  await until(`window.__bgKeys === 1 && document.activeElement === document.getElementById('background-login')`, 'a real Tab moved focus to the login switch');
  const tab = await run(keyState, 'after the Tab');
  const interaction = { clicked: { before, after, sets }, tab };
  // Put the page back: the section hidden as before, the script's bridge refusing (so a later view change re-reads nothing useful).
  await run(`(() => { window.__bgLive = false; const s = document.getElementById('notifications'), c = document.getElementById('background-card');
    document.activeElement?.blur?.(); c.dataset.state = 'unavailable'; for (const id of ['background-switch', 'background-login']) { const b = document.getElementById(id); b.disabled = true; b.setAttribute('aria-checked', 'false'); }
    for (const id of ['background-label', 'background-hint', 'background-login-label']) document.getElementById(id).textContent = '';
    document.getElementById('background-note').textContent = 'Background settings are not available on this computer yet.'; s.hidden = window.__bgBefore.hidden;
    if (window.__bgBefore.view === null) delete document.body.dataset.view; else document.body.dataset.view = window.__bgBefore.view;
    for (const [n, top] of window.__bgScroll) n.scrollTop = top;
    delete window.msgr; delete window.__bgBefore; delete window.__bgKeys; delete window.__bgState; delete window.__bgSets; delete window.__bgScroll; return true; })()`, 'background probe state removed');
  wc.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 }); // the pointer leaves the card: no later probe starts with a hover under it
  report.measurements.background = { perWidth, interaction };
  const verdicts = Object.fromEntries(Object.entries(perWidth).map(([w, v]) => [w, v.verdict]));
  check(backgroundChecks[0], Object.values(verdicts).length === widths.length && Object.values(verdicts).every((v) => v.ok === true), verdicts);
  check(backgroundChecks[1], interactionVerdict(interaction).ok === true, { interaction, verdict: interactionVerdict(interaction) });
}
