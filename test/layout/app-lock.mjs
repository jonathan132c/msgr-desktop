// MSGR-16.2-DESKTOP: the app-lock cover MEASURED in the production-sandboxed layout window at every probe width (no Electron import at module
// level: the gate, test/app-lock-layout.test.mjs, re-derives the verdicts from the retained measurements). The design of record has no lock
// screen (named gap: Desktop.dc.html mentions "lock" only in screenshot copy), so what is checked is the iOS MSGR-4.8 rule the cover follows:
// an OPAQUE view over the WHOLE window that hides the composer, the chat list and the transcript, with an Unlock button and nothing to type
// into. The probe window has no preload bridge, so the entrypoint's app-lock.js returned at load; the probe runs the SAME shipped source
// once more with a controlled layout-only bridge whose lock.status reads the html data-app-lock word that MAIN's own fixed signal sets.
// The lock itself is the PRODUCTION composition (dist/main/app-lock-compose.js, a fixture OS prompt and an armed-policy fixture) engaged by
// a REAL key event (sendInputEvent) through the PRODUCTION bindLockShortcut, and its signal is the production fixed literal run in the page
// by webContents.executeJavaScript. The dispatcher, the gate and the unlock are proven by test/app-lock*.test.mjs, not here.
import { readFile } from 'node:fs/promises';
import { writeEvidence } from '../evidence-dir.mjs';
import { build, macHost, nativeObservation, probe as probeFixture } from '../fixtures/protection/hosts.mjs';

export const appLockChecks = Object.freeze([
  'MSGR-16.2: a REAL Cmd/Ctrl+L key event is consumed by the main process: the production bindLockShortcut engages the lock (the protection and the fixed no-data signal ran) while the page\'s own keydown listener saw none of it, beside a plain L it did see',
  'MSGR-16.2: while locked #app-lock covers the whole window at every probe width (fixed, 0,0 and the viewport, the opaque page background) and the composer, chat list and transcript centres hit the cover with computed visibility hidden, where the unlocked control hit themselves',
  'MSGR-16.2: while locked the composer rectangle\'s captured pixels are all the cover\'s background colour, where the unlocked control held more than one colour',
  'MSGR-16.2: the cover\'s Unlock button is at least 44 x 44 and takes focus, the cover holds no input, textarea, select or editable field, and every other page child is inert',
  'MSGR-16.2: the call window\'s cover, raised by the fixed signal alone, covers its whole content rect and hides the call controls under it',
  'MSGR-16.2: after a main-process unlock the cover is gone, nothing is inert and the composer is visible and hit-testable again']);

const near = (a, b, tol) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
export const lockRegions = Object.freeze(['composer', 'list', 'transcript']);
/** One width, judged: the unlocked control and the locked measurement. */
export function coverVerdict(before, locked) {
  if (!before || !locked) return { ok: false };
  const c = locked.cover, w = locked.win;
  const surface = c.state === 'locked' && c.hidden === false && c.position === 'fixed' && c.z === '1000' && near(c.x, 0, 0.5) && near(c.y, 0, 0.5) && near(c.w, w.w, 1) && near(c.h, w.h, 1)
    && c.bg === locked.pageBg && /^rgb\(/.test(c.bg) && locked.htmlWord === 'locked';
  const judged = lockRegions.filter((n) => before.regions[n].box.shown);
  const control = judged.length > 0 && judged.every((n) => before.regions[n].hit.inCover === false && before.regions[n].visibility === 'visible');
  const hidden = judged.every((n) => locked.regions[n].hit.inCover === true && locked.regions[n].visibility === 'hidden');
  return { ok: surface && control && hidden, surface, control, hidden, judged };
}
/** The Unlock button, the missing fields and the inert children. */
export function controlsVerdict(locked) {
  if (!locked) return { ok: false };
  const button = locked.unlock.w >= 44 && locked.unlock.h >= 44 && locked.focus === 'app-lock-unlock', fields = locked.fields === 0, inert = locked.notInert.length === 0 && locked.inertCount > 0;
  return { ok: button && fields && inert, button, fields, inert };
}
/** The pixel proof: the locked composer rectangle is ONE colour (the cover's), the unlocked control more than one. */
export function pixelsVerdict(p) {
  if (!p) return { ok: false };
  const same = p.locked.pixels > 0 && p.locked.maxDelta <= 2 && p.locked.distinct <= 2, control = p.before.distinct > 1 && p.before.pixels > 0;
  return { ok: same && control, same, control };
}
export function shortcutVerdict(s) {
  if (!s) return { ok: false };
  const control = s.plainSeen === 1 && s.plainLocked === false;
  const consumed = s.lockedAfter === true && s.reason === 'manual' && s.beforeInputSeen === true && s.protects >= 1 && s.signal === true && s.chordKeys === 0;
  return { ok: control && consumed, control, consumed };
}
export function callVerdict(m) {
  if (!m) return { ok: false };
  // No bridge and no script run in this window: the fixed signal's html word alone raises the cover (app-lock.css), over its [hidden].
  const c = m.cover, surface = c.display === 'flex' && c.position === 'fixed' && near(c.x, 0, 0.5) && near(c.y, 0, 0.5) && near(c.w, m.win.w, 1) && near(c.h, m.win.h, 1) && c.bg === m.token && /^rgb\(/.test(c.bg);
  const hidden = m.footer.hit.inCover === true && m.footer.visibility === 'hidden' && m.stage.visibility === 'hidden' && m.fields === 0;
  return { ok: surface && hidden, surface, hidden };
}
export function restoredVerdict(m) {
  if (!m) return false;
  return m.cover.hidden === true && m.htmlWord === 'unlocked' && m.notInert.length === m.children && m.inertCount === 0 && m.regions.composer.hit.inCover === false && m.regions.composer.visibility === 'visible' && m.regions.composer.box.shown === true;
}

const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';
// The bridge is installed ONCE (the script holds it from load). Its status reads the word MAIN's fixed signal set on <html>.
const bridge = `(() => {
  window.__lockKeys = { plain: 0, chord: 0 };
  document.addEventListener('keydown', (e) => { if ((e.key || '').toLowerCase() === 'l') { if (e.metaKey || e.ctrlKey) window.__lockKeys.chord++; else window.__lockKeys.plain++; } }, true);
  window.__lockAsks = [];
  window.msgr = Object.freeze({ invoke: async (channel) => { window.__lockAsks.push(channel);
    if (channel !== 'lock.status') return { schemaVersion: 1, state: 'locked', reason: 'cancelled', note: 'Unlock cancelled' };
    const locked = document.documentElement.dataset.appLock === 'locked';
    return { schemaVersion: 1, state: locked ? 'locked' : 'unlocked', armed: true, enabled: true, idleMinutes: 5, presets: '1 5 15 30 60', presetLabels: '1 minute\\n5 minutes\\n15 minutes\\n30 minutes\\n60 minutes',
      label: 'Lock after 5 minutes idle', hint: 'Ask for Touch ID to reopen', availability: 'ready', note: '', reason: locked ? 'manual' : 'none', revision: 0 }; } });
  return true; })()`;
const measure = `(() => {
  const L = window.__layout, cs = (n) => getComputedStyle(n), by = (id) => document.getElementById(id), cover = by('app-lock'), unlock = by('app-lock-unlock');
  const centre = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const hit = (el) => { const c = centre(el), top = document.elementFromPoint(c.x, c.y); return { inCover: !!top && cover.contains(top), at: top ? (top.id || top.tagName) : null }; };
  const regions = Object.fromEntries(${JSON.stringify(lockRegions)}.map((n) => { const el = L.q('[data-region="' + n + '"]'); const r = el.getBoundingClientRect();
    return [n, { box: L.box(el), rect: { x: r.left, y: r.top, w: r.width, h: r.height }, visibility: cs(el).visibility, hit: hit(el) }]; }));
  const r = cover.getBoundingClientRect(), kids = [...document.body.children].filter((c) => c !== cover && c.tagName !== 'SCRIPT');
  return { win: { w: innerWidth, h: innerHeight }, pageBg: cs(document.documentElement).backgroundColor, htmlWord: document.documentElement.dataset.appLock ?? '',
    cover: { x: r.left, y: r.top, w: r.width, h: r.height, position: cs(cover).position, z: cs(cover).zIndex, bg: cs(cover).backgroundColor, state: cover.dataset.state, hidden: cover.hidden },
    regions, unlock: L.box(unlock), focus: document.activeElement?.id ?? '', fields: cover.querySelectorAll('input, textarea, select, [contenteditable]').length,
    children: kids.length, inertCount: kids.filter((c) => c.inert === true).length, notInert: kids.filter((c) => c.inert !== true).map((c) => c.id || c.tagName) }; })()`;
const callMeasure = `(() => {
  const cs = (n) => getComputedStyle(n), cover = document.getElementById('app-lock'), footer = document.querySelector('.cw-footer'), stage = document.querySelector('.cw-stage');
  const r = cover.getBoundingClientRect(), f = footer.getBoundingClientRect(), top = document.elementFromPoint(f.left + f.width / 2, f.top + f.height / 2);
  const s = document.createElement('span'); s.style.color = 'var(--color-bg)'; document.body.append(s); const token = cs(s).color; s.remove();
  return { win: { w: innerWidth, h: innerHeight }, token,
    cover: { x: r.left, y: r.top, w: r.width, h: r.height, display: cs(cover).display, position: cs(cover).position, bg: cs(cover).backgroundColor, hidden: cover.hidden },
    footer: { visibility: cs(footer).visibility, hit: { inCover: !!top && cover.contains(top) } }, stage: { visibility: cs(stage).visibility }, fields: cover.querySelectorAll('input, textarea, select, [contenteditable]').length }; })()`;

/** Colour 'rgb(r, g, b)' -> [r, g, b]. */
const rgb = (text) => (/^rgba?\((\d+), (\d+), (\d+)/.exec(text) ?? []).slice(1, 4).map(Number);
/** Every pixel of a captured rectangle against one colour (BGRA bitmap): how many, the largest channel delta, how many distinct colours. */
function pixelStats(image, want) {
  const bytes = image.toBitmap(), seen = new Set(); let maxDelta = 0;
  for (let i = 0; i + 3 < bytes.length; i += 4) {
    seen.add((bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]);
    if (want) maxDelta = Math.max(maxDelta, Math.abs(bytes[i + 2] - want[0]), Math.abs(bytes[i + 1] - want[1]), Math.abs(bytes[i] - want[2]));
  }
  return { pixels: bytes.length / 4, distinct: seen.size, maxDelta };
}

export async function probeAppLock({ win, run, until, check, report, resize, widths, reportsDir, BrowserWindow, windowPreferences }) {
  const { composeAppLock, lockedScript } = await import('../../dist/main/app-lock-compose.js');
  const { bindLockShortcut } = await import('../../dist/main/app-lock.js');
  const { baselineMatrix, buildCapabilityReport } = await import('../../dist/main/protection-capability.js');
  const wc = win.webContents;
  win.show(); win.focus();
  const source = await readFile(new URL('../../src/renderer/app-lock.js', import.meta.url), 'utf8');
  // The controlled lock: the PRODUCTION composition over an armed-policy FIXTURE and a fake OS prompt (nothing here authenticates anyone).
  const identity = macHost(), protects = { n: 0 }, signals = { ran: false }, store = new Map();
  const app = composeAppLock({ store: () => ({ get: (ns, id) => store.get(`${ns}/${id}`), put: async (ns, id, v) => { store.set(`${ns}/${id}`, v); } }), content: () => true,
    protect: () => { protects.n++; }, windows: () => { signals.ran = true; return [win]; }, systemPreferences: { canPromptTouchID: () => true, promptTouchID: async () => undefined },
    app: { version: build.app, electron: build.electron }, platform: 'darwin', host: { platform: 'darwin', release: '24.4.0', arch: 'arm64', env: {} },
    idleSeconds: () => 0, timer: () => () => undefined,
    identity, report: buildCapabilityReport(baselineMatrix(build, probeFixture), [nativeObservation(identity, 'reauth-touch-id', 'authenticated-path')]), records: ['macos-13-plus:reauth-touch-id'] });
  const mod = process.platform === 'darwin' ? 'meta' : 'control';
  let handler = null;
  const key = (type, modifiers) => wc.sendInputEvent({ type, keyCode: 'L', modifiers });
  const waitMain = async (fn, name) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 25)); if (!fn()) throw new Error(`timed out waiting for: ${name}`); };
  const settleCover = (locked) => until(`(document.getElementById('app-lock').dataset.state === '${locked ? 'locked' : 'unlocked'}')`, `cover ${locked ? 'shown' : 'hidden'}`);
  const pixels = async (rect) => {
    const r = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.w)), height: Math.max(1, Math.round(rect.h)) };
    return wc.capturePage(r);
  };

  await run(bridge, 'controlled layout-only lock bridge');
  await run(source, 'production app-lock script for measurements');
  await run(frames, 'unlocked page painted');
  await resize(widths[0]);

  // 1. The control, then the real chord. A plain L reaches the page; the bound chord does not.
  const beforeWide = await run(measure, 'unlocked control at the first width');
  const composerRect = beforeWide.regions.composer.rect;
  const beforePixels = pixelStats(await pixels(composerRect), null);
  key('keyDown', []); key('keyUp', []);
  await until('window.__lockKeys.plain === 1', 'a plain L keydown reaches the page');
  const plainLocked = app.lock.locked();
  bindLockShortcut({ webContents: { on: (event, fn) => { handler = fn; wc.on(event, fn); } } }, app.lock, process.platform);
  const keyEvents = { n: 0 }; const count = () => { keyEvents.n++; }; wc.on('before-input-event', count);
  key('keyDown', [mod]); key('keyUp', [mod]);
  await waitMain(() => app.lock.locked(), 'the lock engaged by a real chord');
  await settleCover(true); await run(frames, 'locked page painted');
  wc.removeListener('before-input-event', count);
  const chordKeys = await run('window.__lockKeys', 'keydowns the page saw');
  const lockedState = app.lock.status();
  const shortcut = { plainSeen: chordKeys.plain, plainLocked, lockedAfter: app.lock.locked(), reason: lockedState.reason, beforeInputSeen: keyEvents.n >= 1, protects: protects.n, signal: signals.ran, chordKeys: chordKeys.chord };

  // 2. Locked, at every width: the cover, the hit tests and the hidden regions (and the unlocked control at that width).
  const perWidth = {};
  let lockedWide = null, lockedPixels = null;
  for (const w of widths) {
    await app.lock.unlock(); await settleCover(false); await resize(w); await run(frames, `unlocked at ${w}`);
    const before = await run(measure, `unlocked control at ${w}`);
    app.lock.lockNow('manual'); await settleCover(true); await run(frames, `locked at ${w}`);
    const locked = await run(measure, `locked at ${w}`);
    perWidth[w] = { before, locked, verdict: coverVerdict(before, locked), controls: controlsVerdict(locked) };
    if (w === widths[0]) {
      lockedWide = locked;
      const bg = rgb(locked.cover.bg), image = await pixels(before.regions.composer.rect), stats = pixelStats(image, bg);
      lockedPixels = { before: beforePixels, locked: stats, bg, rect: composerRect };
      const full = await wc.capturePage();
      const file = `app-lock-${report.platform}-${report.arch}-${w}.png`;
      await writeEvidence(new URL(file, reportsDir), full.toPNG());
      report.measurements.appLockFiles = [file];
    }
  }

  // 3. The call window: raised by the fixed signal alone (no bridge, no script), measured over its own window.
  const callWin = new BrowserWindow({ width: 800, height: 600, useContentSize: true, show: false, webPreferences: { ...windowPreferences() } });
  let callM = null;
  try {
    await callWin.loadURL(new URL('../../dist/renderer/call-window.html', import.meta.url).href);
    await callWin.webContents.executeJavaScript(lockedScript);
    await callWin.webContents.executeJavaScript(frames);
    callM = await callWin.webContents.executeJavaScript(callMeasure);
  } finally { callWin.destroy(); }

  // 4. Unlock in main, back at the first width: restored.
  await app.lock.unlock(); await settleCover(false); await resize(widths[0]); await run(frames, 'unlocked again');
  const restored = await run(measure, 'restored after unlock');
  if (handler) wc.removeListener('before-input-event', handler);
  await run('(() => { delete window.__lockKeys; delete window.__lockAsks; delete window.msgr; return true; })()', 'lock probe state removed');
  report.measurements.appLock = { shortcut, perWidth, pixels: lockedPixels, call: callM, restored };

  const verdicts = Object.fromEntries(Object.entries(perWidth).map(([w, p]) => [w, p.verdict]));
  check(appLockChecks[0], shortcutVerdict(shortcut).ok === true, { shortcut, verdict: shortcutVerdict(shortcut) });
  check(appLockChecks[1], Object.values(verdicts).length === widths.length && Object.values(verdicts).every((v) => v.ok === true), verdicts);
  check(appLockChecks[2], pixelsVerdict(lockedPixels).ok === true, { pixels: lockedPixels, verdict: pixelsVerdict(lockedPixels) });
  check(appLockChecks[3], Object.values(perWidth).every((p) => p.controls.ok === true) && lockedWide !== null, Object.fromEntries(Object.entries(perWidth).map(([w, p]) => [w, p.controls])));
  check(appLockChecks[4], callVerdict(callM).ok === true, { call: callM, verdict: callVerdict(callM) });
  check(appLockChecks[5], restoredVerdict(restored) === true, restored);
}
