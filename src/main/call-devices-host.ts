import type electron from 'electron';
import type { Session, WebContents } from 'electron';
import { fileURLToPath } from 'node:url';
import { windowOpenAction, windowPreferences } from './security.js';
import { callMediaPermission, mayCallMediaRequest } from './call-devices-security.js';
import { createCallProtocol, type HostEvents, type HostRequest } from './call-devices-media.js';
import { mediaKind, type CallKind, type CallPorts, type CallSelection } from './call-devices.js';

/**
 * The production call-device host (MSGR-15.14-DESKTOP): a hidden sandboxed window in ONE in-memory, cache-less partition
 * (`msgr-call-devices`, never the workspace's nor the voice recorder's), which lists devices (a watcher that reports every device
 * change) or acquires exactly a selection, over the private msgr-call-devices/1 channel. Its permission handlers grant only the
 * media types of its current purpose, from its own bundled entrypoint, while that purpose is authorized: a LISTING host is granted
 * checks (so labels read) and never a request; an ACQUIRING host is granted requests and checks for exactly its selection's media
 * types. Foreign frames, other documents and stale hosts are refused, and every request but its own two files is cancelled.
 * voice-record-host.ts is unchanged: it still refuses the camera. No store, key, credential, path or network authority.
 */
export const callDevicesPartition = 'msgr-call-devices';
const entry = new URL('../renderer/call-devices-media.html', import.meta.url).href;
type Runtime = Pick<typeof electron, 'BrowserWindow' | 'MessageChannelMain' | 'session' | 'systemPreferences'>;
type Purpose = { phase: 'listing' | 'loading' | 'acquiring'; granted: readonly string[] };
type Registry = Map<WebContents, Purpose>;

function hostSession(runtime: Runtime, authorized: Registry): Session {
  const s = runtime.session.fromPartition(callDevicesPartition, { cache: false });
  s.setPermissionRequestHandler((contents, permission, callback, details) => {
    const purpose = authorized.get(contents), media = details as Electron.MediaAccessPermissionRequest;
    callback(callMediaPermission(purpose?.phase === 'acquiring' && contents.getURL() === entry, permission, entry, media.requestingUrl,
      media.isMainFrame === true, media.mediaTypes, purpose?.granted ?? []));
  });
  s.setPermissionCheckHandler((contents, permission, _origin, details) => {
    const purpose = contents ? authorized.get(contents) : undefined;
    return callMediaPermission(contents !== null && (purpose?.phase === 'listing' || purpose?.phase === 'acquiring') && contents.getURL() === entry,
      permission, entry, details.requestingUrl, details.isMainFrame === true, [details.mediaType], purpose?.granted ?? []);
  });
  s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayCallMediaRequest(details.url, entry) }));
  return s;
}

function openHost(runtime: Runtime, session: Session, authorized: Registry, request: HostRequest, granted: readonly string[], events: HostEvents,
  authorize?: () => Promise<boolean>) {
  const win = new runtime.BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session,
    preload: fileURLToPath(new URL('../preload/call-devices-media.cjs', import.meta.url)), backgroundThrottling: false } });
  const contents = win.webContents;
  const { port1, port2 } = new runtime.MessageChannelMain();
  let delivered = false;
  authorized.set(contents, { phase: request.kind === 'list' ? 'listing' : 'loading', granted });
  const host = createCallProtocol({
    post: (value) => {
      if (!delivered) { contents.mainFrame.postMessage('call-devices-media.port', null, [port2]); delivered = true; }
      port1.postMessage(value);
    },
    dispose: () => {
      authorized.delete(contents);
      try {
        // An acquiring renderer can still own a microphone or camera even after permission was revoked: kill its process.
        if (request.kind === 'acquire' && delivered && !contents.isDestroyed() && !contents.isCrashed()) contents.forcefullyCrashRenderer();
      } finally {
        try { if (!win.isDestroyed()) win.destroy(); } finally { port1.close(); port2.close(); }
      }
    },
  }, request, events);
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
        if (!(await authorize()) || authorized.get(contents)?.phase !== 'loading') return false;
        authorized.set(contents, { phase: 'acquiring', granted });
        return true;
      }));
    } catch { fail(); }
  });
  void win.loadURL(entry).catch(fail);
  return host;
}

const mediaOf = (selection: CallSelection): string[] => [...(selection.microphone !== null ? ['audio'] : []),
  ...(selection.camera !== null ? ['video'] : []), ...(selection.speaker !== '' ? ['speaker'] : [])];

export function createElectronCallDevices(runtime: Runtime): Pick<CallPorts, 'list' | 'ask' | 'acquire'> {
  let session: Session | undefined;
  const authorized: Registry = new Map();
  const open = (request: HostRequest, granted: readonly string[], events: HostEvents, authorize?: () => Promise<boolean>) =>
    openHost(runtime, session ??= hostSession(runtime, authorized), authorized, request, granted, events, authorize);
  const consent = async (kind: 'microphone' | 'camera') => process.platform !== 'darwin' || runtime.systemPreferences.askForMediaAccess(kind);
  return {
    // The OS consent is asked only for a capture kind, only in context (the user's click on Settings > Calls).
    ask: (kind: CallKind) => kind === 'speaker' ? Promise.resolve(true) : consent(kind),
    list: (kind, events, signal) => {
      const host = open({ kind: 'list', device: mediaKind[kind] }, [kind === 'camera' ? 'video' : 'audio'],
        { devices: events.devices, failed: (state) => events.failed(state === 'denied' ? 'denied' : 'failed') });
      if (signal.aborted) host.dispose(); else signal.addEventListener('abort', () => host.dispose(), { once: true });
    },
    acquire: (selection, events) => {
      const host = open({ kind: 'acquire', selection }, mediaOf(selection), events, async () =>
        (selection.microphone === null || await consent('microphone')) && (selection.camera === null || await consent('camera')));
      return { dispose: host.dispose };
    },
  };
}
