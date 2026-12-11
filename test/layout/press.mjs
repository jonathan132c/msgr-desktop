// MSGR-27.3-DESKTOP: the shared press style (src/renderer/press.css + press.js) MEASURED in the production window at 1280 px,
// in both themes. Six controls (a no-fill rail icon, a ghost button, the accent New message button, an unselected chip, the
// selected folder tab and an icon button) are each held down three ways by REAL input (webContents.sendInputEvent): the mouse
// (:active), a held Space and a held Enter (press.js's data-pressed). Before, during (once the spring settled: no running
// transition) and after the release the control's rect, padding, outline and fill, its neighbours' rects and the press
// layer's computed geometry and fill are read (a chip's own clip keeps its layer inside the border, so its growth is the 1px
// ring in its border colour, read as its box-shadow); for every mouse press the window is also captured and the pixels just outside
// each edge are compared (the 1px band paints, the next pixels do not), so the growth is a measured paint, not an attribute.
// One retained screenshot per theme of the held accent button (AC5). Then prefers-reduced-motion: reduce is emulated
// (Emulation.setEmulatedMedia over the webContents debugger) and a held rail icon must show the same state with no transition.
// Clicks are swallowed at the window while it runs, so no press opens, toggles or navigates anything. No Electron import
// here: the gate (test/workspace-layout.test.mjs) reads the verdicts too.
import { writeFile } from 'node:fs/promises';
import { accentFadeExpected } from './accent-fade.mjs';

export const pressCheck = 'MSGR-27.3: in both themes a held mouse button, Space or Enter grows a rail icon, ghost button, accent button, chip, tab and icon button\'s filled shape exactly 1px on every side (1px band painted, radius +1px) with the neighbours\' boxes and the control\'s own size, padding, outline and fill unchanged; no-fill controls show --raised, the accent button keeps the accent fade with on-accent text; release restores; the spring is 200 ms on the overshooting curve';
export const pressMotionCheck = 'MSGR-27.3: with prefers-reduced-motion: reduce emulated a held rail icon shows the --raised fill and the 1px growth at once, with no transition';
export const pressShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-press-${theme}.png`);
export const pressCases = Object.freeze([
  // MSGR-27.6-DESKTOP: Multi and the unselected chip rest on --color-neutral-fade, so their held layer inherits it ('own').
  { name: 'rail', selector: '#rail-settings', fill: 'raised' }, { name: 'ghost', selector: '#multi-toggle', fill: 'own' },
  { name: 'accent', selector: '#new-message', fill: 'own' }, { name: 'chip', selector: '#folder-tabs .chip[data-ref="unread"]', fill: 'own' },
  { name: 'tab', selector: '#folder-tabs .chip[data-ref="all"]', fill: 'own' }, { name: 'icon', selector: '#details-toggle', fill: 'own' }]);
export const pressInputs = Object.freeze(['mouse', 'space', 'enter']);
const chipCases = ['chip', 'tab'];
/** --color-raised as Chromium computes it (tokens.css: dark #1F262A, light #E9ECE6); the fade and on-accent are MSGR-27.16's. */
export const pressExpected = Object.freeze({ dark: { raised: 'rgb(31, 38, 42)', ...accentFadeExpected.dark }, light: { raised: 'rgb(233, 236, 230)', ...accentFadeExpected.light } });
const spring = { duration: '0.2s', curve: 'cubic-bezier(0.2, 0.9, 0.3, 1.25)' };

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const nearly = (a, b) => typeof a === 'number' && Math.abs(a - b) <= 0.01;
/** The held layer is the control's border box grown 1px per side, its corners 1px rounder, painted with the control's own fill
 * (or --raised for a no-fill control). */
export function layerGrown(before, during, fill, want) {
  const l = during.layer;
  return l.opacity === '1' && l.content === '""' && l.inset.every((v, i) => nearly(v, -(before.border[i] + 1)))
    && l.radii.every((v, i) => nearly(v, before.radii[i] + 1))
    && (fill === 'raised' ? l.color === want.raised && l.image === 'none' : l.image === before.image && l.color === before.color);
}
/** One press judged: settled held state, nothing else moved or changed, and the release restored the rest state. */
export function pressCaseVerdict(theme, c) {
  const want = pressExpected[theme], { before, during, after } = c;
  if (!want || !before || !during || !after) return false;
  const held = c.input === 'mouse' ? during.active : during.dataPressed === 'true';
  const host = (m) => [m.rect, m.padding, m.outline, m.border, m.radii, m.image, m.color, m.ink];
  // A chip's own clip keeps the layer inside its border (press.css), so its growth is a 1px ring in its border colour.
  const ring = chipCases.includes(c.name) ? during.shadow === `${before.borderColor} 0px 0px 0px 1px` : during.shadow === before.shadow;
  return held && during.running === 0 && layerGrown(before, during, c.fill, want) && ring && before.shadow === 'none' && after.shadow === 'none'
    && same(host(during), host(before)) && same(during.siblings, before.siblings) && same(during.parent, before.parent)
    && before.layer.opacity === '0' && after.layer.opacity === '0' && !after.active && after.dataPressed === null && after.running === 0
    // After the release the shape is back; the focus ring is compared while held only (a key's activation may move focus).
    && same(host(after).filter((_, i) => i !== 2), host(before).filter((_, i) => i !== 2)) && same(after.siblings, before.siblings)
    && during.layer.duration.split(', ').slice(0, 2).every((d) => d === spring.duration)
    && (during.layer.timing.match(/cubic-bezier\([^)]*\)|[a-z-]+/g) ?? []).slice(0, 2).every((t) => t === spring.curve)
    && (c.name !== 'accent' || (before.image === want.image && before.ink === want.ink))
    && (c.input !== 'mouse' || (c.pixels?.length === 4 && c.pixels.every((p) => edgeBand(p) && p.at === readAt(c.before, p.side))));
}
/** --neutral-fade as Chromium computes it (tokens.css: dark #283036 / #191F22, light #FBFCF9 / #E3E7DF; 135deg, 0% / 100%). */
export const neutralFadeImages = Object.freeze({
  dark: 'linear-gradient(135deg, rgb(40, 48, 54) 0%, rgb(25, 31, 34) 100%)',
  light: 'linear-gradient(135deg, rgb(251, 252, 249) 0%, rgb(227, 231, 223) 100%)' });
/** The 4-edge pixel test of one edge, the same for every case, edge and theme: the 1px band paints (>= 12 apart from before) and
 * the next pixels do not. */
export const edgeBand = (p) => p.beyond <= 3 && p.band >= 12;
/** Where an edge is read (MSGR-27.6-DESKTOP). A BORDERLESS control resting on the 135deg neutral fade (the MSGR-27.3 `icon` case,
 * #details-toggle) is lightest along its top and left edges: in the light theme the fade's light stop (neutral-1 #FBFCF9) sits a
 * few levels from the page (#F7F8F4), so their midpoints cannot show a painted band as 12 levels. Those two edges are read where
 * the fade is half way instead, on the 45deg normal of the corner each edge runs into (top: top-right, left: bottom-left), at the
 * same 0.5 px / 2.5 px outside: the grown layer's arc there is the rest arc's centre with radius + 1, so the 1px band is exactly
 * as wide as on a straight edge. The threshold is NOT lowered: every edge of every case keeps band >= 12. */
export const cornerRead = (before) => Boolean(before && Object.values(neutralFadeImages).includes(before.image)
  && before.border?.every((b) => b === 0) && before.radii?.[1] >= 4 && before.radii?.[3] >= 4);
/** The read point the verdict requires of one edge, so a probe that fell back to the midpoint is refused, not judged. */
export const readAt = (before, side) => (cornerRead(before) && (side === 'top' || side === 'left') ? 'corner' : 'mid');
export function pressVerdict(theme, m) {
  return Boolean(m && m.theme === theme && m.cases?.length === pressCases.length * pressInputs.length
    && pressCases.every((k) => pressInputs.every((input) => m.cases.some((c) => c.name === k.name && c.input === input && c.fill === k.fill)))
    && m.cases.every((c) => pressCaseVerdict(theme, c)));
}
export function pressMotionVerdict(m) {
  const want = m && pressExpected[m.theme];
  return Boolean(want && m.reduced === true && m.during.active && m.during.running === 0 && m.during.layer.duration === '0s'
    && layerGrown(m.before, m.during, 'raised', want) && m.after.layer.opacity === '0' && m.restored === false);
}

// `up` (MSGR-27.6-DESKTOP): the neighbours are those of the control's `up`-th ancestor (the pinned bar's button sits alone inside
// its .pinned card, so the boxes that must not move are the card's siblings); 0 = the control's own siblings.
const measure = (selector, up = 0) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}), cs = getComputedStyle(el), after = getComputedStyle(el, '::after');
  const rect = (n) => { const b = n.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; }, px = (list) => list.map((v) => parseFloat(v));
  let sib = el; for (let i = 0; i < ${up}; i++) sib = sib.parentElement;
  return { rect: rect(el), parent: rect(sib.parentElement), siblings: [...sib.parentElement.children].filter((n) => n !== sib).map(rect),
    padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' '), outline: [cs.outlineStyle, cs.outlineWidth, cs.outlineOffset, cs.outlineColor].join(' '),
    border: px([cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth]),
    radii: px([cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius]),
    image: cs.backgroundImage, color: cs.backgroundColor, ink: cs.color, borderColor: cs.borderTopColor, shadow: cs.boxShadow, active: el.matches(':active'), dataPressed: el.getAttribute('data-pressed'),
    running: el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length,
    layer: { content: after.content, opacity: after.opacity, inset: px([after.top, after.right, after.bottom, after.left]),
      radii: px([after.borderTopLeftRadius, after.borderTopRightRadius, after.borderBottomRightRadius, after.borderBottomLeftRadius]),
      image: after.backgroundImage, color: after.backgroundColor, duration: after.transitionDuration, timing: after.transitionTimingFunction } }; })()`;
const settled = (selector, opacity) => `(() => { const el = document.querySelector(${JSON.stringify(selector)});
  return getComputedStyle(el, '::after').opacity === '${opacity}' && el.getAnimations({ subtree: true }).every((a) => a.playState !== 'running'); })()`;

/** The real-input press machinery (MSGR-27.3), shared with test/layout/neutral-fade.mjs (MSGR-27.6): pressCase(k, input, name, shot,
 * firstFrame) holds the control k.selector by the mouse, Space or Enter and returns before / during / after measurements. */
export function makePresser({ win, run, until, reportsDir }) {
  const wc = win.webContents;
  const box = (selector) => run(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; })()`, `${selector} box`);
  const capture = async (r) => { const x = Math.floor(r[0]) - 4, y = Math.floor(r[1]) - 4, rect = { x, y, width: Math.ceil(r[0] + r[2]) + 4 - x, height: Math.ceil(r[1] + r[3]) + 4 - y };
    const bitmap = (await wc.capturePage(rect)).toBitmap(), scale = Math.sqrt(bitmap.length / 4 / (rect.width * rect.height)), w = Math.round(rect.width * scale);
    return { at: (cx, cy) => { const o = (Math.floor((cy - y) * scale) * w + Math.floor((cx - x) * scale)) * 4; return [bitmap[o], bitmap[o + 1], bitmap[o + 2]]; } }; };
  // The pointer move is re-sent each check (two frames apart, at most 60 times) until the control reports :hover: a move
  // delivered while the window was still settling from the previous section is otherwise lost and nothing re-sends it.
  const hover = async (selector, point, name) => {
    for (let i = 0; i < 60; i++) {
      wc.sendInputEvent({ type: 'mouseMove', ...point });
      if (await run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(document.querySelector(${JSON.stringify(selector)}).matches(':hover')))))`, name)) return;
    }
    throw new Error(`timed out waiting for: ${name}`);
  };
  const diff = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  // Each edge's midpoint: the pixel 0.5 px outside (inside the 1px band) and 2.5 px outside (beyond it), before vs held. With
  // `before` a cornerRead control, its top / left edges are read on their corner's 45deg normal instead (readAt, MSGR-27.6).
  const s = Math.SQRT1_2;
  const edges = (r, before) => {
    const mid = [['top', r[0] + r[2] / 2, r[1], 0, -1], ['right', r[0] + r[2], r[1] + r[3] / 2, 1, 0], ['bottom', r[0] + r[2] / 2, r[1] + r[3], 0, 1], ['left', r[0], r[1] + r[3] / 2, -1, 0]];
    if (!cornerRead(before)) return mid.map((e) => [...e, 'mid']);
    const tr = before.radii[1], bl = before.radii[3];
    return [['top', r[0] + r[2] - tr + tr * s, r[1] + tr - tr * s, s, -s, 'corner'], [...mid[1], 'mid'], [...mid[2], 'mid'],
      ['left', r[0] + bl - bl * s, r[1] + r[3] - bl + bl * s, -s, s, 'corner']];
  };
  const pixels = (r, a, b, before = null) => edges(r, before).map(([side, ex, ey, dx, dy, at]) => {
    const [bx, by] = [ex + dx * 0.5, ey + dy * 0.5], [fx, fy] = [ex + dx * 2.5, ey + dy * 2.5];
    return { side, at, band: diff(a.at(bx, by), b.at(bx, by)), beyond: diff(a.at(fx, fy), b.at(fx, fy)) }; });
  const held = (selector, input) => `(() => { const el = document.querySelector(${JSON.stringify(selector)});
    return ${input === 'mouse' ? "el.matches(':active')" : "el.getAttribute('data-pressed') === 'true'"}; })()`;
  // A bounded wait on the effect's own signal, answered in the renderer: true once `done` holds, false after 3 s.
  const waitFor = (done, name) => run(`new Promise((r) => { const t0 = performance.now();
    const tick = () => { if (${done}) r(true); else if (performance.now() - t0 > 3000) r(false); else requestAnimationFrame(tick); }; tick(); })`, name);
  // One press measured. The probe window is the key window, so a person moving the real mouse meanwhile delivers real
  // button-up moves that end a synthetic hold: an attempt whose hold did not last from the press through the last reading is
  // released and repeated (at most 6 attempts, the count recorded), never measured half-held.
  const pressCase = async (k, input, name, shotFile = null, firstFrame = false) => {
    const key = input === 'space' ? 'Space' : 'Enter';
    for (let attempt = 1; attempt <= 6; attempt++) {
      const r = await box(k.selector), point = { x: Math.round(r[0] + r[2] / 2), y: Math.round(r[1] + r[3] / 2) };
      await hover(k.selector, point, `${name}: pointer over the control`);
      if (input === 'mouse') await run('(() => { document.activeElement?.blur?.(); return true; })()', `${name}: no keyboard focus ring nearby`);
      else {
        // Focused, then one key no control or press.js acts on (F13), so the keyboard focus ring is already drawn BEFORE
        // the measured press and a ring change can only come from the press itself.
        await until(`(() => { const el = document.querySelector(${JSON.stringify(k.selector)}); el.focus(); return document.activeElement === el; })()`, `${name}: focused`);
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'F13' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'F13' });
        await run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))', `${name}: keyboard focus painted`);
      }
      await until(settled(k.selector, '0'), `${name}: at rest`);
      const c = { name: k.name, fill: k.fill, input, attempt, before: await run(measure(k.selector, k.up ?? 0),`${name}: before`) };
      const shotBefore = input === 'mouse' && !firstFrame ? await capture(r) : null;
      if (input === 'mouse') wc.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
      else wc.sendInputEvent({ type: 'keyDown', keyCode: key });
      // Reduced motion reads the first held frame (no transition to wait for); otherwise the spring must have settled.
      let ok = await waitFor(firstFrame ? held(k.selector, input) : `${held(k.selector, input)} && ${settled(k.selector, '1')}`, `${name}: held${firstFrame ? '' : ' and settled'}`);
      if (ok) c.during = await run(measure(k.selector, k.up ?? 0),`${name}: during`);
      if (ok && shotBefore) c.pixels = pixels(r, shotBefore, await capture(r), c.before);
      if (ok && shotFile) await writeFile(new URL(shotFile, reportsDir), (await wc.capturePage()).toPNG());
      ok = ok && await run(held(k.selector, input), `${name}: still held after the readings`);
      if (input === 'mouse') wc.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
      else wc.sendInputEvent({ type: 'keyUp', keyCode: key });
      await until(settled(k.selector, '0'), `${name}: released`);
      if (!ok) continue;
      c.after = await run(measure(k.selector, k.up ?? 0),`${name}: after`);
      return c;
    }
    throw new Error(`${name}: the hold was interrupted on every attempt`);
  };
  return { wc, box, hover, capture, pixels, waitFor, pressCase };
}

export async function probePress({ win, run, until, check, report, reportsDir }) {
  const wc = win.webContents, files = pressShots(report.platform, report.arch), measured = {};
  const { pressCase } = makePresser({ win, run, until, reportsDir });
  const before = await run("document.documentElement.getAttribute('data-theme')", 'theme before the press probe');
  const disabled = await run("(() => { const b = document.getElementById('new-message'), was = b.disabled; b.disabled = false; return was; })()", 'New message enabled (the linked state chats.js writes)');
  await run(`(() => { window.__pressBlock = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    for (const t of ['click', 'contextmenu']) window.addEventListener(t, window.__pressBlock, true); return true; })()`, 'swallow clicks while pressing');
  const dbg = wc.debugger;
  try {
    await until('document.hasFocus()', 'press probe window focused');
    for (const [i, theme] of ['dark', 'light'].entries()) {
      await run(`(() => { document.documentElement.dataset.theme = '${theme}';
        return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))); })()`, `press ${theme} theme painted`);
      const cases = [];
      for (const k of pressCases) for (const input of pressInputs) cases.push(await pressCase(k, input, `press ${theme} ${k.name} ${input}`, k.name === 'accent' && input === 'mouse' ? files[i] : null));
      measured[theme] = { theme, cases };
    }
    // Reduced motion: emulated for this window only, then cleared; the held state must apply at once with no transition.
    dbg.attach('1.3');
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const reduced = await run("matchMedia('(prefers-reduced-motion: reduce)').matches", 'reduced motion emulated');
    const motion = { theme: 'light', reduced, ...await pressCase(pressCases[0], 'mouse', 'reduced motion rail mouse', null, true) };
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    motion.restored = await run("matchMedia('(prefers-reduced-motion: reduce)').matches", 'reduced motion emulation cleared');
    measured.reducedMotion = motion;
  } finally {
    if (dbg.isAttached()) dbg.detach();
    await run(`(() => { for (const t of ['click', 'contextmenu']) window.removeEventListener(t, window.__pressBlock, true); delete window.__pressBlock;
      const html = document.documentElement; document.getElementById('new-message').disabled = ${disabled === true}; document.activeElement?.blur?.();
      ${before === null ? "html.removeAttribute('data-theme');" : `html.dataset.theme = ${JSON.stringify(before)};`}
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))); })()`, 'state restored after the press probe');
  }
  report.measurements.press = measured; report.pressScreenshots = files;
  check(pressCheck, ['dark', 'light'].every((theme) => pressVerdict(theme, measured[theme])), measured);
  check(pressMotionCheck, pressMotionVerdict(measured.reducedMotion), measured.reducedMotion);
}
