// MSGR-13.9-DESKTOP: the keyboard shortcuts and the keyboard focus ring MEASURED in the production-sandboxed layout window (no Electron
// import at module level: the gate, test/shortcuts-layout.test.mjs, re-derives every verdict from the retained measurements).
//  1. A REAL Tab key (webContents.sendInputEvent) puts keyboard focus on a chat row, a folder tab, an incoming bubble's Reply, an own bubble's
//     menu trigger, a member's action button, an attachment's Save button and an image thumbnail, in both themes at 1280 px. The measured
//     computed outline (style, width, offset, colour) is judged, and so are CAPTURED PIXELS: the four bands where the ring is drawn
//     (offset .. offset + width around the box) must differ between the blurred and the focused capture. That is a measured visual change
//     (a ring that is drawn and not clipped), never element presence.
//  2. A REAL Shift+Enter then Enter in the production #composer-field (compose.js run with a controlled layout-only bridge, as app-lock.mjs
//     does for its script): the field gains a newline and messages.send is not called; the Enter then calls it exactly once.
//  3. A REAL Cmd/Ctrl+W with two Multi columns: #columns data-count 2 -> 1, the window is not destroyed, nothing reloads (did-start-loading
//     never fires) and the production bindWorkspaceShortcuts recorded setIgnoreMenuShortcuts(true) for the chord.
//  4. A REAL Cmd/Ctrl+R: the reply chip is shown for the newest quotable row and the page does not reload. MSGR-11.290-DESKTOP nit 1: the
//     production binding is held through steps 3 AND 4 (the window has Electron's default menu, whose Reload would run on R without it) and
//     removed after step 4, so the probe leaves the window's before-input-event listeners as it found them (measured as shortcutBinding).
// Named gaps: what a human's keyboard does through the real application menu on each OS stays attended (docs/manual-tests.md MSGR-13.9,
// PENDING); sendInputEvent is Chromium's input path, not the OS's. Windows and Linux reports are produced only on those hosts.
import { readFile } from 'node:fs/promises';

export const shortcutChecks = Object.freeze([
  'MSGR-13.9: a REAL Tab key puts keyboard focus on a chat row, a folder tab, an incoming bubble\'s Reply, an own bubble\'s menu trigger, a member action, an attachment\'s Save and an image thumbnail in dark and light at 1280 px, each drawing a solid ring of at least --ws-focus-ring in the accent (on-accent inside an own bubble), and the captured pixels change in all four ring bands',
  'MSGR-13.9: a REAL Shift+Enter in the production composer inserts a newline and sends nothing, and the REAL Enter then sends exactly once',
  'MSGR-13.9: a REAL Cmd/Ctrl+W with two Multi columns closes the active column only: the window stays, nothing reloads and the production binding told Electron to ignore its menu shortcut for the chord',
  'MSGR-13.9: a REAL Cmd/Ctrl+R shows the reply chip for the newest quotable message and the page does not reload']);

export const ringTargets = Object.freeze([
  { name: 'chat-row', selector: '#chat-rows .chat-row:nth-child(2)', ink: 'accent' },
  { name: 'folder-tab', selector: '#folder-tabs .chip[aria-selected="true"]', ink: 'accent' },
  { name: 'msg-reply', selector: '[data-sc-fixture="reply"]', ink: 'accent' },
  { name: 'msg-actions', selector: '[data-sc-fixture="actions"]', ink: 'on-accent' },
  { name: 'member-action', selector: '[data-sc-fixture="member"]', ink: 'accent' },
  { name: 'file-save', selector: '[data-sc-fixture="save"]', ink: 'accent' },
  { name: 'msg-thumb', selector: '[data-sc-fixture="thumb"]', ink: 'accent' }]);
export const ringBands = Object.freeze(['top', 'bottom', 'left', 'right']);
export const themes = Object.freeze(['dark', 'light']);
/** The design token --ws-focus-ring (workspace.css): the ring's width and offset, in CSS px. */
export const ringMin = 2;

const px = (v) => parseFloat(String(v));
/** One target in one theme judged from its retained measurement. */
export function ringVerdict(c, want) {
  if (!c || !c.style || !c.bands || !c.rect || !c.after) return { ok: false };
  const style = c.style.outlineStyle === 'solid' && px(c.style.outlineWidth) >= ringMin && px(c.style.outlineOffset) >= 0 && c.style.outlineColor === want;
  const focus = c.focused === true && c.focusVisible === true;
  const stable = JSON.stringify(c.rect) === JSON.stringify(c.after);
  const pixels = ringBands.every((b) => { const band = c.bands.find((x) => x.side === b); return band !== undefined && band.pixels > 0 && band.changed > 0; });
  return { ok: style && focus && stable && pixels, style, focus, stable, pixels };
}
/** The Shift+Enter / Enter measurement judged. */
export function newlineVerdict(m) {
  if (!m) return { ok: false };
  const newline = m.afterShiftEnter === 'a\nb' && m.sendsAfterShiftEnter === 0;
  const sent = m.sendsAfterEnter === 1 && m.afterEnter === '' && m.sentText === 'a\nb';
  return { ok: newline && sent, newline, sent };
}
/** The Cmd/Ctrl+W measurement judged. */
export function closeVerdict(m) {
  if (!m) return { ok: false };
  const closed = m.before === 2 && m.after === 1 && m.windowAlive === true && m.loads === 0;
  const told = m.ignored.includes(true) && m.chordSeen === true;
  return { ok: closed && told, closed, told };
}
/** MSGR-11.290-DESKTOP nit 1: the probe's production binding judged: one listener added, still there at the R stroke, none left after. */
export function bindingVerdict(b) {
  if (!b || ![b.before, b.bound, b.held, b.after].every(Number.isInteger)) return { ok: false };
  const added = b.bound === b.before + 1, held = b.held === b.bound, removed = b.after === b.before;
  return { ok: added && held && removed, added, held, removed };
}
/** The Cmd/Ctrl+R measurement judged. */
export function replyVerdict(m) {
  if (!m) return { ok: false };
  const shown = m.chip.shown === true && m.chip.state === 'quoting' && m.chip.via === 'keyboard' && m.chip.text === m.expected && m.loads === 0;
  return { ok: shown && m.control.shown === false, shown };
}

const frames = '(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))()';
const rows = ['a1b2c3d4', 'b2c3d4e5', 'c3d4e5f6', 'd4e5f6a7', 'e5f6a7b8', 'f6a7b8c9', 'a7b8c9d0'];
// The fixtures the page does not hold in the sample content: an incoming bubble's Reply, an own bubble's menu trigger, a member's action
// button, an attachment's Save and an image thumbnail, in the same containers the shipped scripts build them in (selectors of workspace.css).
const install = `(() => {
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const mark = (n, what) => { n.dataset.scFixture = what; return n; };
  document.querySelectorAll('#chat-rows .chat-row').forEach((r, i) => { if (!r.dataset.ref) { r.dataset.ref = (${JSON.stringify(rows)}[i % 7] + '0'.repeat(24)).slice(0, 32); r.dataset.scRef = '1'; } });
  const log = document.getElementById('transcript');
  const incoming = el('div', 'msg'), bubble = el('div', 'msg-bubble'), text = el('span', '', 'Reply fixture text'), meta = el('span', 'msg-meta', '12:00');
  bubble.append(text, meta); incoming.append(bubble); incoming.dataset.messageRef = 'f'.repeat(32); incoming.dataset.scFixture = 'row';
  const reply = mark(el('button', 'msg-reply', 'R'), 'reply'); reply.type = 'button'; reply.setAttribute('aria-label', 'Reply'); reply.dataset.action = 'reply'; incoming.append(reply);
  const file = el('span', 'msg-file'), save = mark(el('button', 'msg-file-action', 'Save'), 'save'); save.type = 'button'; save.dataset.action = 'save';
  const thumb = mark(document.createElement('canvas'), 'thumb'); thumb.className = 'msg-thumb'; thumb.width = 48; thumb.height = 48; thumb.tabIndex = 0; thumb.setAttribute('role', 'button'); thumb.setAttribute('aria-label', 'Open image');
  file.append(save, thumb); bubble.append(file);
  const own = el('div', 'msg-own'), ownText = el('span', '', 'Own fixture text'), actions = mark(el('button', 'msg-actions', ''), 'actions'); actions.type = 'button'; actions.setAttribute('aria-label', 'Message actions');
  own.append(ownText, el('span', 'msg-meta', '12:01'), actions); own.dataset.scFixture = 'own'; own.dataset.messageRef = 'e'.repeat(32);
  log.append(incoming, own);
  // The roster as groups.css styles it: its row height and radius tokens live on .group-info, so the fixture sits inside one.
  const details = document.getElementById('details'), info = el('div', 'group-info'), roster = el('section', 'group-members'), list = el('ul', 'group-member-list'), li = el('li', 'group-member');
  const member = mark(el('button', 'devices-button group-member-action', 'Make admin'), 'member'); member.type = 'button'; member.setAttribute('aria-label', 'Make admin: Fixture');
  li.append(el('span', 'group-member-name', 'Fixture'), member); list.append(li); roster.append(list); info.append(roster); info.dataset.scFixture = 'roster'; details.append(info);
  return true; })()`;
const remove = `(() => { document.querySelectorAll('[data-sc-fixture]').forEach((n) => n.remove()); document.querySelectorAll('[data-sc-ref]').forEach((r) => { delete r.dataset.ref; delete r.dataset.scRef; }); return true; })()`;
const tokens = `(() => { const s = document.createElement('span'); document.body.append(s); const resolve = (v) => { s.style.color = 'var(' + v + ')'; return getComputedStyle(s).color; };
  const out = { accent: resolve('--color-accent'), onAccent: resolve('--color-on-accent') }; s.remove(); return out; })()`;
// Brings the target into view, then reports its stable rectangle and whether it is tabbable.
const place = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center', inline: 'center' }); document.activeElement?.blur?.();
  const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`;
// The tabbable that precedes the target in document order gets script focus, so ONE real Tab lands on the target.
const beforeTarget = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)});
  const tabbable = [...document.querySelectorAll('a[href], button, input, textarea, select, canvas, [tabindex]')].filter((n) => !n.disabled && n.tabIndex >= 0 && !n.closest('[inert], [hidden]')
    && getComputedStyle(n).visibility !== 'hidden' && n.getClientRects().length > 0);
  const at = tabbable.indexOf(el); if (at < 1) return false; tabbable[at - 1].focus(); return document.activeElement === tabbable[at - 1]; })()`;
const read = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}), cs = getComputedStyle(el), r = el.getBoundingClientRect();
  return { focused: document.activeElement === el, focusVisible: el.matches(':focus-visible'), style: { outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineOffset: cs.outlineOffset, outlineColor: cs.outlineColor },
    after: { x: r.left, y: r.top, w: r.width, h: r.height } }; })()`;

/** The four bands where a ring of `offset` + `width` CSS px is drawn around `rect`, as integer capture rectangles. */
export function bandsOf(rect, offset, width) {
  const o = Math.ceil(offset), t = Math.ceil(width), x = Math.floor(rect.x), y = Math.floor(rect.y), w = Math.ceil(rect.w), h = Math.ceil(rect.h);
  return [{ side: 'top', x: x - o - t, y: y - o - t, width: w + 2 * (o + t), height: t }, { side: 'bottom', x: x - o - t, y: y + h + o, width: w + 2 * (o + t), height: t },
    { side: 'left', x: x - o - t, y, width: t, height: h }, { side: 'right', x: x + w + o, y, width: t, height: h }];
}
/** How many pixels of two equal-length BGRA captures differ in any channel. */
export function changedPixels(a, b) {
  if (a.length !== b.length) return -1;
  let changed = 0;
  for (let i = 0; i + 3 < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) changed++;
  return changed;
}

export async function probeShortcuts({ win, run, until, check, report, resize, widths, reportsDir, bindWorkspaceShortcuts, writeEvidence }) {
  const wc = win.webContents;
  win.show(); win.focus();
  await until('document.hasFocus()', 'shortcut probe window focused');
  await resize(widths[0]);
  // What the probe changes beyond its own fixtures (the selected chat, the composer's controls and signals) is put back at the end: later
  // measurements (the pinned banner follows the selected chat) run on the page this one found.
  const snap = await run(`(() => { const note = document.getElementById('composer-note');
    return { selected: [...document.querySelectorAll('#chat-rows .chat-row')].findIndex((r) => r.getAttribute('aria-selected') === 'true'),
      buttons: [...document.querySelectorAll('#composer button, #composer textarea')].filter((n) => n.id).map((n) => [n.id, n.disabled]), composer: { ...document.getElementById('composer').dataset },
      note: [note.hidden, note.textContent] }; })()`, 'page state before the shortcut probe');
  await run(install, 'shortcut fixtures installed');
  const wanted = {}; // per theme: the resolved --color-accent / --color-on-accent the rings are judged against
  const key = async (type, keyCode, modifiers = []) => { wc.sendInputEvent({ type, keyCode, modifiers }); };
  const stroke = async (keyCode, modifiers = []) => { await key('keyDown', keyCode, modifiers); await key('keyUp', keyCode, modifiers); };
  const mod = process.platform === 'darwin' ? 'meta' : 'control';
  const pixels = async (r) => (await wc.capturePage({ x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.max(1, r.width), height: Math.max(1, r.height) })).toBitmap();
  const before = await run("document.documentElement.getAttribute('data-theme')", 'theme before the shortcut probe');

  // 1. Keyboard focus rings, both themes.
  const rings = { dark: [], light: [] };
  try {
    for (const theme of themes) {
      await run(`document.documentElement.dataset.theme = '${theme}'; ${frames}`, `${theme} theme painted`);
      const tok = await run(tokens, `${theme}: ring colour tokens`);
      wanted[theme] = { accent: tok.accent, 'on-accent': tok.onAccent };
      for (const t of ringTargets) {
        const rect = await run(place(t.selector), `${theme} ${t.name}: placed`);
        await run(frames, `${theme} ${t.name}: painted blurred`);
        const probeBands = bandsOf(rect, ringMin, ringMin);
        const blurred = [];
        for (const b of probeBands) blurred.push(await pixels(b));
        const primed = await run(beforeTarget(t.selector), `${theme} ${t.name}: the tabbable before it focused`);
        let tabs = 0;
        for (; tabs < 12 && primed; tabs++) {
          await stroke('Tab');
          if (await run(`document.activeElement === document.querySelector(${JSON.stringify(t.selector)})`, `${theme} ${t.name}: tab ${tabs + 1}`)) { tabs++; break; }
        }
        await run(frames, `${theme} ${t.name}: painted focused`);
        const m = await run(read(t.selector), `${theme} ${t.name}: ring read`);
        const bands = [];
        for (const [i, b] of probeBands.entries()) { const now = await pixels(b); bands.push({ side: b.side, pixels: now.length / 4, changed: changedPixels(blurred[i], now) }); }
        rings[theme].push({ name: t.name, theme, ink: t.ink, primed, tabs, rect, ...m, bands });
        await run('document.activeElement?.blur?.(); true', `${theme} ${t.name}: blurred`);
      }
    }
  } finally {
    await run(before === null ? "document.documentElement.removeAttribute('data-theme'); true" : `document.documentElement.dataset.theme = ${JSON.stringify(before)}; true`, 'theme restored');
  }
  report.measurements.shortcutRings = rings; report.measurements.shortcutTokens = wanted;
  const ringJudged = themes.every((theme) => ringTargets.every((t) => ringVerdict(rings[theme].find((c) => c.name === t.name), wanted[theme][t.ink]).ok));
  check(shortcutChecks[0], ringJudged, { wanted, rings: Object.fromEntries(themes.map((th) => [th, rings[th].map((c) => ({ name: c.name, tabs: c.tabs, verdict: ringVerdict(c, wanted[th][c.ink]) }))])) });
  const shot = `shortcuts-${report.platform}-${report.arch}-focus-ring.png`;
  await writeEvidence(new URL(shot, reportsDir), (await wc.capturePage()).toPNG());
  report.measurements.shortcutFiles = [shot];

  // 2. The composer: compose.js run once more with a controlled layout-only bridge (the entrypoint's run returned at load: no bridge here).
  await run(`(() => { window.__scCalls = []; window.msgr = Object.freeze({ invoke: async (channel, payload) => { window.__scCalls.push({ channel, text: payload && payload.text });
    if (channel === 'drafts.get') return { found: false }; if (channel === 'messages.send') return { sent: true, state: 'queued', messageRef: '' }; return {}; } }); return true; })()`, 'controlled layout-only composer bridge');
  await run('document.querySelectorAll("#chat-rows .chat-row")[2].click(); true', 'a chat selected');
  const composeSource = await readFile(new URL('../../src/renderer/compose.js', import.meta.url), 'utf8');
  await run(composeSource, 'production compose.js with the bridge');
  await run('document.getElementById("composer-field").focus(); true', 'composer focused');
  const typed = async (ch) => { wc.sendInputEvent({ type: 'keyDown', keyCode: ch }); wc.sendInputEvent({ type: 'char', keyCode: ch }); wc.sendInputEvent({ type: 'keyUp', keyCode: ch }); };
  const enter = async (modifiers = []) => { wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers }); wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter', modifiers }); };
  const field = () => run('document.getElementById("composer-field").value', 'composer value');
  const sendsNow = () => run('window.__scCalls.filter((c) => c.channel === "messages.send").length', 'messages.send count');
  await typed('a'); await until('document.getElementById("composer-field").value === "a"', 'the real a typed');
  await enter(['shift']); await until('document.getElementById("composer-field").value === "a\\n"', 'the real Shift+Enter inserted a newline');
  await typed('b'); await until('document.getElementById("composer-field").value === "a\\nb"', 'the real b typed');
  const afterShiftEnter = await field(), sendsAfterShiftEnter = await sendsNow();
  await enter();
  await until('window.__scCalls.filter((c) => c.channel === "messages.send").length >= 1', 'the real Enter sent');
  await run(frames, 'sent');
  const afterEnter = await field(), sendsAfterEnter = await sendsNow();
  const sentText = await run('window.__scCalls.find((c) => c.channel === "messages.send").text', 'the sent text');
  report.measurements.shortcutNewline = { afterShiftEnter, sendsAfterShiftEnter, afterEnter, sendsAfterEnter, sentText };
  check(shortcutChecks[1], newlineVerdict(report.measurements.shortcutNewline).ok === true, report.measurements.shortcutNewline);

  // 3. Cmd/Ctrl+W with two Multi columns, through the production binding over the real webContents.
  // MSGR-11.290-DESKTOP nit 1: what bindWorkspaceShortcuts registers is captured here and removed after step 4's stroke (the outer finally), so
  // the production binding is not left on the window the later probes measure. It is held THROUGH step 4: this window has Electron's default
  // menu, whose Reload would run on Cmd/Ctrl+R if the binding were released at the end of step 3.
  const ignored = [], chords = { seen: false }, bound = [];
  const binding = { before: wc.listenerCount('before-input-event'), bound: 0, held: 0, after: 0 };
  const record = { webContents: { on: (event, fn) => { bound.push([event, fn]); return wc.on(event, fn); }, setIgnoreMenuShortcuts: (v) => { ignored.push(v); wc.setIgnoreMenuShortcuts(v); } } };
  try {
    bindWorkspaceShortcuts(record, process.platform);
    binding.bound = wc.listenerCount('before-input-event');
    let loads = 0; const loading = () => { loads++; }; wc.on('did-start-loading', loading);
    const sawChord = (_e, input) => { if (input.type === 'keyDown' && (input.key === 'w' || input.key === 'W') && (input.meta || input.control)) chords.seen = true; };
    wc.on('before-input-event', sawChord);
    try {
      // Multi starts from whatever the earlier probes left: off first (a click only when it is on), then on.
      await run('(() => { const t = document.getElementById("multi-toggle"); if (t.getAttribute("aria-pressed") === "true") t.click(); return true; })()', 'Multi off first');
      await run('document.getElementById("multi-toggle").click(); true', 'Multi on');
      await until('document.getElementById("multi-hint") && !document.getElementById("multi-hint").hidden', 'Multi on, hint shown');
      await run('(() => { const add = [...document.querySelectorAll("#chat-row-adds .chat-row-add")].find((b) => !b.hidden); add.click(); return true; })()', 'a +N column opened');
      await until('document.getElementById("columns").dataset.count === "2"', 'two columns');
      await run('document.getElementById("composer-field").blur(); true', 'focus off the composer');
      const beforeCount = Number(await run('document.getElementById("columns").dataset.count', 'count before'));
      await stroke('W', [mod]);
      await until('document.getElementById("columns").dataset.count === "1"', 'the real Cmd/Ctrl+W closed the active column');
      const afterCount = Number(await run('document.getElementById("columns").dataset.count', 'count after'));
      await run(frames, 'closed painted');
      report.measurements.shortcutClose = { before: beforeCount, after: afterCount, windowAlive: !win.isDestroyed(), loads, ignored: [...ignored], chordSeen: chords.seen };
      await run('document.getElementById("multi-toggle").click(); true', 'Multi off');
    } finally { wc.removeListener('did-start-loading', loading); wc.removeListener('before-input-event', sawChord); }
    check(shortcutChecks[2], closeVerdict(report.measurements.shortcutClose).ok === true, report.measurements.shortcutClose);

    // 4. Cmd/Ctrl+R: the newest quotable row's chip, and no reload.
    let reloads = 0; const reloading = () => { reloads++; }; wc.on('did-start-loading', reloading);
    try {
      const control = await run('(() => { const c = document.getElementById("composer-quote"); return { shown: !c.hidden }; })()', 'the chip before');
      await run('document.getElementById("composer-field").focus(); true', 'composer focused for R');
      binding.held = wc.listenerCount('before-input-event'); // step 3's own sawChord is gone; what is left is the production binding
      await stroke('R', [mod]);
      await until('document.getElementById("composer-quote").dataset.state === "quoting"', 'the real Cmd/Ctrl+R quoted a message');
      await run(frames, 'chip painted');
      const chip = await run(`(() => { const c = document.getElementById("composer-quote"), b = window.__layout.box(c);
        return { shown: b.shown, state: c.dataset.state, via: c.dataset.via, text: document.getElementById("composer-quote-text").textContent }; })()`, 'the chip after');
      report.measurements.shortcutReply = { control, chip, expected: 'Own fixture text', loads: reloads }; // the NEWEST quotable row: the own fixture bubble
      await run('document.getElementById("composer-quote-cancel").click(); true', 'quote cancelled');
    } finally { wc.removeListener('did-start-loading', reloading); }
    check(shortcutChecks[3], replyVerdict(report.measurements.shortcutReply).ok === true, report.measurements.shortcutReply);
  } finally {
    for (const [event, fn] of bound) wc.removeListener(event, fn);
    binding.after = wc.listenerCount('before-input-event');
    report.measurements.shortcutBinding = binding;
  }

  await run(`(() => { delete window.msgr; delete window.__scCalls; return true; })()`, 'shortcut probe bridge removed');
  await run(remove, 'shortcut fixtures removed');
  await run(`(() => { const s = ${JSON.stringify(snap)}, c = document.getElementById('composer'), note = document.getElementById('composer-note'), field = document.getElementById('composer-field');
    for (const [id, disabled] of s.buttons) { const n = document.getElementById(id); if (n) n.disabled = disabled; }
    for (const k of Object.keys(c.dataset)) if (!(k in s.composer)) delete c.dataset[k];
    Object.assign(c.dataset, s.composer); note.hidden = s.note[0]; note.textContent = s.note[1]; field.value = ''; field.style.height = '';
    const rows = [...document.querySelectorAll('#chat-rows .chat-row')];
    if (s.selected >= 0 && rows[s.selected] && rows[s.selected].getAttribute('aria-selected') !== 'true') rows[s.selected].click();
    document.activeElement?.blur?.(); return true; })()`, 'page state restored after the shortcut probe');
  await run(frames, 'restored page painted');
}
