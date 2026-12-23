// MSGR-15.11-DESKTOP: the call's own window MEASURED in real Electron (`npm run layout`, inside test/layout/probe.mjs; re-derived, with no pass flag trusted, by
// test/call-window-layout.test.mjs). Three measurements, each over the PRODUCTION modules:
//   flow   the production controller (dist/main/call-window.js) over the production Electron factory (dist/main/call-window-electron.js: a real sandboxed
//          BrowserWindow with the production preload and entrypoint) and a controlled Call (the layout window has no account): BrowserWindow.getAllWindows()
//          before / after open, a repeated open, minimize (isMinimized, the call NOT ended, the window's own protection ran protectCamera), restore through
//          the controller, close (exactly ONE end, the window gone), an ended call keeping its window, an unlink destroying it with no end;
//   styles dist/renderer/call-window.html in a production-sandboxed window (no preload: the page's script finds no bridge and changes nothing), the state set by
//          hand: the computed fill and ink of Leave and the pressed Mute microphone in dark AND light (the warn fade, never the flat warn), a resting control on
//          the neutral fade, the ended Close neutral, the real accessibility tree (names, disabled) of the controls, and the control bar inside the viewport at
//          1440 x 900 and at the window's minimum size;
//   banner the workspace window's call card in banner mode (call.js sets data-mode and the hidden flags; the layout window has no bridge, so the probe sets them
//          the same way): Return to call a non-zero box inside the viewport, hit at its centre, Mute / camera / video area not rendered.
// Every wait is bounded and named on the effect's own signal (an Electron window state re-checked every 25 ms), never a fixed sleep.
import { accentFadeExpected } from './accent-fade.mjs';
/** The window's minimum content size as call-window-electron.ts callWindowSize states it (test/call-window-layout.test.mjs pins the two together). */
export const callWindowMin = Object.freeze({ width: 560, height: 480 });
const sizes = Object.freeze({ wide: { width: 1440, height: 900 }, min: callWindowMin });
export const callWindowChecks = Object.freeze([
  'MSGR-15.11 AC1: a call opens ONE separate OS window (a repeated open adds none); minimize keeps the call (no end, the window\'s camera protection ran) and Return to call restores the same window; closing it ends the call exactly once; an ended call keeps its window and an unlink destroys it with no end',
  'MSGR-15.11 AC2: in the production window the call window\'s Leave and its pressed Mute microphone compute the warn fade with the on-warn ink in dark AND light (never the flat warn); a resting control rests on the neutral fade and the ended window\'s Close does too',
  'MSGR-15.11 AC2: the real accessibility tree names Back to chat, Mute microphone, Share screen, Raise hand and Leave, and Share screen (in the VOICE probe call: MSGR-15.12 enables it only in a video call) and Raise hand are disabled',
  'MSGR-15.11 AC1: the control bar and Leave stay inside the call window at 1440 x 900 and at its minimum size and Leave is hit at its centre',
  'MSGR-15.11 AC1: the workspace window\'s call card in banner mode shows Return to call (a non-zero box inside the viewport, hit at its centre) and renders no Mute, camera or video area',
  'MSGR-11.285 N4/N5: the measured Leave is icon-only (no visible text, 88 x 56) and named Leave call; an off camera computes the accent fade with on-accent ink, an on camera the neutral fade',
  'MSGR-15.12 AC1: in a VIDEO call\'s share state the sharing bar, Stop sharing, the source listbox (every row at least 44 px) and the control bar are non-zero boxes inside the window at 1440 x 900 and at its minimum size, Stop sharing is hit at its centre, and the accessibility tree names Stop sharing (and the pressed Share control)'
]);
export const callWindowShots = (platform, arch) => ['dark', 'light'].map((theme) => `${platform}-${arch}-call-window-${theme}.png`);

const gradient = (v) => typeof v === 'string' && v.startsWith('linear-gradient(');
const inside = (b, w, h) => b && b.w > 0 && b.h > 0 && b.x >= 0 && b.y >= 0 && b.right <= w + 1 && b.bottom <= h + 1;
/** Pure: the verdict parts over report.measurements.callWindow (what the gate re-derives). */
export function callWindowVerdict(m) {
  const f = m?.flow, s = m?.styles, b = m?.banner;
  const flow = !!f && f.afterOpen === f.before + 1 && f.afterSecondOpen === f.before + 1 && /\/call-window\.html$/.test(f.url ?? '') && f.minimized?.word === 'minimized'
    && f.minimized.isMinimized === true && f.minimized.ends === 0 && f.minimized.protects >= 1 && f.restored?.word === 'shown' && f.restored.ends === 0
    && f.closed?.word === 'none' && f.closed.ends === 1 && f.closed.count === f.before && f.endedStays?.word === 'shown' && f.endedStays.ends === 0
    && f.unlinkClosed?.word === 'none' && f.unlinkClosed.ends === 0 && f.unlinkClosed.count === f.before;
  const themes = ['dark', 'light'].map((t) => s?.[t]);
  const fade = themes.every((t) => t && gradient(t.leave?.bg) && t.leave.bg === t.mutePressed?.bg && t.leave.color === t.mutePressed.color && t.leave.color === 'rgb(255, 255, 255)'
    && gradient(t.muteRest?.bg) && t.muteRest.bg !== t.leave.bg && t.ended?.bg === t.muteRest.bg && t.ended.color !== t.leave.color && t.share?.bg !== t.leave.bg
    && t.leave.h === 56 && t.mutePressed.w === 56 && t.mutePressed.h === 56 && t.leave.w >= 88)
    && themes.length === 2 && themes[0] && themes[1] && themes[0].leave.bg === themes[1].leave.bg;
  const ax = themes.every((t) => t?.ax && t.ax.back?.name === 'Back to chat' && t.ax.mute?.name === 'Mute microphone' && t.ax.share?.name === 'Share screen' && t.ax.hand?.name === 'Raise hand'
    && t.ax.leave?.name === 'Leave call' && t.ax.share.disabled === true && t.ax.hand.disabled === true && t.ax.mute.disabled !== true && t.ax.leave.disabled !== true);
  const fits = ['wide', 'min'].every((k) => { const z = s?.sizes?.[k]; return z && inside(z.bar, z.width, z.height) && inside(z.leave, z.width, z.height) && z.hit === true; });
  const banner = !!b && b.ret?.w > 0 && b.ret.h > 0 && inside(b.ret, b.viewport.width, b.viewport.height) && b.hit === true && b.mute.w === 0 && b.mute.h === 0
    && b.camera.w === 0 && b.camera.h === 0 && b.area.w === 0 && b.area.h === 0 && b.minHeight === '44px' && b.radius === '14px';
  // MSGR-11.285-DESKTOP nits 4 / 5: Leave is icon-only (no visible text, a glyph, still 88 x 56) and an off camera paints the accent fade.
  const icon = themes.every((t, i) => { const want = accentFadeExpected[['dark', 'light'][i]];
    return !!t && t.leaveInfo?.text === '' && t.leaveInfo.textW === 0 && t.leaveInfo.glyphW > 0 && t.leave.w >= 88 && t.leave.h === 56 && t.ax?.leave?.name === 'Leave call'
      && t.cameraOff?.bg === want.image && t.cameraOff.color === want.ink && t.cameraOn?.bg === t.muteRest?.bg && t.cameraOn.bg !== t.cameraOff.bg; });
  // MSGR-15.12-DESKTOP: a video call's share state, measured (the page is driven by hand as the others here: it has no bridge in this window).
  const share = ['wide', 'min'].every((k) => { const z = m?.share?.[k]; return !!z && inside(z.bar, z.width, z.height) && z.stop.w > 0 && z.stop.h >= 44 && z.stop.x >= z.bar.x && z.stop.right <= z.bar.right && z.stopHit === true
    && inside(z.list, z.width, z.height) && z.rows.length === 3 && z.rows.every((r) => r.h >= 44 && r.w > 0 && r.y >= z.list.y && r.bottom <= z.list.bottom + 1) && inside(z.cancel, z.width, z.height) && z.cancel.h >= 44
    && inside(z.controlBar, z.width, z.height) && inside(z.leave, z.width, z.height); })
    && m?.share?.ax?.stop?.name === 'Stop sharing' && m.share.ax.share?.name === 'Stop sharing' && m.share.ax.share.pressed === 'true' && m.share.ax.share.disabled !== true && m.share.ax.list?.name === 'Screen or window to share';
  return { flow, fade, ax, fits, banner, icon, share, ok: flow && fade && ax && fits && banner && icon && share };
}

const wait = (ok, ms, name) => new Promise((resolve, reject) => {
  const started = Date.now(), tick = () => { try { if (ok()) { resolve(true); return; } } catch (e) { reject(e); return; }
    if (Date.now() - started > ms) { reject(new Error(`timed out waiting for: ${name}`)); return; } setTimeout(tick, 25).unref(); };
  tick();
});

export async function probeCallWindow({ win, run, until, check, report, reportsDir, writeEvidence, BrowserWindow, nativeTheme, powerMonitor, windowPreferences, createCallWindows, createElectronCallWindows }) {
  const m = { flow: null, styles: {}, banner: null, share: null };
  // ---- flow: the production controller over the production factory, a controlled Call ----
  const count = () => BrowserWindow.getAllWindows().length;
  const controlled = () => {
    let state = 'idle', reason = '', ends = 0, protects = 0;
    const watchers = new Set();
    const move = (s, r = '') => { state = s; reason = r; for (const fn of [...watchers]) fn(); };
    const call = { view: () => ({ state, reason }), end: () => { ends++; if (state === 'ended') { move('idle'); return true; } move('ended', 'hangup'); return true; }, subscribe: (fn) => { watchers.add(fn); return () => watchers.delete(fn); } };
    return { call, move, ends: () => ends, protects: () => protects, protect: () => { protects++; } };
  };
  const c = controlled();
  const windows = createCallWindows({ call: c.call, focusMain: () => undefined,
    create: createElectronCallWindows({ BrowserWindow, powerMonitor }, { linked: () => true, protectCamera: c.protect, shielded: () => false, lockShare: () => undefined, appLock: { locked: () => false, subscribe: () => undefined, bindWindow: () => undefined } }) }); // MSGR-15.12: the REQUIRED lockShare (no share runs in this controlled call); // MSGR-16.2-DESKTOP: the REQUIRED app-lock dep, never locked here
  const before = count();
  c.move('calling');
  const afterOpen = count();
  windows.open();
  windows.open();
  const afterSecondOpen = count();
  const cw = windows.current();
  await wait(() => cw.webContents.getURL().endsWith('/call-window.html') && !cw.webContents.isLoading(), 10000, 'the call window loaded');
  const url = cw.webContents.getURL().split(new URL('../../', import.meta.url).href).join('file:///<repo>/'); // no host path in a retained report
  const protectsBefore = c.protects();
  cw.minimize();
  await wait(() => cw.isMinimized(), 5000, 'the call window minimized');
  const minimized = { word: windows.word(), isMinimized: cw.isMinimized(), ends: c.ends(), protects: c.protects() - protectsBefore };
  windows.show();
  await wait(() => !cw.isMinimized(), 5000, 'the call window restored');
  const restored = { word: windows.word(), ends: c.ends() };
  cw.close();
  await wait(() => windows.word() === 'none' && count() === before, 5000, 'the call window closed');
  const closed = { word: windows.word(), ends: c.ends(), count: count() };
  const endsAtClose = c.ends();
  c.move('idle'); c.move('calling'); c.move('ended', 'timeout');           // a timer ends the call: its window stays
  const endedStays = { word: windows.word(), ends: c.ends() - endsAtClose };
  c.move('idle');                                                          // Close inside the window: dismissed, silent
  c.move('calling'); c.move('ended', 'unlinked');                          // an unlink: destroyed synchronously, silent
  await wait(() => count() === before, 5000, 'the unlinked call window destroyed');
  const unlinkClosed = { word: windows.word(), ends: c.ends() - endsAtClose, count: count() };
  m.flow = { before, afterOpen, afterSecondOpen, url, minimized, restored, closed, endedStays, unlinkClosed };
  windows.closeAll();

  // ---- styles: the production page in a production-sandboxed window ----
  const pageUrl = new URL('../../dist/renderer/call-window.html', import.meta.url).href;
  const page = new BrowserWindow({ width: sizes.wide.width, height: sizes.wide.height, show: false, useContentSize: true, webPreferences: { ...windowPreferences() } });
  try {
    await page.loadURL(pageUrl);
    const exec = (code, name) => Promise.race([page.webContents.executeJavaScript(code), new Promise((_r, rej) => setTimeout(() => rej(new Error(`timed out waiting for: ${name}`)), 10000).unref())]);
    const dbg = page.webContents.debugger;
    dbg.attach('1.3');
    await dbg.sendCommand('DOM.enable'); await dbg.sendCommand('Accessibility.enable');
    const ax = async (selector) => {
      const { root } = await dbg.sendCommand('DOM.getDocument', { depth: 0 });
      const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector });
      const { nodes } = await dbg.sendCommand('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
      const n = nodes[0];
      const pressed = (n?.properties ?? []).find((p) => p.name === 'pressed')?.value?.value ?? null;
      return { name: n?.name?.value ?? '', disabled: (n?.properties ?? []).some((p) => p.name === 'disabled' && p.value?.value === true), ...(pressed !== null ? { pressed: String(pressed) } : {}) };
    };
    const measure = `(() => { const by = (id) => document.getElementById(id), cs = (el) => getComputedStyle(el);
      const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
      const paint = (el) => { const s = cs(el), b = box(el); return { bg: s.backgroundImage !== 'none' ? s.backgroundImage : s.backgroundColor, color: s.color, w: b.w, h: b.h }; };
      const mute = by('call-mute'), leave = by('call-leave'), body = document.body;
      mute.disabled = false; body.dataset.state = 'in-call';
      mute.setAttribute('aria-pressed', 'false'); const muteRest = paint(mute);
      mute.setAttribute('aria-pressed', 'true'); const mutePressed = paint(mute);
      const leaveLive = paint(leave); const share = paint(by('call-share'));
      const text = by('call-leave-text'), glyph = leave.querySelector('.cw-leave-glyph');
      const leaveInfo = { text: text.textContent, textW: box(text).w, glyphW: box(glyph).w };
      body.dataset.state = 'ended'; const ended = paint(leave); body.dataset.state = 'in-call';
      const camera = by('call-camera'); camera.hidden = false;
      camera.dataset.camera = 'off'; const cameraOff = paint(camera);
      camera.dataset.camera = 'on'; const cameraOn = paint(camera);
      camera.hidden = true; delete camera.dataset.camera;
      return { leave: leaveLive, leaveInfo, mutePressed, muteRest, ended, share, cameraOff, cameraOn }; })()`;
    for (const theme of ['dark', 'light']) {
      nativeTheme.themeSource = theme;
      await exec(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`, 'two frames');
      const painted = await exec(measure, `${theme} call window paint`);
      const names = { back: await ax('#call-back'), mute: await ax('#call-mute'), share: await ax('#call-share'), hand: await ax('#call-hand'), leave: await ax('#call-leave') };
      const sized = {};
      for (const [key, size] of Object.entries(sizes)) {
        page.setContentSize(size.width, size.height);
        await exec(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(innerWidth === ${size.width} && innerHeight === ${size.height}))))`, `${key} size`);
        sized[key] = await exec(`(() => { const by = (id) => document.getElementById(id), box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
          const leave = by('call-leave'), r = leave.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return { width: innerWidth, height: innerHeight, bar: box(document.querySelector('.cw-bar')), leave: box(leave), hit: hit === leave || leave.contains(hit) }; })()`, `${key} geometry`);
      }
      m.styles[theme] = { ...painted, ax: names };
      m.styles.sizes = sized;
      const image = await Promise.race([page.webContents.capturePage(), new Promise((_r, rej) => setTimeout(() => rej(new Error('timed out waiting for: call window screenshot')), 10000).unref())]);
      const file = callWindowShots(report.platform, report.arch)[theme === 'dark' ? 0 : 1];
      await writeEvidence(new URL(file, reportsDir), image.toPNG());
      (report.callWindowScreenshots ??= []).push(file);
    }
    // ---- MSGR-15.12: a VIDEO call's share state, set by hand (this window has no bridge): the share pressed and named Stop sharing, the sharing bar naming a source,
    // the source picker with three rows and Cancel, and the reason line. Measured at both sizes: every box non-zero and inside the window, rows >= 44 px, Stop sharing hit.
    await exec(`(() => { const by = (id) => document.getElementById(id); document.body.dataset.state = 'in-call';
      const share = by('call-share'); share.disabled = false; share.setAttribute('aria-pressed', 'true'); share.setAttribute('aria-label', 'Stop sharing');
      by('call-sharing').hidden = false; by('call-sharing-label').textContent = 'Quarterly plan'; by('call-share-picker').hidden = false;
      const list = by('call-share-sources'); list.textContent = '';
      for (const name of ['Entire screen', 'Quarterly plan', 'Notes']) { const li = document.createElement('li'); li.className = 'call-share-option'; li.setAttribute('role', 'option'); li.textContent = name; list.appendChild(li); }
      by('call-share-note').textContent = 'Sharing is off while protected content is shown.'; return true; })()`, 'the share state set');
    const sharing = {};
    for (const [key, size] of Object.entries(sizes)) {
      page.setContentSize(size.width, size.height);
      await exec(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(innerWidth === ${size.width} && innerHeight === ${size.height}))))`, `${key} size (share)`);
      sharing[key] = await exec(`(() => { const by = (id) => document.getElementById(id), box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
        const stop = by('call-share-stop'), r = stop.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2), list = by('call-share-sources');
        return { width: innerWidth, height: innerHeight, bar: box(by('call-sharing')), stop: box(stop), stopHit: hit === stop || stop.contains(hit), list: box(list), rows: [...list.children].map(box),
          cancel: box(by('call-share-cancel')), controlBar: box(document.querySelector('.cw-bar')), leave: box(by('call-leave')) }; })()`, `${key} share geometry`);
    }
    m.share = { ...sharing, ax: { stop: await ax('#call-share-stop'), share: await ax('#call-share'), list: await ax('#call-share-sources') } };
    if (dbg.isAttached()) dbg.detach();
  } finally { if (!page.isDestroyed()) page.destroy(); }

  // ---- banner: the workspace window's card in banner mode (set as call.js sets it) ----
  win.setContentSize(1120, 760);
  await until('innerWidth === 1120 && innerHeight === 760', 'workspace content size for the banner');
  m.banner = await run(`(() => { const by = (id) => document.getElementById(id), panel = by('call-panel'), ret = by('call-return');
    const was = { panelHidden: panel.hidden, mode: panel.dataset.mode ?? null, state: panel.dataset.state ?? null, ret: ret.hidden };
    panel.hidden = false; panel.dataset.state = 'in-call'; panel.dataset.mode = 'banner'; ret.hidden = false;
    for (const id of ['call-mute', 'call-camera', 'call-camera-choose', 'call-video-area', 'call-end']) by(id).hidden = true;
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
    const r = ret.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2), s = getComputedStyle(panel);
    const out = { viewport: { width: innerWidth, height: innerHeight }, ret: box(ret), hit: hit === ret || ret.contains(hit), mute: box(by('call-mute')), camera: box(by('call-camera')), area: box(by('call-video-area')),
      minHeight: s.minHeight, radius: s.borderTopLeftRadius, text: ret.textContent };
    panel.hidden = was.panelHidden; ret.hidden = was.ret; if (was.mode === null) delete panel.dataset.mode; else panel.dataset.mode = was.mode;
    if (was.state === null) delete panel.dataset.state; else panel.dataset.state = was.state;
    for (const id of ['call-mute', 'call-camera', 'call-camera-choose', 'call-video-area']) by(id).hidden = true;
    by('call-end').hidden = false;
    return out; })()`, 'banner measured');
  nativeTheme.themeSource = 'dark'; // the probe's controlled input
  report.measurements.callWindow = m;
  const v = callWindowVerdict(m);
  check(callWindowChecks[0], v.flow, m.flow);
  check(callWindowChecks[1], v.fade, m.styles);
  check(callWindowChecks[2], v.ax, { dark: m.styles.dark?.ax, light: m.styles.light?.ax });
  check(callWindowChecks[3], v.fits, m.styles.sizes);
  check(callWindowChecks[4], v.banner, m.banner);
  check(callWindowChecks[5], v.icon, { dark: { leave: m.styles.dark?.leaveInfo, cameraOff: m.styles.dark?.cameraOff, cameraOn: m.styles.dark?.cameraOn },
    light: { leave: m.styles.light?.leaveInfo, cameraOff: m.styles.light?.cameraOff, cameraOn: m.styles.light?.cameraOn } });
  check(callWindowChecks[6], v.share, m.share);
}
