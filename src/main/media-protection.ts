/**
 * Window media protection (MSGR-14.20-DESKTOP): the ONE production implementation of "while the window is hidden, the screen
 * is locked or this computer is unlinked, no image-derived pixels (thumbnail or full image) are rendered or revealed". Every
 * pixel-returning capability consults revealAllowed() FIRST (attachments-boundary.ts attachments.thumbnail today; the image
 * viewer, when it is built, reuses this module unchanged: test/media-protection.test.mjs pins that nothing else computes
 * the state). It fails toward protected: the window counts as hidden until it was shown, and an unknown lock state as locked
 * only when the OS says so at start (main.ts reads powerMonitor.getSystemIdleState).
 * The three conditions, each over an injected signal (main.ts wires them):
 *   - hidden: the BrowserWindow's hide / minimize (true) and show / restore (false) events, and closed (true). Occlusion by
 *     another window is NOT a signal Electron gives and is not covered;
 *   - locked: powerMonitor lock-screen / unlock-screen (Linux desktops that never send them are a named gap);
 *   - unlinked: the `linked` port (main.ts: the link context is ready-for-initial-sync AND the store is open), so an explicit
 *     Unlink this computer, a remote revocation and the 45-day idle expiry (all the one wipe, which closes the store first)
 *     protect at once, with no event of their own.
 * revision() moves on every hidden/locked change. No state is stored or logged.
 */
export interface MediaProtectionPorts {
  /** Whether this computer is linked with an open store right now. */
  linked(): boolean;
}
export interface MediaProtection {
  windowHidden(hidden: boolean): void;
  screenLocked(locked: boolean): void;
  /** MSGR-16.2-DESKTOP: the app's own lock (app-lock.ts) is engaged. It reads as `locked` in reasons(), so nothing image-derived shows while it holds. */
  appLocked(locked: boolean): void;
  /** True only while the window is shown, the screen unlocked and the computer linked. */
  revealAllowed(): boolean;
  /** Which conditions hold now (for tests and the boundary's answer; carries no pixel or id). */
  reasons(): Readonly<{ hidden: boolean; locked: boolean; unlinked: boolean }>;
  revision(): number;
}
/** The part of a BrowserWindow the protection listens to (structural: this module imports nothing). */
export interface ProtectedWindow {
  on(event: 'hide', listener: () => void): unknown;
  on(event: 'minimize', listener: () => void): unknown;
  on(event: 'show', listener: () => void): unknown;
  on(event: 'restore', listener: () => void): unknown;
  on(event: 'closed', listener: () => void): unknown;
  isMinimized(): boolean;
  isVisible(): boolean;
}
/** The part of Electron's powerMonitor the protection listens to. */
export interface ScreenLockMonitor {
  on(event: 'lock-screen', listener: () => void): unknown;
  on(event: 'unlock-screen', listener: () => void): unknown;
  getSystemIdleState(idleThreshold: number): string;
}
/** A window query that throws (a destroyed window) reads as hidden: fail toward protected. */
const orHidden = (read: () => boolean) => { try { return read(); } catch { return true; } };
/** The window signals (main.ts openWindow; the probe drives them on the production window): hide/minimize/closed hide, show/restore reveal only when really shown. */
export function bindWindow(win: ProtectedWindow, p: Pick<MediaProtection, 'windowHidden'>): void {
  win.on('hide', () => p.windowHidden(true));
  win.on('minimize', () => p.windowHidden(true));
  win.on('show', () => p.windowHidden(orHidden(() => win.isMinimized())));
  win.on('restore', () => p.windowHidden(orHidden(() => !win.isVisible())));
  win.on('closed', () => p.windowHidden(true));
}
/** The screen-lock signals (main.ts after ready): a lock already in place counts, then lock-screen / unlock-screen. */
export function bindScreenLock(monitor: ScreenLockMonitor, p: Pick<MediaProtection, 'screenLocked'>): void {
  p.screenLocked(monitor.getSystemIdleState(1) === 'locked');
  monitor.on('lock-screen', () => p.screenLocked(true));
  monitor.on('unlock-screen', () => p.screenLocked(false));
}
export function createMediaProtection(ports: MediaProtectionPorts, initial: Readonly<{ hidden?: boolean; locked?: boolean }> = {}): MediaProtection {
  let hidden = initial.hidden ?? true, locked = initial.locked ?? false, appLock = false, rev = 0;
  const set = (next: boolean, current: boolean) => { if (next !== current) rev++; return next; };
  const reasons = () => Object.freeze({ hidden, locked: locked || appLock, unlinked: ports.linked() !== true });
  return Object.freeze({
    windowHidden: (value: boolean) => { hidden = set(value === true, hidden); },
    screenLocked: (value: boolean) => { locked = set(value === true, locked); },
    appLocked: (value: boolean) => { appLock = set(value === true, appLock); },
    revealAllowed: () => { const r = reasons(); return !r.hidden && !r.locked && !r.unlinked; },
    reasons,
    revision: () => rev,
  });
}
