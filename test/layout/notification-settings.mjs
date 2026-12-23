// MSGR-16.6-DESKTOP: Settings > Notifications MEASURED in the production-sandboxed layout window at every probe width (no Electron import at module level:
// the gate, test/notification-settings-layout.test.mjs, re-derives the verdicts from the retained measurements). The design of record has no Notifications
// artboard (named gap: Desktop.dc.html's only Notifications row is Group details > Mentions only, MSGR-16.7), so what is checked is the Privacy card
// vocabulary the radiogroup reuses: the three radio buttons are each at least the settings option height TOKEN tall (--ws-timer-option-height, read from
// the page, never a literal here), do not overlap, sit inside the section, and the section grew past its unavailable placeholder; a real ArrowDown keypress
// moves focus to the next radio with a visible focus ring. The probe window has no preload bridge, so the entrypoint's notification-settings.js returned
// at load; the probe runs the SAME shipped source once more with a controlled layout-only bridge. Whether main answers ready is
// test/notification-settings-capability.test.mjs's; the script's behaviour is test/notification-settings-ui.test.mjs's.
import { readFile } from 'node:fs/promises';

export const notificationSettingsChecks = Object.freeze([
  'MSGR-16.6: Settings > Notifications shows three radio buttons, each at least the settings option height token tall, none overlapping, all inside a section taller than its unavailable placeholder, at every probe width',
  'MSGR-16.6: the checked radio is the only tab stop and a real ArrowDown moves focus to the next radio with a visible focus ring']);

const intersects = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
const inside = (inner, outer) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.w <= outer.x + outer.w + 1 && inner.y + inner.h <= outer.y + outer.h + 1;
/** One width, judged. `placeholder` is the unavailable section's height; `m` the ready measurement. */
export function optionsVerdict(placeholder, m) {
  if (!placeholder || !m || !Array.isArray(m.radios)) return { ok: false };
  const token = parseFloat(m.token), count = m.radios.length === 3;
  const tall = count && m.radios.every((r) => r.h >= token - 0.5 && r.w > 0 && r.minHeight === m.token);
  const apart = count && m.radios.every((r, i) => m.radios.every((o, j) => i === j || !intersects(r, o)));
  const within = count && m.radios.every((r) => inside(r, m.section));
  const grown = m.section.h > placeholder.h + 0.5;
  const marked = count && m.checked === 1 && m.roles.every((r) => r === 'radio') && m.group === 'radiogroup';
  return { ok: Number.isFinite(token) && tall && apart && within && grown && marked, tall, apart, within, grown, marked };
}
/** The keyboard clause: ONE tab stop, on the checked radio; the arrow moved focus one radio on with a visible ring. */
export function keyboardVerdict(k) {
  if (!k) return { ok: false };
  const stop = k.before.tabStops.length === 1 && k.before.tabStops[0] === k.before.checked;
  const moved = k.after.focus === (k.before.checked + 1) % 3 && k.after.tabStops.length === 1 && k.after.tabStops[0] === k.after.focus;
  const ring = k.after.outlineStyle !== 'none' && parseFloat(k.after.outlineWidth) > 0 && k.after.focusVisible === true;
  return { ok: stop && moved && ring && k.after.checked === k.before.checked, stop, moved, ring };
}

const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
// The bridge is installed ONCE (the script holds it from load): a stateful controlled notifications.status / notifications.set.
const bridge = `(() => {
  window.__notifLevel = 'name'; window.__notifLive = true;
  window.msgr = Object.freeze({ invoke: async (channel, payload) => {
    if (!window.__notifLive) throw new Error('layout probe over');
    if (channel === 'notifications.set') { window.__notifLevel = payload.level; return { schemaVersion: 1, done: true, state: 'saved' }; }
    return { schemaVersion: 1, level: window.__notifLevel, levels: 'nameAndMessage name nothing', labels: 'Name and message\\nName only\\nNo name or message', state: 'ready', note: '' }; } });
  return true; })()`;
const show = `(() => { const s = document.getElementById('notifications'); window.__notifBefore = { view: document.body.dataset.view ?? null, hidden: s.hidden };
  document.body.dataset.view = 'settings'; s.hidden = false; return true; })()`;
const measure = `(() => {
  const by = (id) => document.getElementById(id), section = by('notifications'), group = by('notifications-options');
  const box = (n) => { const b = n.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
  const radios = [...group.children], root = getComputedStyle(document.documentElement);
  return { token: root.getPropertyValue('--ws-timer-option-height').trim(), section: box(section), shown: section.getClientRects().length > 0, state: section.dataset.state, group: group.getAttribute('role'),
    roles: radios.map((r) => r.getAttribute('role')), checked: radios.filter((r) => r.getAttribute('aria-checked') === 'true').length,
    radios: radios.map((r) => ({ ...box(r), minHeight: getComputedStyle(r).minHeight, text: r.textContent })) }; })()`;
const placeholderMeasure = `(() => { const s = document.getElementById('notifications'); const b = s.getBoundingClientRect(); return { h: b.height, shown: s.getClientRects().length > 0, state: s.dataset.state }; })()`;
const keyState = `(() => { const group = document.getElementById('notifications-options'), radios = [...group.children], on = document.activeElement, c = getComputedStyle(on);
  return { focus: radios.indexOf(on), checked: radios.findIndex((r) => r.getAttribute('aria-checked') === 'true'), tabStops: radios.map((r, i) => (r.tabIndex === 0 ? i : -1)).filter((i) => i >= 0),
    outlineStyle: c.outlineStyle, outlineWidth: c.outlineWidth, focusVisible: on.matches(':focus-visible') }; })()`;

export async function probeNotificationSettings({ win, run, until, check, report, resize, widths }) {
  const source = await readFile(new URL('../../src/renderer/notification-settings.js', import.meta.url), 'utf8');
  const wc = win.webContents;
  win.show(); win.focus();
  await resize(widths[0]);
  await run(show, 'Settings > Notifications shown');
  await run(frames, 'notifications placeholder painted');
  // The unavailable placeholder (no bridge yet): its section height is the control the ready section must exceed at every width.
  const placeholders = {};
  for (const w of widths) { await resize(w); await run(frames, `placeholder at ${w}`); placeholders[w] = await run(placeholderMeasure, `placeholder at ${w}`); }
  await run(bridge, 'controlled layout-only notifications bridge');
  await run(source, 'production notification-settings script for measurements');
  await until(`document.getElementById('notifications').dataset.state === 'ready' && document.getElementById('notifications-options').children.length === 3`, 'the radiogroup built by the production script');
  const perWidth = {};
  for (const w of widths) {
    await resize(w); await run(frames, `ready at ${w}`);
    const m = await run(measure, `notifications ready at ${w}`);
    perWidth[w] = { placeholder: placeholders[w], ready: m, verdict: optionsVerdict(placeholders[w], m) };
  }
  // The real keyboard: focus the checked radio (the one tab stop), then a real ArrowDown through the input pipeline.
  await resize(widths[0]);
  await run(`(() => { const r = [...document.getElementById('notifications-options').children].find((x) => x.getAttribute('aria-checked') === 'true'); r.focus(); window.__notifKeys = 0;
    document.addEventListener('keydown', () => { window.__notifKeys++; }, { once: true, capture: true }); return true; })()`, 'checked radio focused');
  const before = await run(keyState, 'before the arrow');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Down' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
  await until('window.__notifKeys === 1', 'the real ArrowDown reached the page');
  await until(`document.activeElement !== null && document.activeElement.parentNode === document.getElementById('notifications-options') && document.activeElement.getAttribute('aria-checked') !== 'true'`, 'focus moved to the next radio');
  const after = await run(keyState, 'after the arrow');
  const keyboard = { before, after };
  // Put the page back: the section hidden as before, the script's bridge refusing (so a later view change re-reads nothing useful).
  await run(`(() => { window.__notifLive = false; const s = document.getElementById('notifications'), g = document.getElementById('notifications-options');
    document.activeElement?.blur?.(); g.replaceChildren(); g.hidden = true; delete g.dataset.levels; s.dataset.state = 'unavailable'; s.hidden = window.__notifBefore.hidden;
    if (window.__notifBefore.view === null) delete document.body.dataset.view; else document.body.dataset.view = window.__notifBefore.view;
    delete window.msgr; delete window.__notifBefore; delete window.__notifKeys; delete window.__notifLevel; return true; })()`, 'notifications probe state removed');
  report.measurements.notificationSettings = { perWidth, keyboard };
  const verdicts = Object.fromEntries(Object.entries(perWidth).map(([w, p]) => [w, p.verdict]));
  check(notificationSettingsChecks[0], Object.values(verdicts).length === widths.length && Object.values(verdicts).every((v) => v.ok === true), verdicts);
  check(notificationSettingsChecks[1], keyboardVerdict(keyboard).ok === true, { keyboard, verdict: keyboardVerdict(keyboard) });
}
