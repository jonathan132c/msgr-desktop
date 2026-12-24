// MSGR-16.7-DESKTOP: Group details' Notifications row and the mute menu MEASURED in the production-sandboxed layout window (no Electron import at module
// level: the gate, test/chat-mute-layout.test.mjs, re-derives the verdicts from the retained measurements). The design of record (Desktop.dc.html, Group
// details card) draws ONE row, [Notifications | Mentions only]: 44 px tall, its two texts at the two ends (space-between), the value in the muted colour, the
// FIRST row of the card above Who can send (here a card of its own above the "Permissions" heading, outside that group: a named gap). It has no mute menu (named gap: the menu reuses the folder menu / timer menu surface). The card's rows are the
// shared .details-row (this panel pads them with --space-4, the artboard's 14 px is a known difference of the shared vocabulary, not a new value).
// The probe window has no preload bridge, so the entrypoint's chat-mute.js returned at load; the probe installs a controlled layout-only bridge, adds the one
// selected group row the script reads, shows the (otherwise roster-gated) card, and runs the SAME shipped source once more. A REAL mouse click opens the menu
// (isTrusted), a real ArrowDown moves focus and a real Escape closes it with focus back on the row. Whether main answers is chat-mute-capability's; the
// script's behaviour is chat-mute-ui.test.mjs's.
import { readFile } from 'node:fs/promises';

export const chatMuteChecks = Object.freeze([
  'MSGR-16.7: Group details\' Notifications row is the FIRST row of its card, above Who can send and outside the Permissions group: at least 44 px tall, its label at the start and its value at the end on one line, the value in the muted token colour, the same padding as the card\'s other rows',
  'MSGR-16.7: a real click opens the mute menu inside the window, under the Notifications row, of at least 44 px items with the Mentions only checkbox last; a real ArrowDown moves focus one item and a real Escape closes it with focus back on the row']);

const near = (a, b, t = 1.5) => Math.abs(a - b) <= t;
/** The row, judged. `m` is the row measurement; `next` the following (Who can send) row's. */
export function rowVerdict(m) {
  if (!m?.row || !m.next || !m.label || !m.value) return { ok: false };
  // The first row of its OWN card, outside the "Permissions" group (#group-rules), so that group's name never covers it.
  const first = m.firstChild === true && m.outsideRules === true && m.row.tag === 'BUTTON';
  const tall = m.row.h >= 44 - 0.5 && m.minHeight === m.token;
  const ends = near(m.label.x, m.row.x + m.padLeft) && near(m.value.x + m.value.w, m.row.x + m.row.w - m.padRight) && m.value.x > m.label.x + m.label.w;
  const online = near(m.label.y + m.label.h / 2, m.value.y + m.value.h / 2, 2) && near(m.row.y + m.row.h / 2, m.label.y + m.label.h / 2, 2);
  const muted = m.value.color === m.mutedColor && m.label.color !== m.mutedColor;
  const spaced = m.justify === 'space-between' && m.display === 'flex' && m.padLeft === m.next.padLeft && m.padRight === m.next.padRight && m.row.y + m.row.h <= m.next.y + 1;
  const marked = m.haspopup === 'menu' && m.valueText !== '';
  return { ok: first && tall && ends && online && muted && spaced && marked, first, tall, ends, online, muted, spaced, marked };
}
/** The open menu, judged. */
export function menuVerdict(m) {
  if (!m?.menu || !m.row || !Array.isArray(m.items)) return { ok: false };
  const inside = m.menu.x >= -0.5 && m.menu.y >= -0.5 && m.menu.x + m.menu.w <= m.viewport.w + 0.5 && m.menu.y + m.menu.h <= m.viewport.h + 0.5;
  // Under the row, or (when the menu does not fit below it) clamped against the window's bottom edge, as the timer menu is (timer.js fit()); end-aligned to the row or kept inside.
  const anchored = (near(m.menu.y, m.row.y + m.row.h, 2) || near(m.menu.y + m.menu.h, m.viewport.h, 2)) && (near(m.menu.x + m.menu.w, m.row.x + m.row.w, 2) || m.menu.x >= -0.5);
  const items = m.items.length === 7 && m.items.every((i) => i.h >= 44 - 0.5 && i.w > 0) && m.roles.slice(0, 6).every((r) => r === 'menuitemradio') && m.roles[6] === 'menuitemcheckbox';
  const checkedFirst = m.checked[0] === 'true' && m.focus === 0;
  return { ok: inside && anchored && items && checkedFirst, inside, anchored, items, checkedFirst };
}
/** The keyboard clause. */
export function keyboardVerdict(k) {
  if (!k) return { ok: false };
  const moved = k.afterArrow.focus === 1 && k.afterArrow.ring === true;
  const closed = k.afterEscape.menuHidden === true && k.afterEscape.focusOnRow === true && k.afterEscape.expanded === 'false';
  return { ok: moved && closed, moved, closed };
}

const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
const REF = 'c'.repeat(32);
// The bridge is installed ONCE (the script holds it from load): a controlled chats.mute for a group; chats.setMute is never expected.
const bridge = `(() => { window.__muteSends = 0;
  window.msgr = Object.freeze({ invoke: async (channel) => {
    if (channel === 'chats.setMute') { window.__muteSends++; return { schemaVersion: 1, done: true, state: 'applied', announcement: 'Notification setting saved.' }; }
    return { schemaVersion: 1, found: true, kind: 'group', state: 'off', mentionsOnly: true, mentionsAllowed: true, settable: true, label: 'Mute notifications…', value: 'Mentions only',
      presets: 'off 1h 8h 1d 7d always', presetLabels: 'Unmute\\nMute for 1 hour\\nMute for 8 hours\\nMute for 1 day\\nMute for 7 days\\nAlways' }; } });
  return true; })()`;
const show = `(() => { const by = (id) => document.getElementById(id), rows = by('chat-rows');
  const row = document.createElement('button'); row.className = 'chat-row'; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', 'true'); row.dataset.ref = '${REF}'; row.dataset.kind = 'group'; row.id = 'mute-probe-row';
  rows.prepend(row);
  // The roster-gated card (groups-members.js shows it once a roster is ready): shown, with every ancestor up to the details column.
  const undo = []; for (let n = by('group-rules'); n && n !== document.body; n = n.parentElement) { if (n.hidden) { undo.push(n.id || null); n.hidden = false; n.dataset.mutePeek = '1'; } }
  by('group-rules-title').hidden = false;
  window.__muteBefore = { view: document.body.dataset.view ?? null, details: document.getElementById('workspace')?.dataset.details ?? null };
  return true; })()`;
const measure = `(() => { const by = (id) => document.getElementById(id), row = by('chat-notify-row'), rules = by('group-rules');
  const box = (n) => { const b = n.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
  const label = row.children[0], value = row.children[1], cs = getComputedStyle(row), next = rules.querySelector('[data-permission="sendMessages"]'), ns = getComputedStyle(next);
  const probe = document.createElement('i'); probe.style.color = 'var(--color-muted)'; document.body.appendChild(probe); const mutedColor = getComputedStyle(probe).color; probe.remove();
  const root = getComputedStyle(document.documentElement);
  return { row: { ...box(row), tag: row.tagName }, firstChild: row.parentElement?.firstElementChild === row, outsideRules: !rules.contains(row), label: { ...box(label), color: getComputedStyle(label).color }, value: { ...box(value), color: getComputedStyle(value).color },
    minHeight: cs.minHeight, token: root.getPropertyValue('--size-control').trim(), padLeft: parseFloat(cs.paddingLeft), padRight: parseFloat(cs.paddingRight), justify: cs.justifyContent, display: cs.display,
    mutedColor, haspopup: row.getAttribute('aria-haspopup'), valueText: value.textContent, hidden: row.hidden,
    next: { ...box(next), padLeft: parseFloat(ns.paddingLeft), padRight: parseFloat(ns.paddingRight) } }; })()`;
const menuState = `(() => { const by = (id) => document.getElementById(id), menu = by('mute-menu'), row = by('chat-notify-row'), items = [...menu.children];
  const box = (n) => { const b = n.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
  return { menu: box(menu), row: box(row), viewport: { w: window.innerWidth, h: window.innerHeight }, items: items.map(box), roles: items.map((i) => i.getAttribute('role')),
    checked: items.map((i) => i.getAttribute('aria-checked')), focus: items.indexOf(document.activeElement), hidden: menu.hidden }; })()`;
const keyState = `(() => { const menu = document.getElementById('mute-menu'), row = document.getElementById('chat-notify-row'), items = [...menu.children], on = document.activeElement;
  return { focus: items.indexOf(on), ring: on ? on.matches(':focus-visible') && parseFloat(getComputedStyle(on).outlineWidth) > 0 : false, menuHidden: menu.hidden, focusOnRow: on === row,
    expanded: row.getAttribute('aria-expanded') }; })()`;

export async function probeChatMute({ win, run, until, check, report, resize, widths }) {
  const source = await readFile(new URL('../../src/renderer/chat-mute.js', import.meta.url), 'utf8');
  const wc = win.webContents;
  win.show(); win.focus();
  await resize(widths[0]);
  await run(show, 'a selected group row and the shown card');
  await run(bridge, 'controlled layout-only chats.mute bridge');
  await run(source, 'production chat-mute script for measurements');
  await until(`document.getElementById('chat-notify-row').hidden === false && document.getElementById('chat-notify-value').textContent === 'Mentions only'`, 'the Notifications row painted by the production script');
  await run(frames, 'notifications row painted');
  const m = await run(measure, 'notifications row measured');
  // A REAL click at the row's centre (the script ignores an untrusted click).
  const x = Math.round(m.row.x + m.row.w / 2), y = Math.round(m.row.y + m.row.h / 2);
  wc.sendInputEvent({ type: 'mouseMove', x, y }); wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  await until(`document.getElementById('mute-menu').hidden === false && document.getElementById('mute-menu').children.length === 7`, 'the real click opened the mute menu');
  await run(frames, 'menu painted');
  const menu = await run(menuState, 'menu measured');
  await run(`(() => { window.__muteKeys = 0; document.addEventListener('keydown', () => { window.__muteKeys++; }, { once: true, capture: true }); return true; })()`, 'key counter');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Down' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
  await until('window.__muteKeys === 1', 'the real ArrowDown reached the page');
  await until(`[...document.getElementById('mute-menu').children].indexOf(document.activeElement) === 1`, 'focus moved to the second item');
  const afterArrow = await run(keyState, 'after the arrow');
  await run(`(() => { window.__muteKeys = 0; document.addEventListener('keydown', () => { window.__muteKeys++; }, { once: true, capture: true }); return true; })()`, 'key counter again');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until('window.__muteKeys === 1', 'the real Escape reached the page');
  await until(`document.getElementById('mute-menu').hidden === true && document.activeElement === document.getElementById('chat-notify-row')`, 'the menu closed, focus on the row');
  const afterEscape = await run(keyState, 'after Escape');
  const sends = await run('window.__muteSends', 'requests sent');
  // Put the page back: the probe row gone, the card hidden as before, the bridge removed.
  await run(`(() => { document.getElementById('mute-probe-row')?.remove(); document.getElementById('chat-notify-row').hidden = true; document.getElementById('chat-notify-value').textContent = '';
    for (const n of [...document.querySelectorAll('[data-mute-peek]')]) { n.hidden = true; delete n.dataset.mutePeek; }
    document.getElementById('group-rules-title').hidden = true; document.activeElement?.blur?.();
    delete window.msgr; delete window.__muteSends; delete window.__muteKeys; delete window.__muteBefore; return true; })()`, 'chat mute probe state removed');
  report.measurements.chatMute = { row: m, menu, keyboard: { afterArrow, afterEscape }, sends };
  check(chatMuteChecks[0], rowVerdict(m).ok === true, { row: m, verdict: rowVerdict(m) });
  check(chatMuteChecks[1], menuVerdict(menu).ok === true && keyboardVerdict({ afterArrow, afterEscape }).ok === true && sends === 0,
    { menu, verdict: menuVerdict(menu), keyboard: keyboardVerdict({ afterArrow, afterEscape }), sends });
}
