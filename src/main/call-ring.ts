import type { Call, CallPorts, RingEvent } from './call.js';
import type { ChatMember } from './chats.js';
import { unknownLabel } from './quotes.js';

/**
 * MSGR-15.13-DESKTOP (pure, NO electron import, nothing logs): an incoming call rings ONCE while this process runs. call.ts's `ring` port
 * hands over a RingEvent on entering `ringing` and null on the first exit from it; this module decides what the user is told.
 *   - the workspace window is shown, not minimized and focused: the call card (its one #call-live announcement) is the ring and NO OS
 *     notification is made; any other state of the window (hidden, minimized, unfocused, closed) makes exactly ONE notification per
 *     ring token, never again for that token (a replayed offer cannot reach this module: call.ts ignores it); MSGR-11.283-DESKTOP: the
 *     one exception is a NAMED notification the screen or chat lock overtakes while it shows: within ringRecheckMs it is closed and
 *     replaced by ONE generic one (never two on screen, never named again), so a token has at most one named notification plus that
 *     single generic replacement;
 *   - the notification carries Answer / Decline where the platform has actions (macOS, Windows), the platform's single default sound
 *     (no tone is invented: the board has no ringtone asset) and the title / body below; Answer surfaces the workspace window (the
 *     existing #call-panel card, never a second window) and then answers through call.acceptRing, Decline sends the one hangup through
 *     call.declineRing, a click only surfaces, a dismissal does nothing (the call keeps ringing until its own 60 s timer);
 *   - fail closed: a chat that is locked or protected (`redacted`), a locked screen, or ANY doubt or throw shows only the generic copy
 *     ("Incoming voice call" / "Incoming video call", empty body, no name); a chat that is not listed shows nothing; no icon, subtitle,
 *     reply field, picture, ref, call id, SDP or candidate is ever put in the options;
 *   - closing the window while a call rings hands the ring to the OS notification instead of declining; `stop()` (before-quit) latches
 *     the ringer off. There is no push wake: a process that is not running cannot ring.
 */
export const callRingCopy = Object.freeze({ voice: 'Incoming voice call', video: 'Incoming video call', answer: 'Answer', decline: 'Decline' });
/** MSGR-11.283-DESKTOP nit 1: how often a shown NAMED notification is re-checked against the screen and chat locks. */
export const ringRecheckMs = 1000;

/** The Electron Notification as far as this module drives it. */
export type RingHandle = { on(event: string, listener: (...args: unknown[]) => void): unknown; close(): void };
export type RingNotification = Readonly<{ title: string; body: string; silent: false; urgency: 'critical'; timeoutType: 'never';
  actions?: { type: 'button'; text: string }[] }>;
export interface RingPorts {
  focused(): boolean;
  /** MSGR-11.283-DESKTOP: the ONE listed chat `chatRef` names (chats.ts listedMember), null when it is not listed; a throw reads as doubt. */
  member(chatRef: string): ChatMember | null;
  /** MSGR-11.283-DESKTOP: a cancellable one-shot timer (the re-check of a named notification); REQUIRED so the re-check cannot sit dormant. */
  timer(fn: () => void, ms: number): () => void;
  /** screenshots.redactedMember: a locked or protected chat. */
  redacted(member: ChatMember): boolean;
  screenLocked(): boolean;
  /** The platform offers notification buttons (darwin, win32). */
  actions: boolean;
  /** Shows ONE notification; null when the platform has none. */
  notify(options: RingNotification): RingHandle | null;
  /** The workspace window to the front (surfaceWindow). */
  surface(): void;
  answer(token: number): Promise<boolean>;
  decline(token: number): boolean;
}
export interface CallRinger { ring(event: RingEvent | null): void; windowClosed(): boolean; stop(): void }

/** Brings the ONE workspace window forward (restore, show, focus), or opens it when there is none; never a second window. */
export function surfaceWindow(win: { isDestroyed(): boolean; isMinimized(): boolean; restore(): void; show(): void; focus(): void } | null, open: () => void): void {
  if (!win || win.isDestroyed()) { open(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

export function createCallRinger(ports: RingPorts): CallRinger {
  type Ring = { token: number; peerRef: string; video: boolean; attempted: boolean; handle: RingHandle | null; cancel: (() => void) | null };
  let current: Ring | null = null, stopped = false;
  const closeHandle = (r: Ring | null) => {
    const h = r?.handle, cancel = r?.cancel;
    if (r) { r.handle = null; r.cancel = null; }
    try { cancel?.(); } catch { /* an armed re-check that cannot be cancelled is inert: live() is false once the handle is gone */ }
    try { h?.close(); } catch { /* a closed notification is gone either way */ }
  };
  const indexOf = (args: unknown[]): number | undefined => {
    for (const a of args) {
      if (Number.isInteger(a)) return a as number;
      const i = (a as { actionIndex?: unknown } | null)?.actionIndex;
      if (Number.isInteger(i)) return i as number;
    }
    return undefined;
  };
  /** The options for this ring (`named`: the peer's name is in them), or null when nothing may be shown. Any throw reads as doubt: generic copy. */
  const options = (r: Ring): { o: RingNotification; named: boolean } | null => {
    const copy = r.video ? callRingCopy.video : callRingCopy.voice;
    const actions = ports.actions ? [{ type: 'button' as const, text: callRingCopy.answer }, { type: 'button' as const, text: callRingCopy.decline }] : undefined;
    const base = { silent: false as const, urgency: 'critical' as const, timeoutType: 'never' as const, ...(actions ? { actions } : {}) };
    let member: ChatMember | null | undefined, generic = false;
    // MSGR-11.283-DESKTOP nit 2: ONE chat looked up through chats.ts listedMember, not the whole list built and sorted (test N2a-N2d).
    try { member = ports.member(r.peerRef); } catch { generic = true; }
    if (!generic && !member) return null;
    if (!generic && member) { try { if (ports.screenLocked() || ports.redacted(member)) generic = true; } catch { generic = true; } }
    const named = !generic && !!member;
    return { named, o: Object.freeze(named && member ? { ...base, title: member.row.title || unknownLabel, body: copy } : { ...base, title: copy, body: '' }) };
  };
  /** Shows `o` for `r` and wires its listeners; a NAMED one arms its re-check. A failure closes what was made and shows nothing. */
  const present = (r: Ring, o: RingNotification, named: boolean) => {
    let handle: RingHandle | null = null;
    try {
      handle = ports.notify(o);
      if (!handle) return;
      const mine = handle, token = r.token;
      const live = () => current === r && r.token === token && r.handle === mine;
      mine.on('action', (...args) => {
        if (!live()) return;
        try {
          const i = indexOf(args);
          if (i === 0) { ports.surface(); void ports.answer(token).catch(() => false); } else if (i === 1) ports.decline(token);
        } catch { /* an action that fails changes nothing */ }
      });
      mine.on('click', () => { if (!live()) return; try { ports.surface(); } catch { /* nothing to surface */ } });
      mine.on('close', () => { /* a dismissal is not a decline: the call keeps ringing until its own timer */ });
      // MSGR-11.283-DESKTOP nit 1: a named notification is re-checked every ringRecheckMs against the locks (test N1a-N1e); the
      // downgrade is one way (named, generic, closed): the replacement and a generic-at-show one arm nothing.
      const cancel = named ? arm(r, mine) : null;
      r.handle = mine;
      r.cancel = cancel;
    } catch { closeHandle({ ...r, handle, cancel: null }); }
  };
  const arm = (r: Ring, mine: RingHandle) => ports.timer(() => recheck(r, mine), ringRecheckMs);
  const recheck = (r: Ring, mine: RingHandle) => {
    r.cancel = null; // fired
    if (stopped || current !== r || r.handle !== mine) return;
    try {
      const n = options(r);
      if (n?.named) { r.cancel = arm(r, mine); return; } // still named: the same notification stays, re-checked again
      closeHandle(r);
      if (n) present(r, n.o, false); // locked or in doubt: ONE generic replacement, never named again; none when the chat is gone
    } catch { closeHandle(r); }
  };
  const show = () => {
    const r = current;
    if (!r || stopped || r.attempted) return;
    r.attempted = true; // at most ONE notification per ring token, whatever comes of this attempt
    try { const n = options(r); if (n) present(r, n.o, n.named); } catch { /* nothing shown */ }
  };
  return {
    ring(event) {
      if (!event) { closeHandle(current); current = null; return; }
      if (stopped) return;
      if (current?.token === event.token) return;
      closeHandle(current);
      current = { token: event.token, peerRef: event.peerRef, video: event.video, attempted: false, handle: null, cancel: null };
      let focused = false;
      try { focused = ports.focused(); } catch { focused = false; } // doubt: the OS notification is the safer ring
      if (!focused) show();
    },
    windowClosed() {
      if (stopped || !current) return false;
      show();
      return current.handle !== null;
    },
    stop() { stopped = true; closeHandle(current); current = null; },
  };
}

export type RingingCall = Call & { windowClosed(): void; stop(): void };

/** The ONE composition call-compose.ts uses: the call over the ringer, ring port wired, answer / decline through the call's own seams. */
export function withRinging(create: (ports: CallPorts) => Call, callPorts: Omit<CallPorts, 'ring'>, ringPorts: Omit<RingPorts, 'answer' | 'decline'>): RingingCall {
  let call: Call | null = null;
  const ringer = createCallRinger({ ...ringPorts, answer: (t) => call?.acceptRing(t) ?? Promise.resolve(false), decline: (t) => call?.declineRing(t) ?? false });
  const made = create({ ...callPorts, ring: (e) => ringer.ring(e) });
  call = made;
  return Object.freeze({ ...made, windowClosed: () => { if (!ringer.windowClosed()) made.end(); }, stop: () => ringer.stop() });
}
