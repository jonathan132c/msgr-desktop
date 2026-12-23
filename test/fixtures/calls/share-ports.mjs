// TEST BUILD ONLY (MSGR-15.12-DESKTOP): the PRODUCTION share controller (dist/main/call-share.js) over injected ports. `inertShare()` is the REQUIRED
// `share` port of call-video.ts bindCallMedia for a test that is not about screen sharing: a controller whose OS consent is denied, whose listing is empty
// and whose decision never allows, so it can neither list nor hand out a source. `shareRig(options)` is the scripted one the share suites drive: a recording
// fake of every port (a listing it can change, a consent, the own windows, the MSGR-12.2 decision, the two protection answers, the lock, a timer it fires
// by hand and deterministic refs). Nothing sleeps; every wait is a promise the code under test resolves.
import { createShareController } from '../../../dist/main/call-share.js';

export const inertShare = () => createShareController({ list: async () => [], consent: () => 'denied', ownSources: () => [], decision: () => ({ allow: false, reason: 'unknown' }),
  protectedNow: () => false, locked: () => false, timer: () => () => undefined, refs: () => 'a'.repeat(32) });

/** The rows a listing answers: a display, a window and a second window by default (ids are main's raw source ids). */
export const sources = Object.freeze({ display: { id: 'screen:1:0', kind: 'display', name: 'Entire screen' }, window: { id: 'window:42:0', kind: 'window', name: 'Quarterly plan' },
  other: { id: 'window:77:0', kind: 'window', name: 'Notes' } });

export function shareRig({ listing = [sources.display, sources.window], consent = 'granted', own = [], allow = false, protectedNow = false, locked = false } = {}) {
  const state = { listing, consent, own, decision: { allow, reason: allow ? 'certified' : 'uncertified' }, protectedNow, locked, listCalls: 0, afterList: null, refsMade: 0, timers: [] };
  const ports = {
    list: async () => { state.listCalls++; const rows = typeof state.listing === 'function' ? state.listing() : state.listing; state.afterList?.(); return rows; },
    consent: () => (typeof state.consent === 'function' ? state.consent() : state.consent),
    ownSources: () => state.own,
    decision: () => state.decision,
    protectedNow: () => (typeof state.protectedNow === 'function' ? state.protectedNow() : state.protectedNow),
    locked: () => state.locked,
    timer: (fn, ms) => { const t = { fn, ms, cancelled: false }; state.timers.push(t); return () => { t.cancelled = true; }; },
    refs: () => { const n = ++state.refsMade; return n.toString(16).padStart(32, '0'); },
  };
  const controller = createShareController(ports);
  /** Fires every pending (not cancelled) timer: the listing's expiry. */
  const expire = () => { for (const t of state.timers.splice(0)) if (!t.cancelled) t.fn(); };
  return { state, controller, expire };
}
