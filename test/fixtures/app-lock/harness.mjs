// TEST BUILD ONLY (MSGR-16.2-DESKTOP): controlled inputs for the app-lock suites, over the PRODUCTION modules in dist/ (app-lock-compose.js
// composes exactly what main.ts composes). Nothing here authenticates anyone: `armedPolicy()` is a FIXTURE (an executed `native` observation
// of the macOS Touch ID path plus its certification record, the recipe of reauth-capability.test.mjs), never evidence, and the fake
// systemPreferences stands in for the OS prompt. The production baseline (no report, no records) is built with `production()`.
import { build, loadModule, macHost, nativeObservation, probe } from '../protection/hosts.mjs';
import * as policy from '../../../dist/main/protection-capability.js';

// The modules under test are loaded tolerantly, so the retained PRE-FIX run (fixtures/app-lock/prefix-red-msgr-16-2.mjs, on a base with no
// app lock at all) fails each test on its own missing behavior instead of one load error for the whole file.
const compose = await loadModule('app-lock-compose'), lockModule = await loadModule('app-lock');
const composeAppLock = (...a) => compose.composeAppLock(...a), createAppLock = (...a) => lockModule.createAppLock(...a);
const { baselineMatrix, buildCapabilityReport, unlockDecision } = policy;
const unlockPathDecision = (...a) => policy.unlockPathDecision(...a);

export { build, macHost, nativeObservation, probe };
export const t0 = 1_800_000_000_000;
export const darwin = Object.freeze({ platform: 'darwin', release: '24.4.0', arch: 'arm64', env: {} });

/** The armed fixture: Touch ID observed on this macOS host AND certified. Production has neither (certifiedRecords() is empty). */
export function armedPolicy() {
  const identity = macHost();
  return { identity, report: buildCapabilityReport(baselineMatrix(build, probe), [nativeObservation(identity, 'reauth-touch-id', 'authenticated-path')]),
    records: ['macos-13-plus:reauth-touch-id'] };
}

/** A fake systemPreferences. mode: ok | cancel | boom | hold (resolves on release()) | none (no hardware) | absent (no API). */
export function fakePrompt(mode = 'ok') {
  const state = { mode, calls: [], pending: [] };
  const prefs = {};
  if (mode !== 'absent') {
    prefs.canPromptTouchID = () => state.mode !== 'none';
    prefs.promptTouchID = (reason) => {
      state.calls.push(reason);
      if (state.mode === 'cancel') return Promise.reject(new Error('User canceled'));
      if (state.mode === 'boom') return Promise.reject(new Error('boom'));
      if (state.mode === 'hold') return new Promise((resolve, reject) => { state.pending.push({ resolve, reject }); });
      return Promise.resolve();
    };
  }
  return Object.assign(state, { prefs, release: () => { for (const p of state.pending.splice(0)) p.resolve(); } });
}

export function fakeClock() {
  const c = { wall: t0, mono: 0 };
  return Object.assign(c, { now: () => c.wall, monotonic: () => c.mono, advance: (ms) => { c.wall += ms; c.mono += ms; } });
}
/** A repeating-timer fake: every timer made is kept with its cancel flag, so a test can fire an OLD one. */
export function fakeTimers() {
  const made = [];
  return { made, timer: (fn, ms) => { const t = { fn, ms, cancelled: false }; made.push(t); return () => { t.cancelled = true; }; } };
}
/** An in-memory device store with the surface the app-lock record needs. */
export function fakeStore(initial = {}) {
  const records = new Map(Object.entries(initial));
  return { records, get: (ns, id) => records.get(`${ns}/${id}`), put: async (ns, id, value) => { records.set(`${ns}/${id}`, value); } };
}
export function fakeWindow() {
  const w = { scripts: [], listeners: new Map() };
  w.webContents = { executeJavaScript: async (code) => { w.scripts.push(code); }, on: (event, listener) => { w.listeners.set(event, listener); } };
  return w;
}
export const input = (over = {}) => ({ type: 'keyDown', key: 'l', code: 'KeyL', meta: true, control: false, alt: false, shift: false, ...over });

/** The production composition with controlled ports. `over` overrides any dependency (platform, prompt mode, store, policy...). */
export function lockHarness(over = {}) {
  const clock = fakeClock(), timers = fakeTimers(), prompt = fakePrompt(over.prompt ?? 'ok'), store = over.store ?? fakeStore();
  const main = fakeWindow(), call = fakeWindow(), log = { protect: 0, order: [], listeners: [] };
  const policy = over.policy === undefined ? armedPolicy() : over.policy;
  const state = { idle: 0, content: over.content ?? true, store, closed: false };
  const app = composeAppLock({
    store: () => (state.closed ? null : store), content: () => state.content,
    protect: () => { log.protect++; log.order.push('protect'); }, windows: () => [main, call, null],
    systemPreferences: prompt.prefs, app: { version: '0.1.0', electron: '45.0.0' }, platform: over.platform ?? 'darwin', host: darwin,
    now: clock.now, monotonic: clock.monotonic, idleSeconds: () => state.idle, timer: timers.timer,
    nonce: (() => { let n = 0; return () => `nonce-${String(++n).padStart(6, '0')}-xxxxxxxxxxxx`; })(),
    ...(policy ?? {}),
  });
  app.subscribe((locked) => { log.order.push(locked ? 'subscriber:locked' : 'subscriber:unlocked'); });
  return { app, lock: app.lock, clock, timers, prompt, store, main, call, log, state,
    /** A launch that was then unlocked (start() locks at launch when armed): the unlocked, polling state the idle tests begin from. */
    begin: async () => { app.lock.start(); await app.lock.unlock(); },
    /** Steps the fake clock one second at a time with the OS idle time growing, ticking the idle poll each second. */
    idleFor: (seconds) => { for (let s = 0; s < seconds; s++) { clock.advance(1000); state.idle += 1; app.lock.tick(); } } };
}

/** The production-default composition: no report, no records. It must never arm. */
export const production = (over = {}) => lockHarness({ policy: null, ...over });

/** createAppLock over the PRODUCTION policy functions with a scripted prompt, for result shapes the Electron adapter cannot produce (storage, simulated, replay). */
export function scriptedLock(script, over = {}) {
  const clock = fakeClock(), { identity, report, records } = armedPolicy(), store = fakeStore(), log = { protect: 0 };
  let n = 0;
  const lock = createAppLock({
    state: { read: () => ({ enabled: true, idleMinutes: 5, intact: true }), save: async () => true },
    reauth: { capabilities: () => [{ capability: 'reauth-touch-id', available: true, requirement: 'x' }], authenticate: async (reason, nonce) => script(reason, nonce, clock) },
    decide: { path: () => unlockPathDecision(report, identity, 'touch-id', records), unlock: (result, nonce, at) => unlockDecision(report, identity, result, nonce, at, records) },
    method: 'touch-id', clock, idleSeconds: () => 0, timer: () => () => undefined, nonce: () => `scripted-${String(++n).padStart(6, '0')}-xxxxxxxx`,
    content: () => true, protect: () => { log.protect++; }, signal: () => undefined, ...over });
  return { lock, clock, store, log };
}
export const authenticated = (nonce, clock, over = {}) => ({ kind: 'authenticated', method: 'touch-id', source: 'native', sessionNonce: nonce, at: clock.now(), requirement: 'x', ...over });
