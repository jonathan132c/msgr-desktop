import { app, BrowserWindow, ipcMain, safeStorage, session } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDiagnosticsCipher, type DiagnosticsCipher } from './diagnostics-crypto.js';
import { startPrivateDiagnostics } from './diagnostics.js';
import { appendCrashRecord, loadConsent, migrateDiagnostics, saveConsent } from './diagnostics-store.js';
import { nativeBoundary } from './native-boundary.js';
import { capabilities, dispatchCapability, mayNavigate, mayRequest, permissionDecision, windowOpenAction,
  windowPreferences, type CapabilityHandlers } from './security.js';

app.enableSandbox();
// Private diagnostics (MSGR-16.15-DESKTOP): the only log path is the redacting logger, and crash reports are redacted
// crash records in userData, written only while the persisted consent is an explicit opt-in (a change applies at once,
// for main, renderer and child processes). Electron's crashReporter is never started: its minidumps are memory
// snapshots that no redaction can scrub, so no crash payload ever holds message content, names, keys, SDP or ICE.
let diagnostics: ReturnType<typeof startPrivateDiagnostics>;
let mainWindow: BrowserWindow | null = null;
const entrypoint = pathToFileURL(fileURLToPath(new URL('../renderer/index.html', import.meta.url))).href;
// The only directory the request filter serves file: loads from (index.html, its stylesheets and diagnostics.js).
const rendererRoot = new URL('./', entrypoint).href;
// The sandboxed preload only bridges window.msgr.invoke over the reviewed capability channels (MSGR-12.1-DESKTOP).
const preload = fileURLToPath(new URL('../preload/preload.cjs', import.meta.url));
function openWindow(): void {
  mainWindow = new BrowserWindow({ width: 1120, height: 760, minWidth: 480,
    minHeight: 480, show: false, webPreferences: { ...windowPreferences(), preload } });
  mainWindow.webContents.setWindowOpenHandler(() => windowOpenAction());
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (!mayNavigate(target, entrypoint)) event.preventDefault();
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    diagnostics.log('renderer.gone'); diagnostics.recordCrash('renderer.gone', { type: 'renderer', reason: details.reason, exitCode: details.exitCode });
  });
  mainWindow.webContents.on('did-fail-load', () => diagnostics.log('window.load-failed'));
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  void mainWindow.loadURL(entrypoint);
}
void app.whenReady().then(async () => {
  const profileDir = app.getPath('userData');
  let cipher: DiagnosticsCipher;
  try {
    cipher = await openDiagnosticsCipher(profileDir, safeStorage);
    migrateDiagnostics(profileDir, cipher);
  } catch {
    const refused = () => { throw new Error('diagnostics encryption unavailable'); };
    cipher = { encrypt: refused, decrypt: refused };
  }
  diagnostics = startPrivateDiagnostics({ proc: process, consent: loadConsent(profileDir, cipher),
    extra: { appVersion: app.getVersion(), platform: process.platform, arch: process.arch },
    save: (next) => saveConsent(profileDir, next, cipher), sink: (line) => { process.stderr.write(line + '\n'); },
    appendCrash: (line) => appendCrashRecord(profileDir, line, cipher), exit: (code) => app.exit(code) });
  const handlers: CapabilityHandlers = Object.freeze({ ...nativeBoundary, ...diagnostics.handlers });
  app.on('child-process-gone', (_event, details) => { diagnostics.log('child.gone'); diagnostics.recordCrash('child.gone', details); });

  for (const channel of Object.keys(capabilities)) {
    ipcMain.handle(channel, (event, payload: unknown) => dispatchCapability(handlers,
      { senderUrl: event.senderFrame?.url ?? '', entrypoint, channel, payload }));
  }

  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(permissionDecision()));
  session.defaultSession.setPermissionCheckHandler(() => permissionDecision());
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayRequest(details.url, rendererRoot) }));
  openWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) openWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
