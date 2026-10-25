import { app, BrowserWindow, ipcMain, safeStorage, session } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeviceStore, type DeviceStoreOpenResult } from './device-store.js';
import { nativeBoundary } from './native-boundary.js';
import { electronSecretStore } from './secret-store.js';
import { capabilities, dispatchCapability, mayNavigate, mayRequest, permissionDecision, windowOpenAction,
  windowPreferences } from './security.js';

app.enableSandbox();
let mainWindow: BrowserWindow | null = null;
const entrypoint = pathToFileURL(fileURLToPath(new URL('../renderer/index.html', import.meta.url))).href;
// The only directory the request filter serves file: loads from (index.html and shell.css).
const rendererRoot = new URL('./', entrypoint).href;
// The sandboxed preload only bridges window.msgr.invoke over the reviewed capability channels (MSGR-12.1-DESKTOP).
const preload = fileURLToPath(new URL('../preload/preload.cjs', import.meta.url));
for (const channel of Object.keys(capabilities)) {
  ipcMain.handle(channel, (event, payload: unknown) => dispatchCapability(nativeBoundary,
    { senderUrl: event.senderFrame?.url ?? '', entrypoint, channel, payload }));
}
// The encrypted device store (MSGR-12.4-DESKTOP) is main-process only: no renderer capability reaches it. Its key is
// wrapped by the OS secret store; a failed open is a closed, recoverable state (the window still opens, nothing falls
// back to plaintext or a file key) and the next deviceStore() call retries the open.
let deviceStoreOpen: Promise<DeviceStoreOpenResult> | null = null;
export function deviceStore(): Promise<DeviceStoreOpenResult> {
  const previous = deviceStoreOpen ?? Promise.resolve(null);
  deviceStoreOpen = previous.then((result) => result?.ok ? result
    : openDeviceStore(app.getPath('userData'), electronSecretStore(safeStorage)));
  return deviceStoreOpen;
}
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
  void deviceStore();
  openWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) openWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('will-quit', () => { void deviceStoreOpen?.then((result) => { if (result.ok) result.store.close(); }); });
