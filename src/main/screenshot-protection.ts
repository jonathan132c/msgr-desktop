/**
 * The ONE answer to "can this computer keep a chat out of screenshots?" (MSGR-33.11-DESKTOP, MSGR-33.12-DESKTOP), main process only.
 * True only on macOS and Windows, where the window's content protection (screenshot-window.ts, BrowserWindow.setContentProtection)
 * applies; false on Linux and on anything else, where a chat whose requirement applies stays locked.
 * Deliberately independent of media-protection.ts (whose reveal gate is the window's visibility, not a screenshot control).
 */
export function screenshotProtectionAvailable(platform: string): boolean {
  return platform === 'darwin' || platform === 'win32';
}
