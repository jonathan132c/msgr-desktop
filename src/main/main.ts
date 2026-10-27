import { app, BrowserWindow, ipcMain, session, shell } from 'electron';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nativeBoundary } from './native-boundary.js';
import { composeUpdater, loadReleaseConfig, releaseConfigFile } from './release-config.js';
import { capabilities, dispatchCapability, mayNavigate, mayRequest, permissionDecision, windowOpenAction,
  windowPreferences, type CapabilityHandlers } from './security.js';
import { updateBoundary } from './update-boundary.js';
import { fileStage, httpsFetch, openerInstall, systemTimer } from './update-ports.js';

app.enableSandbox();
let mainWindow: BrowserWindow | null = null;
const entrypoint = pathToFileURL(fileURLToPath(new URL('../renderer/index.html', import.meta.url))).href;
// The only directory the request filter serves file: loads from (index.html and shell.css).
const rendererRoot = new URL('./', entrypoint).href;
// The sandboxed preload only bridges window.msgr.invoke over the reviewed capability channels (MSGR-12.1-DESKTOP).
const preload = fileURLToPath(new URL('../preload/preload.cjs', import.meta.url));
// The production updater (MSGR-16.17-DESKTOP): main-process https fetch, userData staging, OS installer hand-off.
// Its trust root and feed come only from the validated build-time dist/release-config.json; a missing or invalid
// file leaves it unconfigured, so it never touches the network.
export const release = loadReleaseConfig(fileURLToPath(new URL(`../${releaseConfigFile}`, import.meta.url)));
export const updater = composeUpdater(release, { currentVersion: app.getVersion(), platform: `${process.platform}-${process.arch}`,
  fetch: httpsFetch(), stage: fileStage(join(app.getPath('userData'), 'pending-update')),
  install: openerInstall((path) => shell.openPath(path)), timer: systemTimer });
/** (Re)binds one ipcMain handler per registry channel to `handlers`, always through dispatchCapability(). */
export function serveCapabilities(handlers: CapabilityHandlers): void {
  for (const channel of Object.keys(capabilities)) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (event, payload: unknown) => dispatchCapability(handlers,
      { senderUrl: event.senderFrame?.url ?? '', entrypoint, channel, payload }));
  }
}
serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater) });
function openWindow(): void {
  mainWindow = new BrowserWindow({ width: 1120, height: 760, minWidth: 480,
    minHeight: 480, show: false, webPreferences: { ...windowPreferences(), preload } });
  mainWindow.webContents.setWindowOpenHandler(() => windowOpenAction());
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (!mayNavigate(target, entrypoint)) event.preventDefault();
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  void mainWindow.loadURL(entrypoint);
}
void app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(permissionDecision()));
  session.defaultSession.setPermissionCheckHandler(() => permissionDecision());
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayRequest(details.url, rendererRoot) }));
  openWindow();
  updater.start();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) openWindow(); });
});
app.on('before-quit', () => updater.stop());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
