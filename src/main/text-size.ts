import { execFile } from 'node:child_process';

/**
 * The OS text-size setting (MSGR-16.5-DESKTOP AC2), main process only. Every renderer font size is a rem of the generated
 * tokens.css, so the window's Chromium default font size (webPreferences.defaultFontSize, the rem base) carries the OS
 * setting to all type at once: main.ts reads the setting each time it opens a window and passes defaultFontSizeFor(scale).
 *   - Windows 10/11: Settings > Accessibility > Text size, HKCU\Software\Microsoft\Accessibility TextScaleFactor (100..225 %;
 *     absent = 100 %).
 *   - Linux (GNOME, the Debian/Ubuntu first target): org.gnome.desktop.interface text-scaling-factor (0.5..3).
 *   - macOS: named gap. It has no system-wide text-size setting a third-party app can read (System Settings' Text size applies
 *     to the apps that adopt it), so the window keeps the 16 px default and Chromium's own zoom.
 * Any failure, an absent setting or a value outside the OS's own range reads as 1 (16 px), never a guess. The setting is read
 * with execFile (no shell) at the program's absolute system path (MSGR-11.162-DESKTOP), bounded by a timeout; a change applies to the next window opened (a relaunch). Nothing is logged
 * and nothing leaves the machine.
 */
export const baseFontSize = 16, textSizeReadTimeoutMs = 2000;
/** Runs one program (no shell) and resolves its stdout; rejects on any failure. */
export type TextSizeRun = (file: string, args: readonly string[]) => Promise<string>;

/** The `reg query ... /v TextScaleFactor` answer as a scale, or null when absent / malformed / outside 100..225 %. */
export function parseWindowsTextScale(out: string): number | null {
  const m = /^\s*TextScaleFactor\s+REG_DWORD\s+0x([0-9a-f]{1,8})\s*$/im.exec(out);
  if (!m) return null;
  const percent = parseInt(m[1] ?? '', 16);
  return percent >= 100 && percent <= 225 ? percent / 100 : null;
}
/** The `gsettings get ... text-scaling-factor` answer as a scale, or null when malformed / outside 0.5..3. */
export function parseGnomeTextScale(out: string): number | null {
  const text = out.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return value >= 0.5 && value <= 3 ? value : null;
}
/** The window's default font size (px) for an OS text scale; anything that is not a positive finite scale is 16. */
export function defaultFontSizeFor(scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? Math.round(baseFontSize * scale) : baseFontSize;
}
/** This OS's text scale through `run`; 1 on any failure, an off-range value or an OS without a readable setting. */
export async function osTextScale(platform: string, run: TextSizeRun): Promise<number> {
  try {
    if (platform === 'win32') return parseWindowsTextScale(await run('reg', ['query', 'HKCU\\Software\\Microsoft\\Accessibility', '/v', 'TextScaleFactor'])) ?? 1;
    if (platform === 'linux') return parseGnomeTextScale(await run('gsettings', ['get', 'org.gnome.desktop.interface', 'text-scaling-factor'])) ?? 1;
  } catch { /* the default size, never a guess */ }
  return 1;
}
/**
 * MSGR-11.162-DESKTOP: the absolute path of the one program each OS's read runs, so the unsandboxed main process never resolves a
 * bare name through the search path (or, on Windows, the current directory). reg on win32 from %SystemRoot%\System32 (a drive-rooted
 * value without `..` or path-illegal characters, else C:\Windows), gsettings on linux from /usr/bin (the Debian/Ubuntu first target;
 * elsewhere the run fails into the 16 px default). Any other platform / name throws: deny by default, never a guess.
 */
export function textSizeBinary(platform: string, file: string, env: Readonly<Record<string, string | undefined>>): string {
  if (platform === 'win32' && file === 'reg') {
    const root = env['SystemRoot'] ?? '';
    return `${/^[A-Za-z]:\\[^"*?<>|]*$/.test(root) && !root.includes('..') ? root.replace(/\\+$/, '') : 'C:\\Windows'}\\System32\\reg.exe`;
  }
  if (platform === 'linux' && file === 'gsettings') return '/usr/bin/gsettings';
  throw new Error('text size: no program');
}
/** The production runner: execFile of the absolute system path (textSizeBinary, resolved before any spawn), no shell, bounded. */
export const execTextSize: TextSizeRun = (file, args) => new Promise((resolve, reject) => {
  execFile(textSizeBinary(process.platform, file, process.env), [...args], { timeout: textSizeReadTimeoutMs, windowsHide: true, encoding: 'utf8' }, (error, stdout) => { if (error) reject(error); else resolve(stdout); });
});
