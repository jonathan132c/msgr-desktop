// TEST BUILD ONLY (MSGR-15.13-DESKTOP): controlled ports for the PRODUCTION incoming-call ring (dist/main/call-ring.js withRinging over
// dist/main/call.js createCall, the function src/main/call-compose.ts calls). A fake Notification class (records the constructor options,
// show / close counts, and emits 'action' in BOTH shapes Electron has used: details.actionIndex and the legacy (event, index)), fake
// windows (focused / unfocused / hidden / minimized / none, recording restore / show / focus / open in order) and the switches the ringer
// reads (listed members, redacted, screen locked). Everything else is fixtures/calls/state.mjs (the clock, timers fired by hand, the
// recorded sealed call steps, fake media legs). The module is imported through a guard, so on a base without call-ring.js a test fails
// as an assertion, never as a load error.
import assert from 'node:assert/strict';
import { callPorts, createCall, peerAci, rowRef, sdp } from './state.mjs';

export const callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e', secondCallId = '4a3c9d2e-5f6b-4c7d-8e8f-9a0b1c2d3e4f';
export { peerAci, rowRef, sdp };

export async function loadRing() {
  try { return await import('../../../dist/main/call-ring.js'); } catch { return null; }
}

/** A chat list member as the ringer reads it (chats.ts ChatMember, the fields it uses). */
export const member = (title = 'Mara Okafor', ref = rowRef) => ({ row: { ref, title, kind: 'direct' }, aci: peerAci, groupId: null });

/** The Electron Notification: every construction is recorded; `emit` drives a listener the production code registered. */
export function fakeNotifications({ supported = true } = {}) {
  const made = [];
  class Notification {
    constructor(options) { this.options = options; this.shown = 0; this.closed = 0; this.listeners = {}; made.push(this); }
    on(event, fn) { (this.listeners[event] ??= []).push(fn); return this; }
    close() { this.closed++; }
    emit(event, ...args) { for (const fn of this.listeners[event] ?? []) fn(...args); }
    /** Electron 45's shape: one details object. */
    action(index) { this.emit('action', { actionIndex: index }); }
    /** The legacy shape: (event, index). */
    legacyAction(index) { this.emit('action', {}, index); }
  }
  return { made, notify: (options) => { if (!supported) return null; const n = new Notification(options); n.shown++; return n; } };
}

/** The workspace window as the ring sees it. `state` names where it is; every operation is recorded in the shared `ops` in order. */
export function fakeWindows(initial = 'focused') {
  const ops = [], s = { mode: initial };
  const window = { isDestroyed: () => false, isMinimized: () => s.mode === 'minimized', isVisible: () => s.mode !== 'hidden' && s.mode !== 'minimized',
    isFocused: () => s.mode === 'focused',
    restore() { ops.push('restore'); s.mode = 'unfocused'; }, show() { ops.push('show'); if (s.mode === 'hidden') s.mode = 'unfocused'; },
    focus() { ops.push('focus'); s.mode = 'focused'; } };
  return { ops, s, current: () => (s.mode === 'none' ? null : window), set: (mode) => { s.mode = mode; },
    open() { ops.push('open'); s.mode = 'focused'; } };
}

/** The production ring over fresh call ports. `state` / `windows` / `notes` are the switches and recorders. */
export async function ringRig({ window = 'focused', actions = true, supported = true, members = [member()], call = {} } = {}) {
  const ring = await loadRing();
  assert.ok(ring && typeof ring.withRinging === 'function', 'dist/main/call-ring.js exports withRinging (MSGR-15.13-DESKTOP)');
  const f = callPorts(call), windows = fakeWindows(window), notes = fakeNotifications({ supported });
  // `sw` = the switches the ringer's ports read (the call ports' own switches stay `state`, fixtures/calls/state.mjs).
  // MSGR-11.283-DESKTOP: `reads` counts every chat lookup of the ring (either port), `lookups` the refs asked of the one-chat `member`
  // port, `listBuilds` the whole-list `members` port (the base ring's only port; the fixed ring never calls it). `timer` is the call's
  // own hand-fired clock, so rig.advance(ms) fires the ring's re-check too.
  const sw = { members, redacted: false, locked: false, redactedThrows: false, membersThrows: false, spy: [], reads: 0, lookups: [], listBuilds: 0 };
  const ringing = ring.withRinging(createCall, f.ports, {
    focused: () => { const w = windows.current(); return w !== null && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused(); },
    members: () => { sw.reads++; sw.listBuilds++; if (sw.membersThrows) throw new Error('list unreadable'); return sw.members; },
    member: (ref) => { sw.reads++; sw.lookups.push(ref); if (sw.membersThrows) throw new Error('list unreadable'); return sw.members.find((m) => m.row.ref === ref) ?? null; },
    timer: f.ports.timer,
    redacted: (m) => { if (sw.redactedThrows) throw new Error('lock unreadable'); sw.spy.push(m); return sw.redacted; },
    screenLocked: () => sw.locked, actions, notify: notes.notify, surface: () => ring.surfaceWindow(windows.current(), windows.open) });
  return { ...f, ring, call: ringing, windows, notes, sw };
}

/** The offer a peer sends: the production codec's document shape, delivered through the production `received`. */
export const offer = (extra = {}) => ({ callId, type: 'offer', video: false, sdp: sdp({ byte: 'CD' }), ...extra });
export const hangupDoc = (id = callId) => ({ callId: id, type: 'hangup', video: false });
