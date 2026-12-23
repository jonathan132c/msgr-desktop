import type electron from 'electron';
import type { BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';
import type { CallWindowHandle } from './call-window.js';
import { bindScreenLock, bindWindow, createMediaProtection, type MediaProtection } from './media-protection.js';
import { createScreenshotShield } from './screenshot-window.js';
import { mayNavigate, windowOpenAction, windowPreferences } from './security.js';
import { voiceProtection } from './voice-lifecycle.js';

/**
 * MSGR-15.11-DESKTOP: the Electron factory behind call-window.ts: ONE sandboxed BrowserWindow per call (src/renderer/call-window.html,
 * its own preload src/preload/call-window.cjs: a frozen window.msgr.invoke over callWindowChannels only, never the workspace's registry),
 * in the default session (the renderer-directory-only request filter already serves its bundled file). window.open is denied, navigation is
 * allowed to its own entrypoint only, redirects and <webview> are refused, and it holds no store, key, credential or network authority.
 * Its OWN media protection (media-protection.ts, the ONE policy, bound to THIS window and the screen lock) decides whether the call's video
 * view may show in it, and a hide / minimize / lock of this window stops THIS call's camera (Call.protectCamera) while the call and the
 * microphone go on; a crashed page closes the window, which ends the call explicitly (a window without controls must not outlive them).
 * Its OWN screenshot shield (screenshot-window.ts, one per window): `shielded()` (the peer's chat requires screenshot blocking; a throw reads
 * as true) turns content protection ON before the window is first shown and is re-asked on every call revision move and call.status poll (refresh()); it goes off
 * only when the requirement ends. A protection that cannot be applied fails closed: the video view may not show (mayReveal false).
 * MSGR-16.3-DESKTOP: the flag is the FLOOR (ON before the first show, never off) and `withheld()` says the peer's required video is held back
 * because the flag alone is not protection: it also needs `protectable` AND the REQUIRED `certified` dep (the MSGR-12.2 decision).
 * MSGR-11.285-DESKTOP (review nits of MSGR-15.11): nit 1 the screen-lock binding runs before the first window's policy is made (a call placed on an
 * already locked screen starts locked); nit 2 the REQUIRED `protectable` dep keeps mayReveal false where setContentProtection does nothing (Linux)
 * while the peer requires blocking (missing, throwing or non-true = not protectable).
 * Named gap: the board has no DesktopCall artboard, so the sizes below are desktop-proposed (the iPad call's 1180 x 820 preview scaled to a
 * window a laptop holds); nothing else reads them.
 */
export const callWindowEntrypoint = new URL('../renderer/call-window.html', import.meta.url).href;
export const callWindowSize = Object.freeze({ width: 960, height: 660, minWidth: 560, minHeight: 480 });
type Runtime = Pick<typeof electron, 'BrowserWindow' | 'powerMonitor'>;
export type CallWindowDeps = Readonly<{ /** The computer is linked with an open store right now. */ linked(): boolean;
  /** This window was hidden, minimized or the screen locked: the call's camera stops, the call goes on. */ protectCamera(): void;
  /** The call's peer chat requires screenshot blocking now (call-compose.ts: screenshots.redactedMember of the listed chat, true on doubt). */ shielded(): boolean;
  /** This computer can block screenshots (screenshot-protection.ts screenshotProtectionAvailable(process.platform)): on Linux nothing protects the window, so a required shield is never "held". */ protectable(): boolean;
  /** MSGR-16.3-DESKTOP: the MSGR-12.2 decision allows protected rendering on this host (window-protection.ts; production: never, until MSGR-16.14). REQUIRED: a missing, throwing or non-true dep reads as not certified. */
  certified(): boolean;
  /** MSGR-15.12-DESKTOP: a screen lock or the app lock engaged: the call's screen share (and any pending picker) ends now, synchronously (call-compose.ts: Call.protectShare('locked')). Hide and minimize of a call window do NOT run it: a minimized call window keeps sharing by design (the user minimizes it to show other windows); only the camera stops. */
  lockShare(): void;
  /** MSGR-16.2-DESKTOP: the app lock (app-lock-compose.ts). A locked app hides every call window's video (its camera stops through protectCamera), and Cmd/Ctrl+L locks from this window too. */
  appLock: Readonly<{ locked(): boolean; subscribe(listener: (locked: boolean) => void): unknown; bindWindow(win: BrowserWindow): void }> }>;

export function createElectronCallWindows(runtime: Runtime, deps: CallWindowDeps): (onClosed: () => void) => CallWindowHandle<BrowserWindow> {
  const protections = new Set<MediaProtection>();
  let locked = false, bound = false;
  /** ONE screen-lock subscription for every call window this process ever creates (powerMonitor has no remove): each window's policy follows it while it lives. */
  const bindLock = () => {
    if (bound) return;
    bound = true;
    bindScreenLock(runtime.powerMonitor, { screenLocked: (value: boolean) => { locked = value; if (value) endShare(); for (const p of [...protections]) p.screenLocked(value); } });
  };
  let appBound = false;
  /** ONE app-lock subscription for every call window this process ever creates: each live window's policy follows it (its camera stops through the wrapped protection). */
  const bindAppLock = () => {
    if (appBound) return;
    appBound = true;
    deps.appLock.subscribe((value: boolean) => { if (value) endShare(); for (const p of [...protections]) p.appLocked(value); });
  };
  /** The ONE screen-lock binding and the ONE app-lock subscription end the share synchronously when a lock engages; a throwing port never stops the other protections. */
  const endShare = () => { try { deps.lockShare(); } catch { /* the media protections below still run */ } };
  return (onClosed: () => void): CallWindowHandle<BrowserWindow> => {
    const win = new runtime.BrowserWindow({ ...callWindowSize, show: false, title: 'Call',
      webPreferences: { ...windowPreferences(), preload: fileURLToPath(new URL('../preload/call-window.cjs', import.meta.url)) } });
    const shield = createScreenshotShield({ window: () => win });
    let held = true;
    const refresh = () => {
      if (win.isDestroyed()) return;
      let required = true;
      try { required = deps.shielded() !== false; } catch { /* doubt protects */ }
      // MSGR-16.3-DESKTOP: the FLOOR. The platform flag is ON before the first show whatever the peer requires, and no refresh turns it off.
      const applied = shield.apply(true);
      let can = false, certified = false;
      try { can = deps.protectable() === true; } catch { /* doubt: this computer cannot block screenshots */ }
      try { certified = deps.certified() === true; } catch { /* doubt: nothing is certified */ }
      // A required peer's video renders only with the flag applied, the OS API present AND the MSGR-12.2 decision allowing: the flag alone never grants.
      held = !required || (applied && can && certified);
      withheldNow = required && !held;
    };
    let withheldNow = false;
    refresh(); // before the first show: the flag is on and a protected chat's video, name and picture never reach a capturable window
    const contents = win.webContents;
    contents.setWindowOpenHandler(() => windowOpenAction());
    contents.on('will-navigate', (event, target) => { if (!mayNavigate(target, callWindowEntrypoint)) event.preventDefault(); });
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('render-process-gone', () => { try { win.close(); } catch { /* already closed */ } });
    bindLock(); // BEFORE the policy: the first window's bindScreenLock seeds `locked` from the OS, so a call placed on an already locked screen starts protected
    const policy = createMediaProtection({ linked: deps.linked }, { hidden: true, locked });
    bindAppLock();
    policy.appLocked(deps.appLock.locked()); // seeded like the screen lock: a window created WHILE locked starts locked (the raw policy, so no camera stop fires before the window exists)
    const protection = voiceProtection(policy, { protect: deps.protectCamera });
    deps.appLock.bindWindow(win); // Cmd/Ctrl+L in the call window locks too (main process, before the page sees the key)
    bindWindow(win, protection);
    protections.add(protection);
    win.once('closed', () => { protections.delete(protection); onClosed(); });
    void contents.loadURL(callWindowEntrypoint).catch(() => { try { win.close(); } catch { /* already closed */ } });
    // Shown at once (the call just left this computer), so a video call's camera, started right after, finds a window that may reveal it.
    win.show();
    protection.windowHidden(!win.isVisible());
    return Object.freeze({
      window: win,
      show: () => { if (win.isDestroyed()) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); },
      isMinimized: () => !win.isDestroyed() && win.isMinimized(),
      isDestroyed: () => win.isDestroyed(),
      destroy: () => { if (!win.isDestroyed()) win.destroy(); },
      mayReveal: () => !win.isDestroyed() && held && protection.revealAllowed(),
      withheld: () => !win.isDestroyed() && withheldNow,
      refresh,
    });
  };
}
