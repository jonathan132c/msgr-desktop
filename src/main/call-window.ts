import type { Call } from './call.js';

/**
 * MSGR-15.11-DESKTOP: the call's own OS window. Pure (no electron import): a controller over injected ports {create, call, focusMain},
 * so every rule below is proved over fake windows and the REAL createCall. The window is a VIEW of the one main-process Call, never a
 * second owner of call state (no state word, no wire step, no timer here); both renderers read call.status and nothing is mirrored.
 * Rules (contracts/msgr-15-11-desktop.yaml):
 *   a. ONE window per call generation. It is created when the call leaves this computer (an outgoing offer was sent: `calling`; an
 *      incoming one was answered: `connecting`), so a call that never left (relay-unavailable, mic-denied, mic-off) opens none and a
 *      ringing call shows only the main window's banner. open() is idempotent while a window exists (it only focuses it); a new window
 *      is created only after the previous one was destroyed.
 *   b. Minimize PRESERVES the call: nothing here ends it. The window's own protection (call-window-electron.ts) stops THIS call's camera
 *      through Call.protectCamera() and voice goes on (MSGR-15.10-DESKTOP); restoring never turns the camera back on by itself.
 *   c. The window's close button ENDS the call explicitly through Call.end(): ONE sealed hangup while live, a dismissal to idle when
 *      the call had already ended. Never a timer: a timeout (`No answer`) and an explicit stop (`hangup`) stay distinguishable.
 *   d. An ended call (timeout, peer-hangup, busy, failed-*) keeps its window open, showing the ended line and Close, until the user
 *      closes it; the call going idle (Close inside the window) or unlinked (unlink, revocation, idle expiry) destroys it synchronously
 *      and SILENTLY (a destroy this module owns never calls end()).
 *   e. word() is the closed view of it that call.status carries: none | shown | minimized.
 */
export const callWindowWords = Object.freeze(['none', 'shown', 'minimized'] as const);
export type CallWindowWord = typeof callWindowWords[number];
/** The part of a window the controller drives (call-window-electron.ts binds it to a BrowserWindow; tests bind a fake). */
export interface CallWindowHandle<W> {
  /** The native window, opaque here (the media host attaches the video view to it, the IPC sender check compares its web contents). */
  readonly window: W;
  /** Restores a minimized window, shows and focuses it. */
  show(): void;
  isMinimized(): boolean;
  isDestroyed(): boolean;
  /** Destroys the window now; it must still report `closed` (the controller has already let go of the handle, so that is silent). */
  destroy(): void;
  /** The window is shown, the screen unlocked and the computer linked (the window's own media protection says so). */
  mayReveal(): boolean;
  /** MSGR-16.3-DESKTOP: the peer's required video is held back now (flag, OS API or certification missing); the call goes on. */
  withheld(): boolean;
  /** Re-asks the window's screenshot shield (the peer's requirement can flip mid-call); called on every call revision move and every
   *  call.status poll while it exists (CallWindows.refresh). */
  refresh?(): void;
}
export interface CallWindowPorts<W> {
  call: Pick<Call, 'view' | 'end' | 'subscribe'>;
  /** Creates the window; `onClosed` is called once when it is gone for any reason (the user's close, a crash, a destroy). */
  create(onClosed: () => void): CallWindowHandle<W>;
  /** Back to chat: shows and focuses the main window (reopening it when it was closed). */
  focusMain(): void;
}
export interface CallWindows<W> {
  /** Opens the window for the current call, or shows the existing one. False when none could be created. */
  open(): boolean;
  /** Return to call: restores and focuses the existing window. False when there is none. */
  show(): boolean;
  /** Back to chat: the call continues in its window. */
  chat(): boolean;
  word(): CallWindowWord;
  current(): W | null;
  /** Whether the call's video view may show in the window now (false with no window). */
  mayReveal(): boolean;
  /** MSGR-16.3-DESKTOP: the window's required video is withheld now (false with no window; a handle that cannot answer reads as withheld). */
  withheld(): boolean;
  /** Destroys the window now without ending anything (the wipe, the unlink). */
  closeAll(): void;
  /** Re-asks the window's screenshot shield now. A peer's screenshotPolicy moves no call revision, so call-boundary.ts calls it on every
   *  call.status poll (~1 s) to apply a mid-call flip; a throwing refresh fails closed inside the window. */
  refresh(): void;
}
const live = new Set(['calling', 'connecting', 'in-call', 'signaling-reconnecting']);

export function createCallWindows<W>(ports: CallWindowPorts<W>): CallWindows<W> {
  let handle: CallWindowHandle<W> | null = null;
  const alive = (): CallWindowHandle<W> | null => {
    if (handle !== null && handle.isDestroyed()) handle = null;
    return handle;
  };
  /** A window that closed on its own (the user's close button) ends the call; one this module released is already forgotten. */
  const closed = (which: CallWindowHandle<W> | null) => {
    if (which === null || handle !== which) return;
    handle = null;
    ports.call.end();
  };
  const ensure = (): boolean => {
    if (alive() !== null) return true;
    let made: CallWindowHandle<W> | null = null;
    try { made = ports.create(() => closed(made)); } catch { return false; }
    handle = made;
    return true;
  };
  const release = () => {
    const h = handle;
    handle = null;
    if (h !== null && !h.isDestroyed()) { try { h.destroy(); } catch { /* the window is going either way */ } }
  };
  const refresh = () => { try { alive()?.refresh?.(); } catch { /* the window's own refresh fails closed */ } };
  const sync = () => {
    const v = ports.call.view();
    if (live.has(v.state)) ensure();
    else if (v.state === 'idle' || v.state === 'unlinked' || (v.state === 'ended' && v.reason === 'unlinked')) release();
    refresh();
  };
  ports.call.subscribe(sync);
  const word = (): CallWindowWord => { const h = alive(); return h === null ? 'none' : h.isMinimized() ? 'minimized' : 'shown'; };
  return Object.freeze({
    open: () => { if (!ensure()) return false; handle?.show(); return true; },
    show: () => { const h = alive(); if (h === null) return false; h.show(); return true; },
    chat: () => { ports.focusMain(); return true; },
    word,
    current: () => alive()?.window ?? null,
    mayReveal: () => alive()?.mayReveal() ?? false,
    withheld: () => { try { return alive()?.withheld() ?? false; } catch { return true; } },
    closeAll: release,
    refresh,
  });
}
