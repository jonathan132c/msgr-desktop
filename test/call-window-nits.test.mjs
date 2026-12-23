// MSGR-11.285-DESKTOP (review nits of MSGR-15.11): five nits on the call's own window, each through the PRODUCTION path.
//   N1  call-window-electron.ts: the screen-lock binding runs before the FIRST window's policy, so a call placed on an already locked screen starts protected.
//   N2  the REQUIRED `protectable` dep: a required shield is "held" only where setContentProtection can work (not Linux); missing / throwing / non-true = not protectable.
//   N3  call-compose.ts shielded(): DECLINED (a memo or timer fails OPEN); the decline is a source comment, and no memo exists (one ask per poll).
//   N4  Leave is the design's icon-only "Leave call" (iPadCall.dc.html:67); an ended call keeps the visible Close.
//   N5  an off camera fills with the accent fade (iPadCall.dc.html:95/:107/:112), beside its slash.
// Pre-fix red run retained as fixtures/calls/retained/msgr-11-285-prefix-red.log (fixtures/calls/prefix-red-msgr-11-285.mjs <base>). A real
// macOS / Windows lock screen and a real Linux window (setContentProtection doing nothing) are attended observations (docs/manual-tests.md MSGR-15.11).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElectronCallWindows } from '../dist/main/call-window-electron.js';
import { createCallWindows } from '../dist/main/call-window.js';
import { callBoundary } from '../dist/main/call-boundary.js';
import { callFixture, rowRef } from './fixtures/calls/state.mjs';
import { loadCallWindowUi } from './fixtures/calls/call-window-ui.mjs';
import { loadCascade, norm, resolve } from './fixtures/tokens/css-cascade.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

/** The part of electron the factory touches: an ordered setContentProtection / show log, and a powerMonitor whose idle state is set and whose handlers can be fired. */
function fakeElectron({ idle = 'active', throwOn = false } = {}) {
  const log = [], made = [], handlers = {};
  class BrowserWindow {
    constructor() {
      this.destroyed = false; this.visible = false; this.minimized = false; this.handlers = {};
      this.webContents = { setWindowOpenHandler() {}, on() {}, loadURL: () => Promise.resolve() };
      made.push(this);
    }
    setContentProtection(on) { log.push(`protect:${on}`); if (throwOn && on) throw new Error('refused'); }
    show() { log.push('show'); this.visible = true; for (const fn of this.handlers.show ?? []) fn(); }
    isVisible() { return this.visible; }
    isMinimized() { return this.minimized; }
    isDestroyed() { return this.destroyed; }
    on(event, fn) { (this.handlers[event] ??= []).push(fn); }
    once(event, fn) { this.on(event, fn); }
    close() { this.destroyed = true; }
    destroy() { this.destroyed = true; }
  }
  const powerMonitor = { getSystemIdleState: () => idle, on: (event, fn) => { (handlers[event] ??= []).push(fn); } };
  return { runtime: { BrowserWindow, powerMonitor }, log, made, fire: (event) => { for (const fn of handlers[event] ?? []) fn(); } };
}
/** Open ONE call window over the fake runtime; `deps` overrides the defaults (a Linux computer: protectable false). */
function open({ idle, shielded = () => false, ...deps } = {}) {
  const e = fakeElectron({ idle }), counts = { protects: 0 };
  const callDeps = { linked: () => true, protectCamera: () => { counts.protects++; }, shielded, protectable: () => true, certified: () => true, appLock: { locked: () => false, subscribe() {}, bindWindow() {} }, ...deps }; // MSGR-16.3: certified (the REQUIRED MSGR-12.2 dep) defaults to allowing
  const create = createElectronCallWindows(e.runtime, callDeps);
  return { ...e, counts, create, handle: create(() => {}) };
}

// ---- N1: a call placed on an already locked screen ----
test('MSGR-11.285 N1a the FIRST call window on an already locked screen may not reveal video, and its camera is stopped by that lock', () => {
  const f = open({ idle: 'locked' });
  assert.equal(f.handle.mayReveal(), false, 'the policy started locked');
  assert.ok(f.counts.protects >= 1, 'showing the window while locked stopped the camera');
});

test('MSGR-11.285 N1b unlock-screen lets the window reveal, lock-screen protects it again and stops the camera', () => {
  const f = open({ idle: 'locked' });
  f.fire('unlock-screen');
  assert.equal(f.handle.mayReveal(), true);
  const before = f.counts.protects;
  f.fire('lock-screen');
  assert.equal(f.handle.mayReveal(), false);
  assert.ok(f.counts.protects > before, 'a lock arriving mid-call stops the camera');
});

test('MSGR-11.285 N1c an unlocked start reveals and stops no camera', () => {
  const f = open({ idle: 'active' });
  assert.equal(f.handle.mayReveal(), true);
  assert.equal(f.counts.protects, 0);
});

test('MSGR-11.285 N1d a second window created while the screen is locked stays protected', () => {
  const f = open({ idle: 'active' });
  f.fire('lock-screen');
  const second = f.create(() => {});
  assert.equal(second.mayReveal(), false);
  assert.equal(f.handle.mayReveal(), false);
});

// ---- N2: the shield counts as held only where this computer can block screenshots ----
test('MSGR-11.285 N2a a required shield on a computer that cannot block screenshots (Linux) keeps mayReveal false, though setContentProtection was still attempted', () => {
  const f = open({ shielded: () => true, protectable: () => false });
  assert.deepEqual(f.log, ['protect:true', 'show']);
  assert.equal(f.handle.mayReveal(), false);
});

test('MSGR-11.285 N2b on Linux a peer with NO requirement still reveals', () => {
  const f = open({ shielded: () => false, protectable: () => false });
  assert.deepEqual(f.log, ['protect:true', 'show'], 'MSGR-16.3: the floor, on whatever the peer requires');
  assert.equal(f.handle.mayReveal(), true);
});

test('MSGR-11.285 N2c fail closed: a protectable that throws, or a missing one, reads as not protectable', () => {
  const throwing = open({ shielded: () => true, protectable: () => { throw new Error('unreadable'); } });
  assert.equal(throwing.handle.mayReveal(), false);
  const missing = open({ shielded: () => true, protectable: undefined });
  assert.equal(missing.handle.mayReveal(), false);
  const odd = open({ shielded: () => true, protectable: () => 'yes' });
  assert.equal(odd.handle.mayReveal(), false, 'only true counts');
});

test('MSGR-11.285 N2d macOS / Windows (protectable true) is unchanged: a held protection reveals, a refused one does not', () => {
  assert.equal(open({ shielded: () => true, protectable: () => true }).handle.mayReveal(), true);
  const refused = fakeElectron({ throwOn: true });
  const handle = createElectronCallWindows(refused.runtime, { linked: () => true, protectCamera() {}, shielded: () => true, protectable: () => true, certified: () => true, appLock: { locked: () => false, subscribe() {}, bindWindow() {} } })(() => {});
  assert.equal(handle.mayReveal(), false);
});

test('MSGR-11.285 N2e call-compose.ts wires protectable to screenshotProtectionAvailable(process.platform)', async () => {
  const source = await read('src/main/call-compose.ts');
  assert.match(source, /import \{ screenshotProtectionAvailable \} from '\.\/screenshot-protection\.js';/);
  assert.match(source, /protectable: \(\) => screenshotProtectionAvailable\(process\.platform\)/);
});

// The controller, the factory and the boundary together, a Linux computer: a peer's policy flip moves no call revision, the poll re-asks.
function polled({ protectable = () => true, shielded } = {}) {
  const f = callFixture(), e = fakeElectron(), state = { on: false, asked: 0 };
  const windows = createCallWindows({ call: f.call, focusMain() {},
    create: createElectronCallWindows(e.runtime, { linked: () => true, protectCamera() {}, protectable, certified: () => true, appLock: { locked: () => false, subscribe() {}, bindWindow() {} },
      shielded: shielded ? () => shielded(state) : () => { state.asked++; return state.on; } }) });
  return { f, e, state, windows, status: callBoundary(() => f.call, () => ({}), windows)['call.status'] };
}

test('MSGR-11.285 N2f on Linux a mid-call requirement flip, with NO call revision move, hides the video on the next poll and shows it again when the requirement ends', async () => {
  const p = polled({ protectable: () => false });
  assert.equal(await p.f.call.place(rowRef), true);
  assert.equal(p.windows.mayReveal(), true, 'no requirement yet');
  const revision = p.f.call.view().revision;
  p.state.on = true;
  p.status({});
  assert.equal(p.f.call.view().revision, revision, 'no call revision moved');
  assert.equal(p.windows.mayReveal(), false, 'the peer requires blocking and this computer cannot');
  p.state.on = false;
  p.status({});
  assert.equal(p.windows.mayReveal(), true, 'the requirement ended');
});

// ---- N3: DECLINED, the per-poll lookup stays ----
test('MSGR-11.285 N3a the decline is a source comment at call-compose.ts shielded, and the body is unchanged', async () => {
  const source = await read('src/main/call-compose.ts');
  assert.match(source, /MSGR-11\.285 nit 3, DECLINED \(per-poll lookup kept, fail-open memo refused\)/);
  assert.match(source, /fails OPEN/);
  assert.ok(source.includes('const shielded = (): boolean => { try { const m = ports.member(call.view().peerRef); return m === null || ports.redacted(m); } catch { return true; } };'));
});

test('MSGR-11.285 N3b no memo: shielded() is asked once per call.status poll, and a predicate that starts throwing protects on the very next poll', async () => {
  const p = polled({ protectable: () => false, shielded: (state) => { state.asked++; if (state.throws) throw new Error('unreadable'); return false; } });
  assert.equal(await p.f.call.place(rowRef), true);
  const before = p.state.asked;
  p.status({}); p.status({}); p.status({});
  assert.equal(p.state.asked - before, 3, 'one ask per poll');
  assert.deepEqual(p.e.log, ['protect:true', 'show'], 'MSGR-16.3: the floor was applied before the first show, and no poll adds a call');
  assert.equal(p.windows.mayReveal(), true);
  p.state.throws = true;
  p.status({});
  assert.deepEqual(p.e.log, ['protect:true', 'show']);
  assert.equal(p.windows.mayReveal(), false, 'a throw reads as required: on a computer that cannot protect, the video is withheld at once');
  assert.equal(p.windows.withheld(), true);
});

// ---- N4: Leave is icon-only "Leave call" ----
const leaveTag = '<button id="call-leave" class="cw-leave" type="button" aria-label="Leave call">';

test('MSGR-11.285 N4a the shipped markup is the design\'s icon-only Leave call: the rotated phone glyph (iPadCall.dc.html:67) and an empty text span', async () => {
  const html = await read('src/renderer/call-window.html');
  assert.ok(html.includes(leaveTag), 'accessible name Leave call');
  const button = html.slice(html.indexOf(leaveTag), html.indexOf('</button>', html.indexOf(leaveTag)));
  assert.match(button, /<svg class="cw-leave-glyph" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1\.8" stroke-linejoin="round" aria-hidden="true">/);
  assert.match(button, /<path transform="rotate\(135 12 12\)" d="M5 4h4l2 5-2\.5 1\.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z"\/>/);
  assert.match(button, /<span id="call-leave-text" class="cw-leave-text"><\/span>/, 'no visible text while live');
});

test('MSGR-11.285 N4b the production page names Leave "Leave call" with no visible text while live, "Decline" while ringing, and shows the text Close once ended', async () => {
  let current = { state: 'idle', reason: '', revision: 0, video: false, camera: 'off', cameraRef: '', muted: false }, revision = 0;
  const ui = await loadCallWindowUi({ invoke: async (channel) => (channel === 'call.status' ? current : channel === 'call.peer' ? { found: false } : {}) });
  const show = async (state, extra = {}) => { current = { ...current, state, reason: '', revision: ++revision, ...extra }; await ui.tick(`status ${state}`); return ui.shows(); };
  let s = await show('in-call');
  assert.deepEqual([s.leave, s.leaveText], ['Leave call', ''], 'live: named, no text');
  s = await show('ringing');
  assert.deepEqual([s.leave, s.leaveText], ['Decline', ''], 'ringing');
  s = await show('ended', { reason: 'hangup' });
  assert.deepEqual([s.leave, s.leaveText], ['Close', 'Close'], 'ended: the visible Close');
  s = await show('calling');
  assert.deepEqual([s.leave, s.leaveText], ['Leave call', ''], 'a new call is icon-only again');
});

test('MSGR-11.285 N4c the stylesheet shows the text only while ended (glyph hidden then) and keeps Leave 88 x 56', async () => {
  const { contexts, computed } = await loadCascade(root);
  assert.equal(contexts.length, 6);
  for (const ctx of contexts) {
    const at = (selector, prop) => computed('call-window.css', selector, prop, ctx);
    assert.equal(at('.cw-leave-text', 'display'), 'none', `${ctx.name}: hidden while live`);
    assert.equal(at('.call-window[data-state="ended"] .cw-leave-text', 'display'), 'inline', `${ctx.name}: shown when ended`);
    assert.equal(at('.call-window[data-state="ended"] .cw-leave-glyph', 'display'), 'none', `${ctx.name}: the glyph goes when ended`);
    assert.equal(at('.cw-leave', 'min-width'), '5.5rem', `${ctx.name}: 88 px`);
    assert.equal(at('.cw-leave', 'height'), '3.5rem', `${ctx.name}: 56 px`);
  }
});

// ---- N5: an off camera fills with the accent fade ----
const camOff = '.call-camera[data-camera="off"]';

test('MSGR-11.285 N5a an off camera computes the accent fade with on-accent ink in all six contexts', async () => {
  const { contexts, computed } = await loadCascade(root);
  const css = await read('src/renderer/call-window.css');
  assert.ok(css.indexOf(`${camOff} {`) > css.indexOf('.cw-button {'), 'declared after the resting rule, and (0,2,0) outranks .cw-button (0,1,0)');
  for (const ctx of contexts) {
    assert.equal(computed('call-window.css', camOff, 'background', ctx), norm(resolve('var(--color-accent-fade)', ctx.vars)), `${ctx.name}: fill`);
    assert.equal(computed('call-window.css', camOff, 'color', ctx), norm(resolve('var(--color-on-accent)', ctx.vars)), `${ctx.name}: ink`);
  }
});

test('MSGR-11.285 N5b the slash rule is byte-identical, the fill outranks .cw-button, and aria-pressed is not added to the camera', async () => {
  const css = await read('src/renderer/call-window.css'), html = await read('src/renderer/call-window.html');
  assert.ok(css.includes('.cw-button[aria-pressed="true"] .cw-slash, .call-camera[data-camera="off"] .cw-slash { opacity: 1; }'));
  assert.doesNotMatch(html.slice(html.indexOf('id="call-camera"'), html.indexOf('id="call-camera-choose"')), /aria-pressed/, 'the name swaps; the state is not said twice');
});

test('MSGR-11.285 N5c an on (or resting) camera stays on the neutral fade', async () => {
  const { contexts, computed, declared } = await loadCascade(root);
  assert.equal(declared('call-window.css', '.call-camera', 'background'), null, 'no rule paints the camera outside the off state');
  assert.equal(declared('call-window.css', '.call-camera[data-camera="on"]', 'background'), null);
  for (const ctx of contexts) assert.equal(computed('call-window.css', '.cw-button', 'background', ctx), norm(resolve('var(--color-neutral-fade)', ctx.vars)), ctx.name);
});

test('MSGR-11.285 N5d data-camera comes from the call status: off and on', async () => {
  let current = { state: 'in-call', reason: '', revision: 1, video: true, camera: 'off', cameraRef: '', muted: false }, revision = 1;
  const ui = await loadCallWindowUi({ invoke: async (channel) => (channel === 'call.status' ? current : channel === 'call.peer' ? { found: false } : {}) });
  const camera = async (value) => { current = { ...current, camera: value, revision: ++revision }; await ui.tick(`camera ${value}`); return [ui.by('call-camera').dataset.camera, ui.shows().camera]; };
  assert.deepEqual(await camera('off'), ['off', 'Turn camera on']);
  assert.deepEqual(await camera('on'), ['on', 'Turn camera off']);
});
