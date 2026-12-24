/**
 * Start at login (MSGR-16.8-DESKTOP): ONE login registration per platform, and no extra background service anywhere. Pure over structural
 * ports (no electron import; main process only; nothing logs), so tests drive it with a fake app and file system.
 *   - macOS: app.setLoginItemSettings({openAtLogin, type: 'mainAppService'}), the app itself: never one of the other service types
 *     (those register a separate launch service, an extra background service).
 *   - Windows: app.setLoginItemSettings({openAtLogin, args: ['--msgr-background']}): the HKCU Run value only, no Task Scheduler entry.
 *   - Linux: ONE XDG autostart file $XDG_CONFIG_HOME/autostart/msgr-desktop.desktop (default ~/.config/autostart), written through a temp
 *     file then a rename, removed again when turned off. No service unit.
 * read() re-derives the OS's own state, never a remembered one. set() answers true only when that state now equals what was asked: a
 * registration the OS refuses, or that read back differently, is false (the caller reports `refused` and reverts the record).
 */
export const backgroundFlag = '--msgr-background', autostartFile = 'msgr-desktop.desktop';
export interface LoginSettings { openAtLogin: boolean; wasOpenedAtLogin?: boolean }
export interface LoginApp {
  setLoginItemSettings(options: { openAtLogin: boolean; type?: string; args?: string[] }): void;
  getLoginItemSettings(options?: { type?: string; args?: string[] }): LoginSettings;
}
export interface LoginFs {
  existsSync(path: string): boolean; mkdirSync(path: string, options: { recursive: true }): unknown;
  writeFileSync(path: string, data: string, options: { mode: number }): void; renameSync(from: string, to: string): void; rmSync(path: string, options: { force: true }): void;
}
export interface LoginPorts { platform: string; app: LoginApp; fs: LoginFs; env: Readonly<Record<string, string | undefined>>; home: string; execPath: string }
export interface LoginItem {
  /** This platform has a login registration this module knows (macOS, Windows, Linux). */
  supported(): boolean;
  /** The OS's own state now. */
  read(): boolean;
  /** Registers or removes it; true only when the OS state then reads as asked. */
  set(on: boolean): boolean;
  /** The OS says this process was started by the login item (macOS only: the other platforms carry the --msgr-background argument). */
  wasOpenedAtLogin(): boolean;
}

/**
 * A Desktop Entry Exec argument, in the spec's two layers (MSGR-11.292-DESKTOP nit 5). First the Exec quoting: double-quoted, with the quote,
 * backtick, dollar and backslash each escaped by a backslash. Then the string-type escape of the whole value, applied to that result (the
 * spec: the string escape is undone BEFORE the quoting rule is read), so every backslash is doubled; a literal backslash is four. `%` is
 * doubled last (a field code otherwise).
 */
const quote = (path: string): string => `"${path.replace(/[\\"$`]/g, (c) => `\\${c}`)}"`.replaceAll('\\', '\\\\').replaceAll('%', '%%');
/** A line break or any other control character would end the Exec line or the entry: such a path is refused, never written. */
const validExecPath = (path: string): boolean => !/[\u0000-\u001f\u007f]/.test(path);
const joinPath = (...parts: string[]): string => parts.join('/').replace(/\/{2,}/g, '/');

export function createLoginItem(ports: LoginPorts): LoginItem {
  const { platform, app, fs } = ports;
  const dir = joinPath(ports.env.XDG_CONFIG_HOME && ports.env.XDG_CONFIG_HOME.startsWith('/') ? ports.env.XDG_CONFIG_HOME : joinPath(ports.home, '.config'), 'autostart');
  const file = joinPath(dir, autostartFile);
  const entry = (): string => ['[Desktop Entry]', 'Type=Application', 'Name=Messenger', `Exec=${quote(ports.execPath)} ${backgroundFlag}`, 'Terminal=false', 'X-GNOME-Autostart-enabled=true', ''].join('\n');
  const supported = (): boolean => platform === 'darwin' || platform === 'win32' || platform === 'linux';
  const read = (): boolean => {
    try {
      if (platform === 'darwin') return app.getLoginItemSettings({ type: 'mainAppService' }).openAtLogin === true;
      if (platform === 'win32') return app.getLoginItemSettings({ args: [backgroundFlag] }).openAtLogin === true;
      if (platform === 'linux') return fs.existsSync(file);
    } catch { /* an unreadable OS state is not a registration */ }
    return false;
  };
  return Object.freeze({
    supported, read,
    set: (on: boolean): boolean => {
      if (typeof on !== 'boolean' || !supported()) return false;
      try {
        if (platform === 'darwin') app.setLoginItemSettings({ openAtLogin: on, type: 'mainAppService' });
        else if (platform === 'win32') app.setLoginItemSettings({ openAtLogin: on, args: [backgroundFlag] });
        else if (on) {
          if (!validExecPath(ports.execPath)) return false;
          fs.mkdirSync(dir, { recursive: true });
          const temp = `${file}.tmp`;
          fs.writeFileSync(temp, entry(), { mode: 0o644 });
          fs.renameSync(temp, file);
        } else { fs.rmSync(file, { force: true }); fs.rmSync(`${file}.tmp`, { force: true }); }
      } catch { return false; }
      return read() === on;
    },
    wasOpenedAtLogin: (): boolean => { try { return platform === 'darwin' && app.getLoginItemSettings({ type: 'mainAppService' }).wasOpenedAtLogin === true; } catch { return false; } },
  });
}
