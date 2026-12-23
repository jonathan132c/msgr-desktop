// MSGR-14.14-DESKTOP: the view-once viewer MEASURED in the production-sandboxed layout window at 1280 px (no Electron import at module
// level: the gate, test/view-once-layout.test.mjs, reads the same verdict from the retained measurements). No reference artboard exists
// (named gap: Desktop.dc.html has no view-once screen), so what is checked is that the shipped markup, workspace tokens and
// view-once.css lay the dialog out as the image viewer's own vocabulary: geometry, focus and the Open / Escape flow only. The probe window
// has no preload bridge, so the entrypoint's view-once.js returned at load; the probe runs the SAME shipped source once more with a controlled
// layout-only bridge (an 8 x 4 picture, or a refusal) over a tile built in #transcript the way search.js builds it, and drives it by REAL
// input (sendInputEvent: a left click on the tile's Open button, a real Escape). The bridge, dispatcher, consume and protection behaviour
// are proven by test/view-once*.test.mjs, not here. The transcript the probe left is restored afterwards.
import { readFile } from 'node:fs/promises';

export const viewOnceChecks = Object.freeze([
  'MSGR-14.14: a real click on a tile\'s Open button opens the view-once dialog over the whole window (fixed, z-index 3, the page background): a head row with the uppercase 600 title in the meta size and the 44 px Close button 24 px from the right edge, the stage under it filling the rest, the 8 x 4 picture at its own size centred in the stage, and focus on Close; a real Escape closes it and the tile reads Opened',
  'MSGR-14.14: a refused answer shows the main-process sentence centred in the muted meta-size line under the empty stage, with no picture and no Try again, and the tile still reads View once']);
export const viewOnceShape = Object.freeze({ width: 8, height: 4 });

const near = (a, b, tol) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const centre = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
/** The shown measurement judged, clause by clause (all must hold). */
export function viewOnceShownVerdict(m) {
  if (!m || !m.dialog || !m.win) return { ok: false };
  const d = m.dialog, w = m.win, c = m.canvas.box, s = m.stage, cl = m.close.box;
  const surface = d.state === 'shown' && d.position === 'fixed' && d.z === '3' && d.role === 'dialog' && d.modal === 'true' && d.box.x === 0 && d.box.y === 0 && near(d.box.w, w.w, 1)
    && near(d.box.h, w.h, 1) && d.bg === m.pageBg;
  const head = m.head.y === 0 && m.head.h >= 44 && near(m.head.w, w.w, 1) && m.title.text === 'View once' && m.title.size === m.meta && m.title.weight === '600'
    && m.title.transform === 'uppercase' && m.title.color === m.muted;
  const close = cl.w >= 44 && cl.h >= 44 && near(w.w - cl.right, 24, 1) && m.close.name === 'Close view once' && m.focus === 'view-once-close';
  const stage = near(s.y, m.head.bottom, 1) && near(s.bottom, w.h, 1) && s.h > 0 && near(s.w, w.w, 1);
  const picture = !m.canvas.hidden && m.canvas.width === viewOnceShape.width && m.canvas.height === viewOnceShape.height && c.w === viewOnceShape.width && c.h === viewOnceShape.height
    && near(centre(c).x, centre(s).x, 1) && near(centre(c).y, centre(s).y, 1) && m.note.hidden === true;
  return { ok: surface && head && close && stage && picture, surface, head, close, stage, picture };
}
/** The closed measurement: the dialog gone, the bitmap zeroed, the tile spent. */
export function viewOnceClosedVerdict(m) {
  return !!m && m.dialog.state === 'closed' && m.dialog.box.shown === false && m.canvas.width === 0 && m.canvas.height === 0 && m.canvas.hidden === true
    && m.tile.said === 'Opened' && m.tile.openHidden === true && m.tile.boxState === 'opened';
}
/** The refused measurement. */
export function viewOnceRefusedVerdict(m) {
  if (!m || !m.dialog) return false;
  const n = m.note, w = m.win;
  return m.dialog.state === 'refused' && m.canvas.hidden === true && m.canvas.box.shown === false && m.retryHidden === true && n.hidden === false && n.text === m.sentence
    && n.size === m.meta && n.align === 'center' && n.color === m.muted && near(centre(n.box).x, w.w / 2, 1) && n.box.y >= m.stage.bottom - 1 && m.tile.said === 'View once' && m.tile.openHidden === false;
}

const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
const sentence = 'This computer cannot confirm that view-once media is protected from screen capture, so it is not shown.';
// The bridge is installed ONCE (the script holds it from load); `window.__viewOnceRefuse` flips what viewOnce.open answers.
const bridge = `(() => {
  const rgba = btoa(String.fromCharCode(...Array.from({ length: ${viewOnceShape.width * viewOnceShape.height * 4} }, (_, i) => (i % 4 === 3 ? 255 : 90 + (i % 7) * 20))));
  window.__viewOnceAsks = []; window.__viewOnceRefuse = false;
  window.msgr = Object.freeze({ invoke: async (channel, payload) => { window.__viewOnceAsks.push(channel);
    if (channel === 'viewOnce.status') return { schemaVersion: 1, state: 'none', note: '' };
    if (window.__viewOnceRefuse) return { schemaVersion: 1, state: 'refused', note: ${JSON.stringify(sentence)}, width: 0, height: 0, rgba: '' };
    return { schemaVersion: 1, state: 'ready', note: '', width: ${viewOnceShape.width}, height: ${viewOnceShape.height}, rgba }; } });
  return true; })()`;
/** One tile in #transcript, as search.js fileBlock() builds it for a view-once row (the Open button last); the transcript is saved first. */
const tile = (id) => `(() => { const t = document.getElementById('transcript');
  window.__viewOnceSaved ??= [...t.childNodes];
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const button = (action, label) => { const b = el('button', 'msg-file-action', label); b.type = 'button'; b.dataset.action = action; return b; };
  const box = el('span', 'msg-file'); box.append(el('span', 'msg-file-name', 'Photo'), el('span', 'msg-file-size', '1 KB'), el('span', 'msg-file-state', 'View once'), button('save', 'Save'), button('retry', 'Try again'), button('open', 'Open'));
  box.children[3].hidden = true; box.children[4].hidden = true; box.dataset.state = 'unopened';
  const bubble = el('div', 'msg-bubble'); bubble.append(el('span', '', ''), el('span', 'msg-meta', '13:44'), box);
  const m = el('div', 'msg'); m.append(bubble); m.dataset.kind = 'viewOnce'; m.dataset.messageRef = ${JSON.stringify(id.repeat(32))};
  t.replaceChildren(m); return true; })()`;
const measure = `(() => {
  const L = window.__layout, by = (id) => document.getElementById(id), cs = (n) => getComputedStyle(n);
  const d = by('view-once'), head = d.firstElementChild, canvas = by('view-once-canvas'), note = by('view-once-note'), title = by('view-once-title');
  const token = (property, value) => { const s = document.createElement('span'); s.style.setProperty(property, value); document.body.append(s); const out = cs(s)[property === 'color' ? 'color' : 'fontSize']; s.remove(); return out; };
  const box = by('transcript').querySelector('.msg-file'), open = box?.querySelector('[data-action="open"]'), retry = by('view-once-retry');
  return { win: { w: innerWidth, h: innerHeight }, pageBg: cs(document.documentElement).backgroundColor, meta: token('font-size', 'var(--ws-meta-size)'), muted: token('color', 'var(--color-muted)'),
    dialog: { box: L.box(d), position: cs(d).position, z: cs(d).zIndex, bg: cs(d).backgroundColor, state: d.dataset.state, role: d.getAttribute('role'), modal: d.getAttribute('aria-modal') },
    head: L.box(head), title: { text: title.textContent, size: cs(title).fontSize, weight: cs(title).fontWeight, transform: cs(title).textTransform, color: cs(title).color },
    stage: L.box(by('view-once-stage')), canvas: { box: L.box(canvas), width: canvas.width, height: canvas.height, hidden: canvas.hidden },
    close: { box: L.box(by('view-once-close')), name: L.name(by('view-once-close')) }, focus: document.activeElement?.id ?? '', retryHidden: retry.hidden,
    note: { box: L.box(note), hidden: note.hidden, text: note.textContent, size: cs(note).fontSize, align: cs(note).textAlign, color: cs(note).color },
    tile: { said: box?.children[2]?.textContent ?? null, openHidden: open ? open.hidden : null, boxState: box?.dataset.state ?? null }, sentence: ${JSON.stringify(sentence)},
    asks: window.__viewOnceAsks }; })()`;

export async function probeViewOnce({ win, run, until, check, report }) {
  const wc = win.webContents;
  win.show(); win.focus();
  const source = await readFile(new URL('../../src/renderer/view-once.js', import.meta.url), 'utf8');
  const click = async (selector, name) => {
    const p = await run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`, `${name}: where`);
    wc.sendInputEvent({ type: 'mouseMove', ...p }); wc.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
  };
  await run(bridge, 'controlled layout-only view-once bridge');
  await run(source, 'production view-once script for measurements');
  await run(tile('a'), 'a view-once tile in the transcript'); await run(frames, 'tile painted');
  await click('#transcript .msg-file [data-action="open"]', 'Open');
  await until("document.getElementById('view-once').dataset.state === 'shown'", 'view-once dialog shown by a real click');
  await run(frames, 'view-once dialog painted');
  const shown = await run(measure, 'view-once dialog geometry');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("document.getElementById('view-once').dataset.state === 'closed'", 'view-once dialog closed by a real Escape');
  await run(frames, 'view-once dialog closed');
  const closed = await run(measure, 'view-once dialog closed geometry');
  await run('(() => { window.__viewOnceRefuse = true; return true; })()', 'controlled bridge: a refusal');
  await run(tile('b'), 'a second view-once tile'); await run(frames, 'second tile painted');
  await click('#transcript .msg-file [data-action="open"]', 'Open (refused)');
  await until("document.getElementById('view-once').dataset.state === 'refused'", 'view-once dialog refused');
  await run(frames, 'refusal painted');
  const refused = await run(measure, 'view-once refusal geometry');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("document.getElementById('view-once').hidden === true", 'refusal closed');
  await run(`(() => { const t = document.getElementById('transcript'); t.replaceChildren(...(window.__viewOnceSaved ?? [])); delete window.__viewOnceSaved; delete window.__viewOnceAsks; delete window.__viewOnceRefuse; delete window.msgr; return ${frames}; })()`, 'transcript and bridge restored after the view-once probe');
  report.measurements.viewOnce = { shown, closed, refused };
  const verdicts = { shown: viewOnceShownVerdict(shown), closed: viewOnceClosedVerdict(closed), refused: viewOnceRefusedVerdict(refused) };
  check(viewOnceChecks[0], verdicts.shown.ok === true && verdicts.closed === true && shown.asks.length === 1 && shown.asks[0] === 'viewOnce.open', { verdicts, asks: shown.asks });
  check(viewOnceChecks[1], verdicts.refused === true, { verdicts: verdicts.refused });
}
