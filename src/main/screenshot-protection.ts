/**
 * The ONE answer to "can this computer keep a chat out of screenshots?" (MSGR-33.11-DESKTOP), main process only. The target rule
 * (MSGR-33.12-DESKTOP): true only on macOS and Windows, where the window's content protection applies; false on Linux and on
 * anything else. Until MSGR-33.12-DESKTOP lands that protection is not applied anywhere, so the answer is false for EVERY platform
 * ('darwin' and 'win32' become true there, in this one place): a chat whose requirement applies is locked on every computer.
 * Deliberately independent of media-protection.ts (whose reveal gate is the window's visibility, not a screenshot control).
 */
export function screenshotProtectionAvailable(platform: string): boolean {
  void platform; // MSGR-33.12-DESKTOP: darwin and win32 return true once their content protection is applied; no platform does yet.
  return false;
}
