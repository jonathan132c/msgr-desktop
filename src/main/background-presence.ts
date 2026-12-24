import type { LoginItem } from './login-item.js';
import { backgroundFlag } from './login-item.js';
import { trayCopy } from './background-security.js';
import type { BackgroundState } from './background-state.js';
import { badgeView } from './unread-badge.js';

/**
 * Background presence (MSGR-16.8-DESKTOP): the tray / menu bar item, the unread badge and the "keep running when the window closes"
 * policy, pure over injected ports (no electron import, no timer, nothing logs). Main-process only; the renderer reaches the two switches
 * only through background-boundary.ts, and nothing about the tray, a count or a name ever reaches it.
 *   - windowAllClosed(): quit when the user has NOT opted in and this is not macOS (macOS keeps today's behaviour: the process stays up);
 *     opted in, closing the last window leaves the process running, so delivery and call ringing continue. A closed window is destroyed
 *     exactly as before (never hidden or vetoed): Open recreates it through the one openWindow path, so window protection and the app lock
 *     bind to every reopened window as to the first.
 *   - quit(): an EXPLICIT stop, distinct from a window close and from a wipe: clears the badge and the tray, then app.quit().
 *   - wiped(): unlink, revocation or idle expiry: removes the login item, the tray and the badge (the sealed record goes with the store).
 *   - launchHidden(): a launch by the login item stays windowless ONLY when the record reads opted in AND intact; any doubt shows the window.
 */
export interface TrayLike { setToolTip(text: string): void; setContextMenu(menu: unknown): void; setImage(image: unknown): void; on(event: 'click', listener: () => void): unknown; destroy(): void }
export interface MenuTemplate { label?: string; type?: 'separator'; click?: () => void }
export interface PresencePorts {
  platform: string;
  app: { quit(): void; setBadgeCount(count: number): unknown };
  createTray(image: unknown): TrayLike;
  menu(template: readonly MenuTemplate[]): unknown;
  /** The tray image: the plain icon, or with the unread dot. */
  image(dot: boolean): unknown;
  login: LoginItem;
  settings: BackgroundState;
  /** The unread total of the listed chats (0 when unlinked, closed or unreadable). */
  unread(): number;
  /** The device store is open (the record can be read and written). */
  storeOpen(): boolean;
  /** A workspace window exists now. */
  windowOpen(): boolean;
  /** The workspace window to the front, or a new one (call-ring.ts surfaceWindow over openWindow). */
  openWindow(): void;
}
export type SetState = 'saved' | 'unchanged' | 'unavailable' | 'refused';
export interface Presence {
  windowAllClosed(): void;
  apply(): void;
  refresh(): void;
  open(): void;
  quit(): void;
  beforeQuit(): void;
  wiped(): void;
  launchHidden(argv: readonly string[]): boolean;
  /** The two switches as Settings shows them (the login one re-read from the OS) and whether the record is usable. */
  status(): Readonly<{ ready: boolean; enabled: boolean; openAtLogin: boolean; loginSupported: boolean }>;
  set(enabled: boolean, openAtLogin: boolean): Promise<SetState>;
  /** The tray exists now (a test seam). */
  tray(): boolean;
}

export function createPresence(ports: PresencePorts): Presence {
  let tray: TrayLike | null = null, shownDot = false, quitting = false;
  const optedIn = (): boolean => { const r = ports.settings.read(); return r.intact && r.enabled; };
  const dropTray = (): void => {
    const t = tray; tray = null; shownDot = false;
    try { t?.destroy(); } catch { /* a tray that is already gone is gone */ }
  };
  const open = (): void => { try { ports.openWindow(); } catch { /* the next Open tries again */ } };
  const clearBadge = (): void => { try { ports.app.setBadgeCount(0); } catch { /* no badge surface here */ } };
  /** The badge count and the dot now: only a number and a boolean, derived from the synchronized state (unread-badge.ts). */
  const view = () => {
    let total = 0;
    try { total = ports.unread(); } catch { total = 0; }
    return badgeView({ linked: true, storeOpen: true, total, windowOpen: ports.windowOpen() });
  };
  const ensureTray = (): void => {
    if (tray) return;
    try {
      const dot = view().dot, t = ports.createTray(ports.image(dot));
      t.setToolTip(trayCopy.tooltip);
      t.setContextMenu(ports.menu([{ label: trayCopy.open, click: open }, { type: 'separator' }, { label: trayCopy.quit, click: () => quit() }]));
      t.on('click', open);
      tray = t; shownDot = dot;
    } catch { tray = null; }
  };
  const refresh = (): void => {
    const { count, dot } = view();
    try { ports.app.setBadgeCount(count); } catch { /* no badge surface here */ }
    if (tray && dot !== shownDot) { try { tray.setImage(ports.image(dot)); shownDot = dot; } catch { /* the previous icon stays */ } }
  };
  const apply = (): void => {
    if (optedIn() && !quitting) ensureTray(); else dropTray();
    refresh();
  };
  const quit = (): void => {
    quitting = true;
    clearBadge();
    try { tray?.setImage(ports.image(false)); } catch { /* destroyed next */ }
    dropTray();
    ports.app.quit();
  };
  const status = () => {
    const r = ports.settings.read(), ready = r.intact && ports.storeOpen(), loginSupported = ports.login.supported();
    return Object.freeze({ ready, enabled: ready && r.enabled, openAtLogin: ready && loginSupported && r.openAtLogin && ports.login.read(), loginSupported });
  };
  return Object.freeze({
    windowAllClosed: (): void => { if (ports.platform !== 'darwin' && !optedIn()) ports.app.quit(); },
    apply, refresh, open, quit, status, tray: () => tray !== null,
    beforeQuit: (): void => { quitting = true; clearBadge(); dropTray(); },
    wiped: (): void => { try { ports.login.set(false); } catch { /* the OS state is re-read on the next status */ } dropTray(); clearBadge(); },
    launchHidden: (argv: readonly string[]): boolean => (argv.includes(backgroundFlag) || ports.login.wasOpenedAtLogin()) && optedIn(),
    set: async (enabled: boolean, openAtLogin: boolean): Promise<SetState> => {
      const before = status();
      if (!before.ready || (openAtLogin && !before.loginSupported)) return 'unavailable';
      if (before.enabled === enabled && before.openAtLogin === openAtLogin) return 'unchanged';
      // The record first; the OS login registration after it, so a refusal reverts only what the OS did not accept.
      if (!(await ports.settings.save({ enabled, openAtLogin }).catch(() => false))) return 'unavailable';
      if (openAtLogin !== before.openAtLogin && !ports.login.set(openAtLogin)) {
        await ports.settings.save({ enabled, openAtLogin: before.openAtLogin }).catch(() => false);
        apply();
        return 'refused';
      }
      apply();
      return 'saved';
    },
  });
}
