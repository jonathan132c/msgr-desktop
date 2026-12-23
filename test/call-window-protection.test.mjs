// MSGR-15.11-DESKTOP review round 2 (important thread): the call's own window shows the peer's video, name and picture, so it gets the
// screenshot shield the workspace window has. Through the production factory (dist/main/call-window-electron.js createElectronCallWindows)
// over a fake Electron runtime whose BrowserWindow records every setContentProtection / show in ONE ordered log, and through the production
// controller (dist/main/call-window.js) over the REAL call state machine for the re-evaluation on every call revision move. Red on ae69c5f
// (no setContentProtection call anywhere, no refresh, one focus predicate for calls.choose): every test but the second fails there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElectronCallWindows } from '../dist/main/call-window-electron.js';
import { createCallWindows } from '../dist/main/call-window.js';
import { callDevicesBoundary } from '../dist/main/call-devices-boundary.js';
import { callBoundary } from '../dist/main/call-boundary.js';
import { callFixture, rowRef } from './fixtures/calls/state.mjs';

/** The part of electron the factory touches; `throwOn` makes setContentProtection(true) throw (the OS refused it). */
function fakeElectron({ throwOn = false } = {}) {
  const log = [], made = [];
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
  const powerMonitor = { getSystemIdleState: () => 'active', on() {} };
  return { runtime: { BrowserWindow, powerMonitor }, log, made };
}
/** MSGR-16.2-DESKTOP: the REQUIRED app-lock dep; this stub is never locked and holds no listener. */
const noLock = { locked: () => false, subscribe() {}, bindWindow() {} };
// MSGR-16.3-DESKTOP: the flag is the FLOOR (on before the first show whatever the peer requires, never turned off) and a required peer's video also needs
// the REQUIRED `certified` dep (the MSGR-12.2 decision), so these MSGR-15.11 cases run over certified: () => true unless a case says otherwise.
const open = (shielded, options, certified = () => true) => {
  const e = fakeElectron(options);
  const create = createElectronCallWindows(e.runtime, { linked: () => true, protectCamera() {}, shielded, protectable: () => true, certified, appLock: noLock });
  return { ...e, handle: create(() => {}) };
};

test('MSGR-15.11 R2 a call with a screenshot-protected peer gets content protection BEFORE its window is first shown', () => {
  const f = open(() => true);
  assert.deepEqual(f.log, ['protect:true', 'show'], 'protection precedes the first show');
  assert.equal(f.handle.mayReveal(), true, 'a held, certified protection lets the video view show');
});

test('MSGR-15.11 R2 an unprotected peer\'s call window still gets the floor: the flag is on before the first show', () => {
  const f = open(() => false);
  assert.deepEqual(f.log, ['protect:true', 'show']);
  assert.equal(f.handle.mayReveal(), true);
});

test('MSGR-15.11 R2 fail closed: a predicate that throws protects; a protection the OS refuses keeps the video view hidden', () => {
  const doubt = open(() => { throw new Error('unreadable'); });
  assert.deepEqual(doubt.log, ['protect:true', 'show']);
  const refused = open(() => true, { throwOn: true });
  assert.equal(refused.handle.mayReveal(), false, 'the video may not show in a window that capture can read');
});

test('MSGR-15.11 R2 the requirement is re-evaluated, but the flag is a floor: a flip makes no setContentProtection call and never turns it off (MSGR-16.3)', () => {
  let on = false;
  const f = open(() => on);
  assert.equal(typeof f.handle.refresh, 'function');
  f.handle.refresh();
  assert.deepEqual(f.log, ['protect:true', 'show']);
  on = true; f.handle.refresh(); f.handle.refresh();
  on = false; f.handle.refresh();
  assert.deepEqual(f.log, ['protect:true', 'show'], 'no per-poll churn and never protect:false');
});

test('MSGR-15.11 R2 nit 1 calls.choose writes only while the WORKSPACE window is focused, never because the call window is (beside MSGR-11.257 N1)', async () => {
  const chosen = [], asked = [];
  const devices = { status: async () => ({ held: true }), choose: async (kind) => { chosen.push(kind); return { held: false }; },
    allow: async (kind) => { asked.push(kind); return 'ready'; }, device: async () => ({}) };
  const callWindowFocused = callDevicesBoundary(devices, () => true, () => false);
  assert.deepEqual(await callWindowFocused['calls.choose']({ kind: 'microphone', ref: 'a'.repeat(32) }), { held: true });
  assert.deepEqual(chosen, [], 'a background workspace renderer persists nothing while only the call window is focused');
  assert.deepEqual(await callWindowFocused['calls.allow']({ kind: 'camera' }), { schemaVersion: 1, state: 'ready' });
  assert.deepEqual(asked, ['camera'], 'calls.allow keeps the wider predicate (the call window asks for its camera)');
  const workspaceFocused = callDevicesBoundary(devices, () => true, () => true);
  await workspaceFocused['calls.choose']({ kind: 'microphone', ref: 'a'.repeat(32) });
  assert.deepEqual(chosen, ['microphone']);
});

test('MSGR-15.11 R2 nits 4-5 Mute and the camera show their off state with the design\'s slash strokes, never a check glyph', async () => {
  const html = await readFile(new URL('../src/renderer/call-window.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../src/renderer/call-window.css', import.meta.url), 'utf8');
  assert.match(html, /id="call-mute"[^]*?<path class="cw-slash" d="M4 4l16 16"\/><\/svg><\/button>/, 'iPadCall.dc.html:61 micSlash');
  assert.match(html, /id="call-camera"[^]*?<path class="cw-slash" d="M3 3l18 18"\/><\/svg><\/button>/, 'iPadCall.dc.html:62 camSlash');
  assert.doesNotMatch(css, /2713/, 'no check glyph beside a muted microphone');
  assert.match(css, /\.cw-slash \{ opacity: 0; \}/);
  assert.match(css, /\.cw-button\[aria-pressed="true"\] \.cw-slash, \.call-camera\[data-camera="off"\] \.cw-slash \{ opacity: 1; \}/);
});

test('MSGR-15.11 R2 the controller re-asks the window\'s protection on every call revision move', async () => {
  const f = callFixture(), refreshed = [];
  const windows = createCallWindows({ call: f.call, focusMain() {}, create: () => {
    const w = { destroyed: false };
    return { window: w, show() {}, isMinimized: () => false, isDestroyed: () => w.destroyed, destroy() { w.destroyed = true; }, mayReveal: () => true, withheld: () => false,
      refresh: () => refreshed.push(f.call.view().revision) };
  } });
  assert.equal(await f.call.place(rowRef), true);
  assert.equal(windows.word(), 'shown');
  const before = refreshed.length;
  assert.ok(before >= 1, 'asked once the window exists');
  const revision = f.call.view().revision;
  f.call.end();                                                  // live -> ended: the window stays (rule d) and is re-asked
  assert.notEqual(f.call.view().revision, revision);
  assert.equal(windows.word(), 'shown');
  assert.ok(refreshed.length > before, 'a revision move re-asks');
});

// Review round 2 (important): a peer's screenshotPolicy moves no call revision, so the shield is also re-asked on the renderers'
// ~1 s call.status poll (callBoundary -> windows.refresh()). Through the production factory, controller and boundary together.
const polled = (options) => {
  const f = callFixture(), e = fakeElectron(options), state = { on: false, certified: true };
  const windows = createCallWindows({ call: f.call, focusMain() {},
    create: createElectronCallWindows(e.runtime, { linked: () => true, protectCamera() {}, shielded: () => state.on, protectable: () => true, certified: () => state.certified, appLock: noLock }) });
  return { f, e, state, windows, status: callBoundary(() => f.call, () => ({}), windows)['call.status'] };
};

test('MSGR-15.11 R2b a mid-call policy flip with NO call revision move is applied on the next call.status poll (MSGR-16.3: the flag is already on; the video is withheld when uncertified)', async () => {
  const p = polled();
  p.state.certified = false;                                      // production: nothing certified
  assert.equal(await p.f.call.place(rowRef, { video: true }), true); // MSGR-11.289: a VIDEO call (the note says "Video is hidden"; a voice call answers withheld false, window-protection-nits.test.mjs N3)
  assert.deepEqual(p.e.log, ['protect:true', 'show'], 'the floor: protection precedes the first show even for an unprotected peer');
  assert.equal(p.status({}).withheld, false, 'an unprotected peer: nothing to withhold');
  const revision = p.f.call.view().revision;
  p.state.on = true;                                             // the peer's screenshotPolicy arrives; the call itself does not move
  const answer = p.status({});
  assert.equal(answer.window, 'shown');
  assert.equal(p.f.call.view().revision, revision, 'no call revision moved');
  assert.equal(answer.withheld, true, 'the poll re-derived it: required but uncertified'); assert.match(answer.withheldNote, /can't confirm screenshot blocking/);
  assert.deepEqual(p.e.log, ['protect:true', 'show'], 'no second setContentProtection call');
  p.state.on = false; p.windows.refresh();
  assert.deepEqual(p.e.log, ['protect:true', 'show'], 'refresh() alone re-asks too, and never turns the flag off');
  assert.equal(p.windows.withheld(), false);
});

test('MSGR-15.11 R2b a mid-call flip the OS refuses keeps the video view hidden once polled (fail closed)', async () => {
  const p = polled({ throwOn: true });
  assert.equal(await p.f.call.place(rowRef), true);
  assert.equal(p.windows.mayReveal(), true, 'nothing required yet');
  p.state.on = true;
  p.status({});
  assert.equal(p.windows.mayReveal(), false, 'a protection that cannot be applied hides the video');
});

test('MSGR-15.11 R2b a throwing window refresh still lets call.status answer; no call = no refresh', async () => {
  const f = callFixture(); let asked = 0;
  const windows = { open: () => true, show: () => true, chat: () => true, word: () => 'shown', withheld: () => false, refresh: () => { asked++; throw new Error('gone'); } };
  const answer = callBoundary(() => f.call, () => ({}), windows)['call.status']({});
  assert.equal(answer.window, 'shown');
  assert.equal(asked, 1);
  callBoundary(() => null, () => ({}), windows)['call.status']({});
  assert.equal(asked, 1, 'unlinked (no call service) asks nothing');
});

test('MSGR-16.2 AC1 every window: the app lock hides EVERY live call window\'s video through one subscription (the camera stops, the call goes on), restores on unlock, and a window made WHILE locked starts locked', () => {
  const e = fakeElectron(), subscribed = [], bound = []; let locked = false, cameras = 0;
  const appLock = { locked: () => locked, subscribe: (fn) => { subscribed.push(fn); }, bindWindow: (w) => { bound.push(w); } };
  const create = createElectronCallWindows(e.runtime, { linked: () => true, protectCamera() { cameras++; }, shielded: () => false, protectable: () => true, certified: () => true, appLock });
  const a = create(() => {}), b = create(() => {});
  assert.equal(subscribed.length, 1, 'ONE subscription for every window this process ever makes'); assert.deepEqual(bound, e.made, 'the shortcut is bound on each window');
  assert.equal(a.mayReveal(), true); assert.equal(b.mayReveal(), true); assert.equal(cameras, 0);
  locked = true; subscribed[0](true);
  assert.equal(a.mayReveal(), false); assert.equal(b.mayReveal(), false); assert.equal(cameras, 2, 'each window stopped its call\'s camera through the existing hook');
  locked = false; subscribed[0](false); assert.equal(a.mayReveal(), true); assert.equal(b.mayReveal(), true);
  locked = true; const c = create(() => {});
  assert.equal(c.mayReveal(), false, 'created while locked: starts locked'); assert.equal(subscribed.length, 1);
  subscribed[0](false); assert.equal(c.mayReveal(), true);
});
