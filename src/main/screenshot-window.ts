/**
 * The window's content protection as ONE switch (MSGR-33.12-DESKTOP), main process only; pure, no electron import (a BrowserWindow
 * satisfies ShieldWindow structurally). apply(on) asks the window for setContentProtection(on) only when that differs from what this
 * module last applied to THAT window object (a new window starts unprotected), so a poll of the same chat makes no call. A null or
 * destroyed window, or a call that throws, changes nothing and answers false. current() is what the window holds now. failed() is true
 * from an apply(true) that answered false until one answers true (screenshot-lock.ts `held`: the chat then LOCKS, failing closed). Nothing logs.
 */
export interface ShieldWindow {
  setContentProtection(enable: boolean): void;
  isDestroyed(): boolean;
}
export interface ScreenshotShield {
  apply(on: boolean): boolean;
  current(): boolean;
  /** The last request to turn protection ON could not be applied (no window, destroyed, or the call threw). */
  failed(): boolean;
}
export function createScreenshotShield(ports: { window(): ShieldWindow | null }): ScreenshotShield {
  const applied = new WeakMap<object, boolean>();
  let failed = false;
  const live = (): ShieldWindow | null => { try { const w = ports.window(); return w && !w.isDestroyed() ? w : null; } catch { return null; } };
  const set = (on: boolean): boolean => {
    const w = live();
    if (!w) return false;
    if (applied.get(w) === on || (!applied.has(w) && !on)) { applied.set(w, on); return on; }
    try { w.setContentProtection(on); } catch { return applied.get(w) === true; }
    applied.set(w, on);
    return on;
  };
  return Object.freeze({
    apply: (on: boolean): boolean => { const r = set(on); if (on) failed = !r; return r; },
    failed: () => failed,
    current: (): boolean => { const w = live(); return w !== null && applied.get(w) === true; },
  });
}
