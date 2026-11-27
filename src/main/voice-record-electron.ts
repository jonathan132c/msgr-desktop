import { BrowserWindow, MessageChannelMain, session, systemPreferences, type Session } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRecordMedia, type RecordChannel } from './voice-record-media.js';
import { mayNavigate, mayVoiceRecordRequest, recordPermission, windowOpenAction, windowPreferences } from './security.js';
import type { RecordEvents, RecordHost } from './voice-record.js';

/**
 * MSGR-14.13-DESKTOP: the production capture host. ONE in-memory, cache-less partition of its own (`msgr-voice-record`: never
 * the workspace's nor the playback host's `msgr-voice-media`), configured once for the app's lifetime and cleared after every
 * host; a hidden sandboxed BrowserWindow per recording / listing (voice-record.html + preload/voice-record.cjs), only its
 * own entrypoint loadable, no network, one MessageChannelMain port, destroyed (tracks stopped with it) on dispose. Its
 * session refuses every permission except `media` for audio from that entrypoint while the recorder `permits` it.
 */
export const recordPartition = 'msgr-voice-record';
let recordSession: Session | null = null;
let gate: (kind: 'request' | 'check') => boolean = () => false;
const entry = () => pathToFileURL(fileURLToPath(new URL('../renderer/voice-record.html', import.meta.url))).href;
function privateRecordSession(page: string): Session {
  if (recordSession) return recordSession;
  const s = session.fromPartition(recordPartition, { cache: false });
  s.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(recordPermission(permission, details.requestingUrl ?? '', 'mediaTypes' in details ? details.mediaTypes : ['unknown'], page, contents.getURL() === page && gate('request'))));
  s.setPermissionCheckHandler((contents, permission, _origin, details) =>
    recordPermission(permission, contents?.getURL() ?? '', details.mediaType === 'unknown' || details.mediaType === undefined ? undefined : [details.mediaType], page, gate('check')));
  s.setDevicePermissionHandler(() => false);
  s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayVoiceRecordRequest(details.url, page) }));
  recordSession = s;
  return s;
}
/** main.ts binds the recorder's permits() once; until then the capture session refuses everything. */
export function bindRecordPermission(permits: (kind: 'request' | 'check') => boolean): void { gate = permits; }
/**
 * The OS microphone permission, asked in context (a trusted start): macOS shows its own prompt once (askForMediaAccess,
 * NSMicrophoneUsageDescription); Windows answers from Settings > Privacy (a denial refuses); Linux has no OS gate here.
 */
export async function microphoneAccess(): Promise<boolean> {
  if (process.platform === 'darwin') return systemPreferences.getMediaAccessStatus('microphone') === 'granted' || systemPreferences.askForMediaAccess('microphone');
  if (process.platform === 'win32') return systemPreferences.getMediaAccessStatus('microphone') !== 'denied';
  return true;
}

export function electronRecordHost(events: RecordEvents): RecordHost {
  const page = entry();
  const privateSession = privateRecordSession(page);
  const win = new BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session: privateSession,
    preload: fileURLToPath(new URL('../preload/voice-record.cjs', import.meta.url)), backgroundThrottling: false } });
  const { port1, port2 } = new MessageChannelMain();
  let dead = false;
  const failures = new Set<() => void>();
  const fault = () => { if (!dead) for (const fn of failures) fn(); };
  win.webContents.setWindowOpenHandler(() => windowOpenAction());
  win.webContents.on('will-navigate', (event, target) => { if (!mayNavigate(target, page)) { event.preventDefault(); fault(); } });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  win.webContents.on('render-process-gone', fault);
  win.webContents.on('did-fail-load', fault);
  win.on('closed', fault);
  const channel: RecordChannel = {
    post: (value) => port1.postMessage(value),
    // The host closing its port (an encoder error, a broken capture) is a fault: it is never waited on.
    onMessage: (fn) => { port1.on('message', (event) => fn(event.data)); port1.on('close', fault); port1.start(); },
    onFailure: (fn) => { failures.add(fn); },
    stop: () => {
      if (dead) return;
      dead = true;
      // Destroying the renderer process ends its microphone tracks and drops its PCM / encoder heap.
      try { if (!win.isDestroyed()) win.destroy(); } finally {
        port1.close(); port2.close(); failures.clear();
        void privateSession.clearStorageData().catch(() => undefined);
      }
    },
  };
  const host = createRecordMedia(channel, (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); }, events);
  win.webContents.once('did-finish-load', () => { if (!dead) win.webContents.mainFrame.postMessage('voice-record.port', null, [port2]); });
  void win.loadURL(page).catch(fault);
  return host;
}
