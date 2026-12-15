/**
 * The window's content protection as ONE switch (MSGR-33.12-DESKTOP), main process only; pure, no electron import (a BrowserWindow
 * satisfies ShieldWindow structurally). apply(on) asks the window for setContentProtection(on) only when that differs from what this
 * module last applied to THAT window object (a new window starts unprotected), so a poll of the same chat makes no call. A null or
 * destroyed window, or a call that throws, changes nothing and answers false. current() is what the window holds now. Nothing logs.
 */
export interface ShieldWindow {
  setContentProtection(enable: boolean): void;
  isDestroyed(): boolean;
}
export interface ScreenshotShield {
  apply(on: boolean): boolean;
  current(): boolean;
}
export function createScreenshotShield(ports: { window(): ShieldWindow | null }): ScreenshotShield {
  const applied = new WeakMap<object, boolean>();
  const live = (): ShieldWindow | null => { try { const w = ports.window(); return w && !w.isDestroyed() ? w : null; } catch { return null; } };
  return Object.freeze({
    apply: (on: boolean): boolean => {
      const w = live();
      if (!w) return false;
      if (applied.get(w) === on || (!applied.has(w) && !on)) { applied.set(w, on); return on; }
      try { w.setContentProtection(on); } catch { return applied.get(w) === true; }
      applied.set(w, on);
      return on;
    },
    current: (): boolean => { const w = live(); return w !== null && applied.get(w) === true; },
  });
}
