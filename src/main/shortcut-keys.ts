/**
 * Workspace keyboard shortcuts, the main process half (MSGR-13.9-DESKTOP). Pure: no electron import, nothing logs.
 *
 * The renderer owns the shortcut table (src/renderer/shortcuts.js) and the gate every chord passes (dialogs, IME, fields, held keys). But
 * Electron's DEFAULT application menu (main.ts sets none) binds Cmd/Ctrl+R to Reload and Cmd/Ctrl+W to Close Window, and an accelerator
 * can run before the page sees the key. So for exactly the table's chords the window's `before-input-event` tells Electron to ignore menu
 * shortcuts for that input (webContents.setIgnoreMenuShortcuts), and never prevents the default: the page still receives the key. The
 * chords are the renderer table's, strict per platform (macOS Meta without Ctrl, elsewhere Ctrl without Meta, never Shift): K N F L R W
 * `,` 1..4, Enter, and Alt+Up / Alt+Down. Cmd/Ctrl+Q, C, V, X, A, Z, H and M are not in it, so quit, clipboard, undo, hide and minimize
 * keep their menu roles. An input an IME composition marks `isComposing` is never a chord.
 */

/** The part of a keydown the chord test reads (Electron's before-input-event Input). */
export interface ChordInput { type?: string; key?: string; code?: string; meta?: boolean; control?: boolean; alt?: boolean; shift?: boolean; isComposing?: boolean }

const letters = ['k', 'n', 'f', 'l', 'r', 'w'] as const;

/** Whether `input` is one of the workspace shortcuts' chords for `platform` (a key DOWN only). */
export function isWorkspaceChord(input: ChordInput | null | undefined, platform: string): boolean {
  if (!input || input.type !== 'keyDown' || input.isComposing === true || input.shift === true) return false;
  const mod = platform === 'darwin' ? input.meta === true && input.control !== true : input.control === true && input.meta !== true;
  if (!mod) return false;
  const key = String(input.key ?? ''), low = key.toLowerCase(), code = String(input.code ?? '');
  if (input.alt === true) return key === 'ArrowUp' || key === 'ArrowDown';
  // A Latin letter by its key (so a Dvorak Ctrl+V is never K), any other layout by its physical key.
  if (/^[a-z]$/.test(low)) return (letters as readonly string[]).includes(low);
  const physical = /^Key([A-Z])$/.exec(code)?.[1]?.toLowerCase();
  if (physical !== undefined) return (letters as readonly string[]).includes(physical);
  if (code !== '') return /^Digit[1-4]$/.test(code) || code === 'Comma' || key === ',' || key === 'Enter';
  return /^[1-4]$/.test(key) || key === ',' || key === 'Enter';
}

/** The part of a window's webContents the binding uses. */
export interface WorkspaceShortcutWindow {
  webContents: {
    on(event: 'before-input-event', listener: (event: { preventDefault(): void }, input: ChordInput) => void): unknown;
    setIgnoreMenuShortcuts(ignore: boolean): void;
  };
}

/** Keeps the default menu's accelerators away from the workspace's chords on `win`; a window that cannot take a listener binds nothing. */
export function bindWorkspaceShortcuts(win: WorkspaceShortcutWindow | null | undefined, platform: string): void {
  try {
    win?.webContents.on('before-input-event', (_event, input) => {
      try { win.webContents.setIgnoreMenuShortcuts(isWorkspaceChord(input, platform)); } catch { /* a destroyed window has no menu to ignore */ }
    });
  } catch { /* a window that cannot take a listener has no shortcuts */ }
}
