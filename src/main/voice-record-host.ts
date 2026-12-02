import type electron from 'electron';
import type { Session, WebContents } from 'electron';
import { fileURLToPath } from 'node:url';
import { mayRecordMediaRequest, voiceRecordPermission, windowOpenAction, windowPreferences } from './security.js';
import { createCaptureProtocol } from './voice-record-media.js';
import type { CaptureEvents, RecordPorts } from './voice-record.js';

export const voiceRecordPartition = 'msgr-voice-record';
const entry = new URL('../renderer/voice-record-media.html', import.meta.url).href;
type Runtime = Pick<typeof electron, 'BrowserWindow' | 'MessageChannelMain' | 'session' | 'systemPreferences'>;
type HostRegistry = Map<WebContents, 'listing' | 'loading' | 'capturing'>;

function captureSession(runtime: Runtime, authorized: HostRegistry): Session {
  const s = runtime.session.fromPartition(voiceRecordPartition, { cache: false });
  s.setPermissionRequestHandler((contents, permission, callback, details) => {
    const media = details as Electron.MediaAccessPermissionRequest;
    callback(voiceRecordPermission(authorized.get(contents) === 'capturing' && contents.getURL() === entry,
      permission, entry, media.requestingUrl, media.isMainFrame === true, media.mediaTypes));
  });
  s.setPermissionCheckHandler((contents, permission, _origin, details) => {
    const purpose = contents && authorized.get(contents);
    return voiceRecordPermission(contents !== null && (purpose === 'listing' || purpose === 'capturing') && contents.getURL() === entry,
      permission, entry, details.requestingUrl, details.isMainFrame === true, [details.mediaType]);
  });
  s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayRecordMediaRequest(details.url, entry) }));
  return s;
}

function openHost(runtime: Runtime, session: Session, authorized: HostRegistry, deviceId: string | null, events: CaptureEvents, authorize?: () => Promise<boolean>) {
  const win = new runtime.BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session,
    preload: fileURLToPath(new URL('../preload/voice-record-media.cjs', import.meta.url)), backgroundThrottling: false,
    autoplayPolicy: 'no-user-gesture-required' } });
  const contents = win.webContents;
  const { port1, port2 } = new runtime.MessageChannelMain();
  let delivered = false;
  authorized.set(contents, deviceId === null ? 'listing' : 'loading');
  const host = createCaptureProtocol({
    post: (value) => {
      if (!delivered) {
        contents.mainFrame.postMessage('voice-record-media.port', null, [port2]);
        delivered = true;
      }
      port1.postMessage(value);
    },
    dispose: (finished) => {
      authorized.delete(contents);
      try {
        // An unfinished renderer can still own a microphone, even after permission has been revoked.
        // Kill its process in the private capture partition without waiting for its script or audio thread.
        if (!finished && delivered && deviceId !== null && !contents.isDestroyed() && !contents.isCrashed()) {
          contents.forcefullyCrashRenderer();
        }
      } finally {
        try { if (!win.isDestroyed()) win.destroy(); } finally { port1.close(); port2.close(); }
      }
    },
  }, events, deviceId);
  const fail = () => host.failed('failed');
  contents.setWindowOpenHandler(() => windowOpenAction());
  contents.on('will-frame-navigate', (event) => { event.preventDefault(); fail(); });
  contents.on('will-redirect', (event) => { event.preventDefault(); fail(); });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('render-process-gone', fail);
  contents.on('did-fail-load', fail);
  win.on('closed', fail);
  port1.on('message', ({ data }) => host.receive(data));
  port1.start();
  contents.once('did-finish-load', () => {
    try {
      if (contents.mainFrame.url !== entry) { fail(); return; }
      host.loaded(authorize && (async () => {
        if (!(await authorize()) || authorized.get(contents) !== 'loading') return false;
        authorized.set(contents, 'capturing');
        return true;
      }));
    } catch { fail(); }
  });
  void win.loadURL(entry).catch(fail);
  return host.capture;
}

export function createElectronRecording(runtime: Runtime) {
  let session: Session | undefined;
  const authorized: HostRegistry = new Map();
  const open = (deviceId: string | null, events: CaptureEvents, authorize?: () => Promise<boolean>) =>
    openHost(runtime, session ??= captureSession(runtime, authorized), authorized, deviceId, events, authorize);
  const systemMicrophone = () => process.platform === 'darwin' ? runtime.systemPreferences.askForMediaAccess('microphone') : Promise.resolve(true);
  const capture = (id: string, events: CaptureEvents, authorize = systemMicrophone) => open(id, events, authorize);
  const list: RecordPorts['list'] = (devices, signal) => new Promise((resolve, reject) => {
    if (signal.aborted) { resolve(); return; }
    const settled = () => { signal.removeEventListener('abort', cancel); resolve(); };
    const cancel = () => { host.dispose(); settled(); };
    const failed = () => { signal.removeEventListener('abort', cancel); reject(new Error('microphones unavailable')); };
    const host = open(null, { ready: settled, failed, frame: () => undefined, devices });
    signal.addEventListener('abort', cancel, { once: true });
  });
  return { capture, list };
}

