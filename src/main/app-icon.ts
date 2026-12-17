// The app icon (light / dark by the OS appearance): the macOS dock icon, else the window's icon. Split out of main.ts
// unchanged for the size gate; main.ts sets it once at launch, on every nativeTheme update and on each window it opens.
import { app, nativeTheme, type BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';

export const appIconPath = (): string => fileURLToPath(new URL(
  nativeTheme.shouldUseDarkColors ? '../assets/app-icon-dark.png' : '../assets/app-icon-light.png', import.meta.url));
export function updateAppIcon(window: BrowserWindow | null): void {
  if (app.dock) app.dock.setIcon(appIconPath());
  else window?.setIcon(appIconPath());
}
