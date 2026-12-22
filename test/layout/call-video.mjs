// MSGR-15.10-DESKTOP: the video call card and its draggable self view MEASURED in the production-sandboxed layout window
// (test/layout/probe.mjs), so "the self view is draggable without hiding controls" is a driven, measured layout change the gate
// re-reads (test/workspace-layout.test.mjs), not element presence. Two real surfaces, no Electron import here (the gate and
// test/layout/evidence.mjs import the check names and the verdicts under plain node; the probe hands its Electron objects in):
//   1. The workspace card: a controlled frozen bridge (the my-story.mjs precedent; the window has no preload) answers call.status with a
//      connected VIDEO call, so the PRODUCTION call.js renders #call-video-area, #call-camera and #call-camera-choose. At 1120, 767 and
//      480 px wide the area and each control (#call-mute, #call-camera, #call-camera-choose, #call-end) are measured: no control's box
//      meets the area's, each is hit at its centre, the area sits inside the card and the viewport, the rectangle call.js REPORTED
//      (call.videoArea) is the measured one, the camera list opened by a REAL click keeps clear of the area and checks THIS call's camera,
//      and the self view (104 px, 3:4) plus its insets fits the area.
//   2. The self view: the PRODUCTION call-media.html + call-media.js loaded in a second production-sandboxed window sized to the
//      measured area (the page IS the video area: main lays the host's view exactly over the reported rectangle), the tile shown as
//      showSelf() shows it, then dragged by REAL pointer input (sendInputEvent) to every corner and past the edges and moved by real
//      arrow keys. Its rectangle is measured before and after each move: it must change, and it must stay inside the page, so it can
//      never reach a control (they lie outside the area, 1.).
export const callVideoWidths = Object.freeze([1120, 767, 480]);
export const callVideoHeight = 760;
export const callVideoCheck = `MSGR-15.10 AC1: at ${callVideoWidths.join(' / ')} px wide a connected video call's #call-video-area clears #call-mute, #call-camera, #call-camera-choose and #call-end (no box meets the area, each is hit at its centre, the reported rectangle is the measured one, the opened camera list checks this call's camera and clears the area)`;
export const selfViewCheck = 'MSGR-15.10 AC1: the self view, dragged by real pointer input to every corner and past the edges and moved by real arrow keys inside a window the size of the video area, moves each time and never leaves the area, so it never covers a control';
export const selfRingCheck = 'MSGR-11.282 N5: the keyboard-focused self view at the host page\'s top-left edge, over a playing video, shows its focus ring inside the page in --color-text at the --call-focus-ring width';
export const callVideoChecks = Object.freeze([callVideoCheck, selfViewCheck, selfRingCheck]);
/** The painted-ring tolerance per channel, and the looser one for the video control sample (a decoded stream is not bit exact). */
export const ringTolerance = 8, videoTolerance = 24;

const meets = (a, b, tol = 0.5) => a.x < b.right - tol && b.x < a.right - tol && a.y < b.bottom - tol && b.y < a.bottom - tol;
const inside = (a, b, tol = 0.5) => a.x >= b.x - tol && a.y >= b.y - tol && a.right <= b.right + tol && a.bottom <= b.bottom + tol;
const same = (a, b, tol = 1) => ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) <= tol);
const controls = ['mute', 'camera', 'choose', 'end'];

/** One width's measurement judged (the probe and test/workspace-layout.test.mjs both use it). */
export function callVideoSceneOk(s) {
  if (!s || !s.area || !s.viewport || !s.card || !s.reported) return false;
  const viewport = { x: 0, y: 0, right: s.viewport.width, bottom: s.viewport.height };
  const area = s.area;
  const clear = controls.every((id) => {
    const c = s.controls?.[id];
    return c && c.rect.width > 0 && c.rect.height > 0 && c.hit === true && inside(c.rect, viewport) && !meets(c.rect, area);
  });
  const reported = same(s.reported, { x: area.x, y: area.y, width: area.width, height: area.height });
  const list = s.list && s.list.rows === 2 && s.list.checked === 'Camera B' && s.list.hit === true && inside(s.list.rect, viewport) && s.list.area && !meets(s.list.rect, s.list.area);
  const fits = s.self && area.width >= s.self.width + 2 * s.self.inset && area.height >= s.self.height + 2 * s.self.inset;
  return Boolean(area.width > 0 && area.height > 0 && inside(area, s.card) && inside(area, viewport) && clear && reported && list && fits && s.cameraText === 'Turn camera off');
}

/** The drag measurement judged: every stop moved, stayed inside the page, and the corners are reached exactly. */
export function selfViewOk(m) {
  if (!m || !m.page || !Array.isArray(m.stops) || m.stops.length < 6 || !m.start || !m.keys) return false;
  const page = { x: 0, y: 0, right: m.page.width, bottom: m.page.height };
  const at = (name) => m.stops.find((s) => s.name === name)?.rect;
  const [tl, tr, bl, br] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(at);
  if (!tl || !tr || !bl || !br) return false;
  let previous = m.start;
  for (const stop of m.stops) {
    if (!inside(stop.rect, page) || Math.abs(stop.rect.x - previous.x) + Math.abs(stop.rect.y - previous.y) < 1) return false;
    previous = stop.rect;
  }
  const corners = Math.abs(tl.x) <= 1 && Math.abs(tl.y) <= 1 && Math.abs(tr.right - page.right) <= 1 && Math.abs(tr.y) <= 1
    && Math.abs(bl.x) <= 1 && Math.abs(bl.bottom - page.bottom) <= 1 && Math.abs(br.right - page.right) <= 1 && Math.abs(br.bottom - page.bottom) <= 1;
  const past = at('past-top-left'), pastEnd = at('past-bottom-right');
  const edges = past && pastEnd && Math.abs(past.x) <= 1 && Math.abs(past.y) <= 1 && Math.abs(pastEnd.right - page.right) <= 1 && Math.abs(pastEnd.bottom - page.bottom) <= 1;
  const k = m.keys;
  const keys = k.after && Math.abs(k.after.x - (k.before.x - k.nudge)) <= 1 && Math.abs(k.after.y - (k.before.y - k.nudge)) <= 1 && inside(k.after, page);
  return Boolean(corners && edges && keys && m.stops.every((s) => s.rect.width > 0 && s.rect.height > 0));
}

const channelsNear = (a, b, tol) => Array.isArray(a) && Array.isArray(b) && a.length === 3 && b.length === 3 && a.every((v, i) => Math.abs(v - b[i]) <= tol);

/**
 * The focus ring MEASURED (MSGR-11.282-DESKTOP nit 5): the keyboard-focused self view at the page's top-left edge, over a PLAYING video, painted its
 * ring (a) inside the page (the tile at 0,0, not clipped), (b) in --color-text at the --call-focus-ring width, (c) ABOVE the video (a ring sample is the
 * ring colour, not the video's), with (d) a control sample just inside the ring showing the video, so a stream that never painted cannot pass vacuously.
 * Samples are [r, g, b] read from a capturePage bitmap.
 */
export function selfRingOk(m) {
  if (!m || !m.tile || !m.ring || !m.sentinel || !m.samples) return false;
  const { left, top, control } = m.samples;
  return Boolean(m.focusVisible === true && m.width === 2 && Math.abs(m.tile.x) <= 0.5 && Math.abs(m.tile.y) <= 0.5 && m.tile.width > 0 && m.tile.height > 0
    && !channelsNear(m.ring, m.sentinel, 2 * ringTolerance)
    && channelsNear(left, m.ring, ringTolerance) && channelsNear(top, m.ring, ringTolerance) && channelsNear(control, m.sentinel, videoTolerance));
}

const bridgeSource = `(() => {
  const ref = (n) => String(n).repeat(32);
  const cameras = [{ ref: ref(1), label: 'Camera A' }, { ref: ref(2), label: 'Camera B' }];
  const areas = [];
  const status = { schemaVersion: 1, state: 'in-call', reason: '', peerRef: '', incoming: false, muted: false, revision: 7, video: true, camera: 'on', remoteVideo: true, cameraRef: ref(2) };
  const answers = {
    'call.status': () => status,
    'call.peer': () => ({ schemaVersion: 1, found: true, state: 'none', revision: 1, name: 'Mara Okafor', width: 0, height: 0, rgba: '' }),
    'call.videoArea': (area) => { areas.push(area); return { schemaVersion: 1, done: true }; },
    'calls.allow': () => ({ schemaVersion: 1, done: true }),
    'calls.devices': () => ({ schemaVersion: 1, cameraState: 'ready', cameras: cameras.length }),
    'calls.device': ({ index }) => ({ schemaVersion: 1, found: Boolean(cameras[index]), ref: cameras[index]?.ref ?? '', label: cameras[index]?.label ?? '' }),
  };
  window.__callVideo = { areas };
  window.msgr = Object.freeze({ invoke: async (channel, payload) => { if (!Object.hasOwn(answers, channel)) throw new Error('capability refused'); return answers[channel](payload); } });
  return true; })()`;

export async function probeCallVideo({ app, win, run, until, check, report, BrowserWindow, windowPreferences, pageUrl }) {
  const wc = win.webContents;
  if (process.platform === 'darwin') app?.focus?.({ steal: true });
  win.show(); win.focus(); wc.focus();
  await until('document.hasFocus()', 'call video: window focused');
  await run(bridgeSource, 'call video: controlled bridge');
  const rectOf = (selector) => `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; })()`;
  const scenes = [];
  for (const width of callVideoWidths) {
    win.setContentSize(width, callVideoHeight);
    await until(`innerWidth === ${width} && innerHeight === ${callVideoHeight}`, `call video: content size ${width}x${callVideoHeight}`);
    // call.js polls once a second while visible; becoming visible asks at once.
    await run('document.dispatchEvent(new Event("visibilitychange")); true', `call video ${width}: ask now`);
    await until(`document.getElementById('call-video-area').hidden === false && document.getElementById('call-camera').textContent === 'Turn camera off'`, `call video ${width}: call.js shows the video card`);
    await until(`(() => { const a = window.__callVideo.areas.at(-1), r = document.getElementById('call-video-area').getBoundingClientRect();
      return Boolean(a) && Math.abs(a.x - r.left) <= 1 && Math.abs(a.y - r.top) <= 1 && Math.abs(a.width - r.width) <= 1 && Math.abs(a.height - r.height) <= 1; })()`, `call video ${width}: the area is reported`);
    const scene = await run(`(() => {
      const rect = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
      const hitOf = (s) => { const el = document.querySelector(s), r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return hit === el || el.contains(hit); };
      const control = (s) => ({ rect: rect(s), hit: hitOf(s), text: document.querySelector(s).textContent });
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;visibility:hidden;width:var(--call-self-width);aspect-ratio:var(--call-self-ratio)';
      const inset = document.createElement('div'); inset.style.cssText = 'position:fixed;visibility:hidden;width:var(--call-self-inset)';
      document.body.append(probe, inset);
      const self = { width: probe.getBoundingClientRect().width, height: probe.getBoundingClientRect().height, inset: inset.getBoundingClientRect().width };
      probe.remove(); inset.remove();
      const reported = window.__callVideo.areas.at(-1);
      return { width: ${width}, viewport: { width: innerWidth, height: innerHeight }, card: rect('#call-panel'), area: rect('#call-video-area'),
        reported: { x: reported.x, y: reported.y, width: reported.width, height: reported.height }, self, cameraText: document.getElementById('call-camera').textContent,
        controls: { mute: control('#call-mute'), camera: control('#call-camera'), choose: control('#call-camera-choose'), end: control('#call-end') } }; })()`, `call video ${width}: measure`);
    // A REAL click opens the camera list for THIS call; its checked row is the call's own camera (Camera B), not a Settings choice.
    // Below 768 px the card is anchored to the bottom, so opening the list moves the button: its centre is re-read before each click.
    const clickChoose = async (name) => {
      const p = await run(`(() => { const r = document.getElementById('call-camera-choose').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`, `call video ${width}: choose target (${name})`);
      wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    };
    await clickChoose('open');
    await until(`document.getElementById('call-cameras').hidden === false && document.querySelectorAll('#call-cameras [role="option"]').length === 2`, `call video ${width}: the camera list opens`);
    scene.list = await run(`(() => { const el = document.getElementById('call-cameras'), r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const options = [...el.querySelectorAll('[role="option"]')];
      const a = document.getElementById('call-video-area').getBoundingClientRect(); // the card moves while the list is open (bottom-anchored below 768 px)
      return { rect: { x: r.left, y: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }, rows: options.length, hit: hit === el || el.contains(hit),
        area: { x: a.left, y: a.top, width: a.width, height: a.height, right: a.right, bottom: a.bottom },
        checked: options.filter((o) => o.getAttribute('aria-selected') === 'true').map((o) => o.textContent).join(',') }; })()`, `call video ${width}: list measure`);
    await clickChoose('close');
    await until(`document.getElementById('call-cameras').hidden === true`, `call video ${width}: the camera list closes`);
    scenes.push(scene);
  }
  report.measurements.callVideo = scenes;
  check(callVideoCheck, scenes.length === callVideoWidths.length && scenes.every(callVideoSceneOk), scenes.map((s) => ({ width: s.width, area: s.area, controls: s.controls, list: s.list, self: s.self })));
  await run('delete window.msgr; delete window.__callVideo; true', 'call video: bridge removed');

  // 2. The self view, in the production host page sized to the measured area.
  const first = scenes[0], size = { width: Math.round(first.area.width), height: Math.round(first.area.height) };
  const host = new BrowserWindow({ show: true, useContentSize: true, width: size.width, height: size.height, webPreferences: windowPreferences() });
  try {
    await host.loadURL(pageUrl);
    host.show(); host.focus(); host.webContents.focus();
    // showSelf() un-hides the tile once a camera track is attached; here (no camera) the tile's own box and handlers are what is measured.
    const m = await dragSelfView({ wc: host.webContents, size, reveal: true });
    report.measurements.selfView = m;
    check(selfViewCheck, selfViewOk(m), m);
    // MSGR-11.282-DESKTOP nit 5: the same production host window, the tile at the page's top-left corner (the one dragSelfView reached by real input)
    // over a PLAYING synthetic stream, focused by a REAL arrow key; the painted ring is read back from a capture of the page.
    const ring = await measureSelfRing({ wc: host.webContents, size });
    report.measurements.selfRing = ring;
    check(selfRingCheck, selfRingOk(ring), ring);
  } finally { host.destroy(); }
}

/** The video sentinel: unlike --color-text (near white / near black) and --color-raised, with three distinct channels so a byte-order slip cannot pass. */
const ringSentinel = [200, 60, 160];

/**
 * The self view's focus ring painted (MSGR-11.282-DESKTOP nit 5). A 64x64 canvas filled with the sentinel colour is the self view's stream
 * (canvas.captureStream, repainted every frame so frames keep flowing), the tile is un-hidden as showSelf() does and placed at left 0 / top 0, focused by a
 * real ArrowLeft (so :focus-visible matches), and capturePage reads the pixels: two on the ring (1 px in from the left and top edges) and a control pixel
 * well inside it that must be the video. Every wait is on the page's own state, bounded and named.
 */
export async function measureSelfRing({ wc, size }) {
  const hrun = (code, name) => Promise.race([wc.executeJavaScript(code), new Promise((_r, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), 10000).unref())]);
  const huntil = (expr, name) => hrun(`new Promise((resolve) => { const tick = () => ((${expr}) ? resolve(true) : requestAnimationFrame(tick)); tick(); })`, name);
  const frames = (name) => hrun('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))', name);
  await hrun(`(async () => {
    const tile = document.getElementById('self-tile'), video = document.getElementById('self-view');
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
    const ctx = canvas.getContext('2d'), sentinel = 'rgb(${ringSentinel.join(', ')})';
    const paint = () => { ctx.fillStyle = sentinel; ctx.fillRect(0, 0, 64, 64); window.__ringFrame = requestAnimationFrame(paint); };
    paint();
    video.srcObject = canvas.captureStream(30);
    tile.hidden = false; tile.style.right = 'auto'; tile.style.bottom = 'auto'; tile.style.left = '0px'; tile.style.top = '0px';
    await video.play();
    return true; })()`, 'self ring: the synthetic stream plays');
  await huntil(`(() => { const v = document.getElementById('self-view'); return v.readyState >= 2 && v.videoWidth > 0 && !v.paused; })()`, 'self ring: a video frame is ready');
  await hrun('(() => { document.getElementById("self-tile").focus(); window.__keys = 0; return true; })()', 'self ring: tile focused');
  wc.focus();
  const seen = await hrun('window.__keys || 0', 'self ring: keys before');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Left' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Left' });
  await huntil(`(window.__keys || 0) > ${seen}`, 'self ring: the real ArrowLeft was delivered');
  await frames('self ring: ring painted');
  const page = await hrun(`(() => {
    const tile = document.getElementById('self-tile'), r = tile.getBoundingClientRect(), after = getComputedStyle(tile, '::after');
    const probe = document.createElement('div'); probe.style.cssText = 'position:fixed;visibility:hidden;color:var(--color-text)'; document.body.append(probe);
    const color = getComputedStyle(probe).color; probe.remove();
    cancelAnimationFrame(window.__ringFrame);
    return { tile: { x: r.left, y: r.top, width: r.width, height: r.height }, focusVisible: tile.matches(':focus-visible'), color, width: parseFloat(after.borderTopWidth) }; })()`, 'self ring: measure');
  const rgb = (css) => (/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(css) ?? []).slice(1, 4).map(Number);
  const rect = { x: 0, y: 0, width: Math.min(size.width, Math.ceil(page.tile.width) + 8), height: Math.min(size.height, Math.ceil(page.tile.height) + 8) };
  // The capture is BGRA on every platform Electron runs on (test/layout/shots-dot.mjs); the control sample is the proof of the order.
  const bitmap = (await wc.capturePage(rect)).toBitmap(), scale = Math.sqrt(bitmap.length / 4 / (rect.width * rect.height)), stride = Math.round(rect.width * scale);
  const at = (x, y) => { const o = (Math.floor(y * scale) * stride + Math.floor(x * scale)) * 4; return [bitmap[o + 2], bitmap[o + 1], bitmap[o]]; };
  const mid = { x: page.tile.x + page.tile.width / 2, y: page.tile.y + page.tile.height / 2 };
  return { page: size, scale, tile: page.tile, focusVisible: page.focusVisible, ring: rgb(page.color), width: page.width, sentinel: [...ringSentinel],
    samples: { left: at(page.tile.x + 1, mid.y), top: at(mid.x, page.tile.y + 1), control: at(page.tile.x + 10, mid.y) } };
}

/**
 * REAL pointer and key input into a call media host page `wc` (a window or the production WebContentsView) whose viewport is `size`:
 * the self view dragged to every corner and past the edges, then two arrow-key nudges, its rectangle measured after each move.
 * `reveal` un-hides the tile (what showSelf() does once a camera track is attached); the launcher passes false with a live camera.
 * Every wait is on the page's own event counters, bounded and named.
 */
export async function dragSelfView({ wc: hwc, size, reveal }) {
  {
    const hrun = (code, name) => Promise.race([hwc.executeJavaScript(code), new Promise((_r, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), 10000).unref())]);
    const huntil = (expr, name) => hrun(`new Promise((resolve) => { const tick = () => ((${expr}) ? resolve(true) : requestAnimationFrame(tick)); tick(); })`, name);
    await huntil(`document.readyState === 'complete' && innerWidth === ${size.width} && innerHeight === ${size.height}`, 'self view: host page at the area size');
    await hrun(`(() => { const tile = document.getElementById('self-tile'); if (${reveal === true}) tile.hidden = false; window.__moves = 0; window.__downs = 0;
      tile.addEventListener('pointerdown', () => { window.__downs++; });
      tile.addEventListener('pointermove', () => { window.__moves++; }); tile.addEventListener('keydown', () => { window.__keys = (window.__keys || 0) + 1; }); tile.focus(); return true; })()`, 'self view: tile ready');
    await huntil('document.getElementById("self-tile").getBoundingClientRect().width > 0', 'self view: tile laid out');
    const tileRect = () => hrun(`(() => { const r = document.getElementById('self-tile').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; })()`, 'self view: rect');
    hwc.focus();
    const start = await tileRect();
    const centre = { x: Math.round(start.x + start.width / 2), y: Math.round(start.y + start.height / 2) };
    const stops = [];
    hwc.sendInputEvent({ type: 'mouseDown', x: centre.x, y: centre.y, button: 'left', clickCount: 1, modifiers: ['leftButtonDown'] });
    await huntil('window.__downs > 0', `self view: pointerdown delivered at ${centre.x},${centre.y} of ${size.width}x${size.height} (tile ${Math.round(start.x)},${Math.round(start.y)} ${Math.round(start.width)}x${Math.round(start.height)})`);
    const grab = { dx: centre.x - start.x, dy: centre.y - start.y };
    const moveTo = async (name, x, y) => {
      const before = await hrun('window.__moves', `self view ${name}: moves before`);
      hwc.sendInputEvent({ type: 'mouseMove', x, y, button: 'left', modifiers: ['leftButtonDown'] });
      await huntil(`window.__moves > ${before}`, `self view ${name}: pointermove delivered`);
      stops.push({ name, rect: await tileRect() });
    };
    // Pointer targets that put the grabbed point where it would put each corner; "past" drives the pointer beyond the page edges.
    await moveTo('top-left', grab.dx, grab.dy);
    await moveTo('top-right', size.width - (start.width - grab.dx), grab.dy);
    await moveTo('bottom-right', size.width - (start.width - grab.dx), size.height - (start.height - grab.dy));
    await moveTo('bottom-left', grab.dx, size.height - (start.height - grab.dy));
    await moveTo('past-top-left', -40, -40);
    await moveTo('past-bottom-right', size.width + 40, size.height + 40);
    hwc.sendInputEvent({ type: 'mouseUp', x: size.width - 1, y: size.height - 1, button: 'left', clickCount: 1 });
    // Real arrow keys from the page's corner: one nudge left and one nudge up.
    const nudge = 16;
    await hrun('(() => { document.getElementById("self-tile").focus(); window.__keys = 0; return true; })()', 'self view: tile focused');
    const before = await tileRect();
    for (const keyCode of ['Left', 'Up']) {
      const seen = await hrun('window.__keys || 0', 'self view: keys before');
      hwc.sendInputEvent({ type: 'keyDown', keyCode }); hwc.sendInputEvent({ type: 'keyUp', keyCode });
      await huntil(`(window.__keys || 0) > ${seen}`, `self view: ${keyCode} delivered`);
    }
    const after = await tileRect();
    return { page: size, start, stops, keys: { before, after, nudge } };
  }
}
