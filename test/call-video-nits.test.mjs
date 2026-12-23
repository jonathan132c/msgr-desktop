// MSGR-11.282-DESKTOP (review nits of MSGR-15.10-DESKTOP's video call), over the PRODUCTION main module, scripts and stylesheets:
//  N1 the native video view can no longer overlay the workspace's image viewer: since MSGR-15.11 it is parented to the CALL's own window only
//     (call-compose.ts: window: () => windows?.current()). Addressed by a source note plus pins, no code change.
//  N2 the square opaque view no longer paints over the rounded corners: layout() sets View.setBorderRadius(callTileRadius x zoom).
//  N3 the camera chooser never opens an empty list: a refused / empty listing stays closed and says why once, with the existing cameraNote copy.
//  N4 the camera chooser is single-flight: one calls.allow (one OS consent) per listing, aria-busy while it runs, cancelled when the call leaves media.
//     (N3 / N4 are in BOTH call.js and call-window.js: MSGR-15.11 copied openCameras into the call window.)
//  N5 the self view's focus ring is a named width (--call-focus-ring = --ws-focus-ring) drawn INSIDE the tile, so the page edge never clips it.
//     The painted ring is MEASURED in Electron by test/layout/call-video.mjs selfRingCheck and re-derived by test/workspace-layout.test.mjs (N5e / N5f).
//  N6 .call-video-area's max-height is the named gap --call-video-max-height (main's maxVideoHeight).
// The node DOM does no layout and capturePage cannot see a child view's composite: the rounded corner (N2) and the view's parent (N1) are proven at the
// recorded native call, not as pixels. Pre-fix red run retained as fixtures/calls/retained/msgr-11-282-prefix-red.log
// (fixtures/calls/prefix-red-msgr-11-282.mjs <base>). Every wait is bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadCallUi } from './fixtures/calls/call-ui.mjs';
import { loadCallWindowUi } from './fixtures/calls/call-window-ui.mjs';
import { within } from './fixtures/settings/settings-ui.mjs';
import { loadCascade, norm, resolve } from './fixtures/tokens/css-cascade.mjs';

const root = new URL('../', import.meta.url);
// A NAMESPACE import: a missing new export (callTileRadius) is an undefined value that fails an assertion, never a link-time SyntaxError.
const mod = await import('../dist/main/call-media-electron.js');
const source = (path) => readFile(new URL(path, root), 'utf8');
const cascade = await loadCascade(root);
const cameraNote = { denied: 'Camera access is off. Allow it in your system settings; the call goes on.', unavailable: 'Camera unavailable; the call goes on.',
  protected: 'Camera stopped while this window was hidden or locked.' };
const refOf = (n) => String(n).repeat(32);
const deferred = () => { const d = {}; d.promise = new Promise((resolveIt, rejectIt) => { d.resolve = resolveIt; d.reject = rejectIt; }); return d; };
/** Waits (bounded, named) for a condition the page itself will make true. */
const until = (condition, name) => within((async () => { while (!condition()) await new Promise((r) => setImmediate(r)); })(), name);

// ---------------------------------------------------------------------------------------------------------------------------------
// Nits 1 and 2: the production host over a fake Electron runtime that records every native call in ONE ordered log.
function fakeWindow(name, ops) {
  const w = { zoom: 1, isDestroyed: () => false, getContentSize: () => [1000, 800], webContents: { getZoomFactor: () => w.zoom },
    contentView: { addChildView: () => { ops.push([`${name}.addChildView`]); }, removeChildView: () => { ops.push([`${name}.removeChildView`]); } } };
  return w;
}
function harness({ radius = true, current = 'call' } = {}) {
  const ops = [], callWin = fakeWindow('callWin', ops), workspaceWin = fakeWindow('workspaceWin', ops);
  const entry = new URL('../dist/renderer/call-media.html', import.meta.url).href;
  const contents = { setWindowOpenHandler() {}, on() {}, once() {}, getURL: () => entry, isDestroyed: () => false, isCrashed: () => false, setAudioMuted() {},
    forcefullyCrashRenderer() {}, close() {}, mainFrame: { url: entry, postMessage() {} }, loadURL: () => new Promise(() => undefined) };
  const view = { webContents: contents, setBounds: (b) => { ops.push(['setBounds', b]); }, setVisible: (v) => { ops.push(['setVisible', v]); } };
  if (radius) view.setBorderRadius = (r) => { ops.push(['setBorderRadius', r]); };
  const port = { postMessage() {}, on() {}, start() {}, close() {} };
  const session = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDisplayMediaRequestHandler() {}, webRequest: { onBeforeRequest() {} } };
  const runtime = { BrowserWindow: function BrowserWindow() { throw new Error('a video call hosts a view, never a window'); }, WebContentsView: function WebContentsView() { return view; },
    MessageChannelMain: function MessageChannelMain() { return { port1: port, port2: { close() {} } }; }, session: { fromPartition: () => session } };
  const state = { window: current === 'call' ? callWin : current === 'workspace' ? workspaceWin : null };
  const leg = mod.createElectronCallMedia(runtime, { window: () => state.window, allowed: () => true })({ state() {} }, true);
  const area = { x: 20, y: 30, width: 320, height: 240 };
  return { ops, callWin, workspaceWin, leg, area, state, finish: () => { try { leg.stop(); } catch { /* already gone */ } } };
}
const names = (ops, name) => ops.filter((op) => op[0] === name);

test('MSGR-11.282 N1a the media host names the CALL window and carries the nit 1 note (the stale "current main window" text is gone)', async () => {
  const src = await source('src/main/call-media-electron.ts');
  assert.ok(src.includes('MSGR-11.282-DESKTOP nit 1'), 'the nit 1 note sits where the view is attached');
  assert.ok(!/attached to the CURRENT main window/.test(src), 'the header no longer says the view is attached to the main window');
  assert.match(src, /call-window\.ts/, 'the header names the call window controller whose current() / mayReveal() feed it');
});

test('MSGR-11.282 N1b regression guard: the view is added to the CALL window only; with no call window nothing is attached and nothing is shown', () => {
  const h = harness();
  try {
    h.leg.videoArea(h.area);
    assert.equal(names(h.ops, 'callWin.addChildView').length, 1);
    assert.equal(names(h.ops, 'workspaceWin.addChildView').length, 0, 'the workspace window (its #viewer, details panel and whiteout) never parents the view');
  } finally { h.finish(); }
  const none = harness({ current: null });
  try {
    none.leg.videoArea(none.area);
    assert.deepEqual(none.ops.filter((op) => /addChildView/.test(op[0]) || (op[0] === 'setVisible' && op[1] === true)), [], 'no window: nothing attached, nothing shown');
  } finally { none.finish(); }
});

test('MSGR-11.282 N1c regression guard: call-compose wires the media host to the call window, never to the workspace window port', async () => {
  const src = await source('src/main/call-compose.ts');
  const host = src.slice(src.indexOf('createElectronCallMedia('), src.indexOf('createElectronCallMedia(') + 400);
  assert.match(host, /window:\s*\(\)\s*=>\s*windows\?\.current\(\)/);
  assert.ok(!/ports\.window/.test(host), 'the media host never takes the workspace window port');
});

test('MSGR-11.282 N2a the view is rounded to the call area radius BEFORE it is first shown', () => {
  const h = harness();
  try {
    h.leg.videoArea(h.area);
    assert.equal(mod.callTileRadius, 24);
    const log = h.ops.map((op) => op.join(':'));
    const radius = log.indexOf('setBorderRadius:24'), shown = log.indexOf('setVisible:true');
    assert.ok(shown >= 0, 'the view was shown');
    assert.ok(radius >= 0 && radius < shown, `setBorderRadius(24) precedes setVisible(true): ${log.join(' | ')}`);
  } finally { h.finish(); }
});

test('MSGR-11.282 N2b the radius follows the zoom and is not re-sent while it is unchanged', () => {
  const h = harness();
  try {
    h.leg.videoArea(h.area); h.leg.videoArea(h.area);
    assert.deepEqual(names(h.ops, 'setBorderRadius').map((op) => op[1]), [24], 'two polls at zoom 1: one native call');
    h.callWin.zoom = 1.25;
    h.leg.videoArea(h.area); h.leg.videoArea(h.area);
    assert.deepEqual(names(h.ops, 'setBorderRadius').map((op) => op[1]), [24, 30], 'a zoom change re-applies 24 x 1.25 once');
  } finally { h.finish(); }
});

test('MSGR-11.282 N2c main\'s radius is the resolved call-window.css --cw-tile-radius of the .cw-video-area it covers', () => {
  const token = cascade.contexts[0].vars['--cw-tile-radius'];
  const m = /^([\d.]+)rem$/.exec(norm(token ?? ''));
  assert.ok(m, `--cw-tile-radius is a rem length: ${token}`);
  assert.equal(mod.callTileRadius, Number(m[1]) * 16);
});

test('MSGR-11.282 N2d regression guard: an Electron whose view lacks setBorderRadius still gets its bounds and is shown, with nothing thrown', () => {
  const h = harness({ radius: false });
  try {
    h.leg.videoArea(h.area);
    assert.equal(names(h.ops, 'setBounds').length, 1);
    assert.equal(names(h.ops, 'setVisible').filter((op) => op[1] === true).length, 1);
  } finally { h.finish(); }
});

test('MSGR-11.282 N2e the reason the corners are cut is recorded at .call-video-area', async () => {
  const css = await source('src/renderer/call.css');
  assert.ok(css.includes('MSGR-11.282-DESKTOP nit 2'));
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Nits 3 and 4: the camera chooser of BOTH pages, over the shipped markup and preloads, its bridge answered by a scripted fake.
const status = (over = {}) => ({ schemaVersion: 1, state: 'in-call', reason: '', peerRef: '', incoming: false, muted: false, revision: 7, video: true, camera: 'on',
  remoteVideo: true, cameraRef: refOf(2), window: 'none', withheld: false, withheldNote: '', ...over });
function bridge({ allow = 'ok', cameraState = 'ready', cameras = 2, found = true, devices = 'ok' } = {}) {
  const st = { status: status(), allows: [], devices: 0 };
  st.invoke = async (channel, payload) => {
    switch (channel) {
      case 'call.status': return st.status;
      case 'call.peer': return { schemaVersion: 1, found: true, state: 'none', revision: 1, name: 'Mara Okafor', width: 0, height: 0, rgba: '' };
      case 'call.videoArea': return { schemaVersion: 1, done: true };
      case 'calls.allow': {
        if (allow === 'refuse') throw new Error('capability refused');
        if (allow === 'defer') { const d = deferred(); st.allows.push(d); return d.promise; }
        return { schemaVersion: 1, done: true };
      }
      case 'calls.devices': st.devices++; if (devices === 'throw') throw new Error('capability refused'); return { schemaVersion: 1, cameraState, cameras };
      case 'calls.device': return { schemaVersion: 1, found, ref: found ? refOf(payload.index + 1) : '', label: found ? `Camera ${'AB'[payload.index]}` : '' };
      default: throw new Error(`unexpected ${channel}`);
    }
  };
  return st;
}
const pages = { window: loadCallWindowUi, card: loadCallUi };
async function open(kind, options) {
  const b = bridge(options), u = await pages[kind]({ invoke: b.invoke });
  return { b, u, kind, choose: u.by('call-camera-choose'), list: u.by('call-cameras'), live: u.by('call-live'), note: kind === 'window' ? u.by('call-note') : null,
    count: (channel) => u.calls.filter((c) => c.channel === channel).length };
}
const closed = (p) => ({ listHidden: p.list.hidden, expanded: p.choose.getAttribute('aria-expanded'), live: p.live.textContent, focusOnChoose: p.u.dom.document.activeElement === p.choose,
  busy: p.choose.getAttribute('aria-busy') });

/** A trusted Choose camera press from a focused button, the way a user makes it. */
async function press(p) { p.choose.focus(); await p.u.click(p.choose); }
async function refusedCase(kind, options, copy) {
  const p = await open(kind, options);
  await press(p);
  const s = closed(p);
  assert.deepEqual(s, { listHidden: true, expanded: 'false', live: copy, focusOnChoose: true, busy: null }, `${kind} ${JSON.stringify(options)}`);
  if (p.note) assert.equal(p.note.textContent, copy, 'the call window also writes it into its #call-note slot');
}

test('MSGR-11.282 N3a call window: a refused consent leaves the list closed, focus on Choose camera, and says why once (denied / protected / unasked)', async () => {
  await refusedCase('window', { allow: 'refuse', cameraState: 'denied', cameras: 0 }, cameraNote.denied);
  await refusedCase('window', { allow: 'refuse', cameraState: 'protected', cameras: 0 }, cameraNote.protected);
  await refusedCase('window', { allow: 'refuse', cameraState: 'unasked', cameras: 0 }, cameraNote.unavailable);
});

test('MSGR-11.282 N3b call window: an empty listing (ready with 0 cameras, every row found:false, calls.devices throwing) stays closed and says "unavailable"', async () => {
  await refusedCase('window', { cameraState: 'ready', cameras: 0 }, cameraNote.unavailable);
  await refusedCase('window', { cameraState: 'ready', cameras: 2, found: false }, cameraNote.unavailable);
  await refusedCase('window', { devices: 'throw' }, cameraNote.unavailable);
});

test('MSGR-11.282 N3c call card: the same closed outcomes (refused consent, no cameras)', async () => {
  await refusedCase('card', { allow: 'refuse', cameraState: 'denied', cameras: 0 }, cameraNote.denied);
  await refusedCase('card', { cameraState: 'ready', cameras: 0 }, cameraNote.unavailable);
  await refusedCase('card', { cameraState: 'ready', cameras: 2, found: false }, cameraNote.unavailable);
});

test('MSGR-11.282 N3d regression guard: with two cameras both pages still open two options, aria-expanded true and focus inside the list', async () => {
  for (const kind of ['window', 'card']) {
    const p = await open(kind, { cameraState: 'ready', cameras: 2 });
    await press(p);
    assert.equal(p.list.hidden, false, kind);
    assert.equal(p.choose.getAttribute('aria-expanded'), 'true', kind);
    assert.deepEqual(p.list.children.map((o) => o.textContent), ['Camera A', 'Camera B'], kind);
    assert.ok(p.list.children.includes(p.u.dom.document.activeElement), `${kind}: focus moved into the list`);
    assert.equal(p.choose.getAttribute('aria-busy'), null, `${kind}: not busy once opened`);
  }
});

async function singleFlight(kind) {
  const p = await open(kind, { allow: 'defer', cameraState: 'ready', cameras: 2 });
  p.choose.focus();
  await p.u.click(p.choose, { settle: false });
  await p.u.click(p.choose, { settle: false });
  assert.equal(p.count('calls.allow'), 1, `${kind}: ONE calls.allow (one OS consent) for two trusted clicks in flight`);
  assert.equal(p.choose.getAttribute('aria-busy'), 'true', `${kind}: busy while the listing runs`);
  p.b.allows[0].resolve({ schemaVersion: 1, done: true });
  await p.u.idle('the listing settled');
  assert.equal(p.count('calls.allow'), 1, `${kind}: still ONE calls.allow`);
  assert.equal(p.b.devices, 1, `${kind}: ONE calls.devices`);
  assert.equal(p.choose.getAttribute('aria-busy'), null, `${kind}: busy removed once settled`);
  assert.equal(p.list.hidden, false, `${kind}: the list opened`);
}
test('MSGR-11.282 N4a call window: two trusted clicks while the consent is pending start ONE listing, marked aria-busy until it settles', () => singleFlight('window'));
test('MSGR-11.282 N4b call card: two trusted clicks while the consent is pending start ONE listing, marked aria-busy until it settles', () => singleFlight('card'));

test('MSGR-11.282 N4c call window: a call that leaves media while the listing is pending never has its list opened by the late answer', async () => {
  const p = await open('window', { allow: 'defer', cameraState: 'ready', cameras: 2 });
  p.choose.focus();
  await p.u.click(p.choose, { settle: false });
  assert.equal(p.choose.getAttribute('aria-busy'), 'true');
  p.b.status = status({ state: 'ended', reason: 'hangup', revision: 8, video: true, camera: 'off' });
  await p.u.tick('the poll that sees the call end', { settle: false });
  await until(() => p.choose.hidden === true, 'render() hid the camera controls (the call left media)');
  p.b.allows[0].resolve({ schemaVersion: 1, done: true });
  await p.u.idle('the late listing settled');
  assert.deepEqual([p.list.hidden, p.choose.getAttribute('aria-expanded'), p.choose.getAttribute('aria-busy')], [true, 'false', null]);
});

test('MSGR-11.282 N4d regression guard: after the flight, a click on the open list\'s Choose camera closes it as before, on both pages', async () => {
  for (const kind of ['window', 'card']) {
    const p = await open(kind, { cameraState: 'ready', cameras: 2 });
    await press(p);
    assert.equal(p.list.hidden, false, kind);
    await p.u.click(p.choose);
    assert.deepEqual([p.list.hidden, p.choose.getAttribute('aria-expanded')], [true, 'false'], kind);
    await p.u.click(p.choose);
    assert.equal(p.list.hidden, false, `${kind}: it opens again`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Nits 5 and 6: the stylesheet, resolved through the production cascade.
const ringRule = '.call-self:focus-visible::after';
const px = (value) => (/^([\d.]+)rem$/.test(value ?? '') ? Number(value.replace('rem', '')) * 16 : Number.NaN);

test('MSGR-11.282 N5a the focus ring is a border of the width --call-focus-ring in --color-text, in every theme', () => {
  const hit = cascade.declared('call.css', ringRule, 'border');
  assert.ok(hit, `${ringRule} declares the ring`);
  assert.match(hit.value, /var\(--call-focus-ring\)/, 'the width is the named property, not a literal');
  for (const ctx of cascade.contexts) {
    const text = norm(resolve(ctx.vars['--color-text'] ?? '', ctx.vars));
    assert.equal(cascade.computed('call.css', ringRule, 'border', ctx), `2px solid ${text}`, ctx.name);
  }
});

test('MSGR-11.282 N5b --call-focus-ring equals the workspace\'s --ws-focus-ring (the media host loads only tokens.css and call.css)', () => {
  const vars = cascade.contexts[0].vars;
  assert.ok(vars['--call-focus-ring'], '--call-focus-ring is declared');
  assert.equal(norm(vars['--call-focus-ring'] ?? ''), norm(vars['--ws-focus-ring'] ?? 'missing'));
});

test('MSGR-11.282 N5c the ring lies inside the tile: ::after is absolutely positioned at inset 0 and no positive outline-offset remains', () => {
  assert.equal(cascade.declared('call.css', ringRule, 'position')?.value, 'absolute');
  assert.equal(cascade.declared('call.css', ringRule, 'inset')?.value, '0');
  assert.equal(cascade.declared('call.css', '.call-self:focus-visible', 'outline')?.value, 'none');
  const offset = cascade.declared('call.css', '.call-self:focus-visible', 'outline-offset');
  assert.ok(offset === null || !(parseFloat(offset.value) > 0), 'no outward outline offset');
});

test('MSGR-11.282 N6a the max-height is the named gap --call-video-max-height, with its source recorded, and the rule uses it', async () => {
  const css = await source('src/renderer/call.css');
  assert.match(css, /--call-video-max-height:\s*22\.5rem;\s*\/\*[^*]*maxVideoHeight/);
  assert.equal(cascade.declared('call.css', '.call-video-area', 'max-height')?.value, 'var(--call-video-max-height)');
});

test('MSGR-11.282 N6b --call-video-max-height is main\'s maxVideoHeight (22.5 x 16 = 360 px)', () => {
  const value = norm(cascade.contexts[0].vars['--call-video-max-height'] ?? '');
  assert.equal(px(value), mod.maxVideoHeight);
});

test('MSGR-11.282 N6c regression guard: the video area\'s resolved max-height is still 22.5rem', () => {
  for (const ctx of cascade.contexts) assert.equal(cascade.computed('call.css', '.call-video-area', 'max-height', ctx), '22.5rem', ctx.name);
});
