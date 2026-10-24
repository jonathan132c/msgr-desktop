import { app, BrowserWindow, ipcMain, session } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nativeBoundary } from './native-boundary.js';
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
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) openWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
