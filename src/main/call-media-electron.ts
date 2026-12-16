import type electron from 'electron';
import type { Session, WebContents } from 'electron';
import { fileURLToPath } from 'node:url';
import type { IceServer, LegAnswer, MediaState } from './call.js';
import { createCallMediaLeg, type CallMediaLeg, type CallOutput } from './call-media.js';
import { callMediaPermission, mayCallMediaRequest } from './call-security.js';
import { mayNavigate, windowOpenAction, windowPreferences } from './security.js';

/**
 * MSGR-15.9-DESKTOP: the production media host of ONE call: a hidden, sandboxed BrowserWindow (src/renderer/call-media.html +
 * src/preload/call-media.cjs, its own private MessageChannelMain port, never the workspace's preload or registry) in ONE
 * in-memory, cache-less partition `msgr-call-media` (Electron never destroys a partition's session, so it is configured once
 * and its storage cleared after every call). Its permission handlers grant ONLY an audio-only media request from its own
 * bundled entrypoint's main frame while that host's call is authorized (camera, combined audio/video, foreign frames, other
 * documents and stopped hosts refused); only its own entrypoint and script load; no store, key, path or account credential
 * reaches it, only the call's TURN credential inside the offer / answer request. stop() mutes and destroys it synchronously.
 */
export const callMediaPartition = 'msgr-call-media';
type Runtime = Pick<typeof electron, 'BrowserWindow' | 'MessageChannelMain' | 'session'>;
export type CallHostOptions = Readonly<{ output?: CallOutput; microphone?: () => Promise<boolean> }>;

export function createElectronCallMedia(runtime: Runtime, options: CallHostOptions = {}) {
  const entry = new URL('../renderer/call-media.html', import.meta.url).href;
  const authorized = new Set<WebContents>();
  let callSession: Session | null = null;
  const privateSession = (): Session => {
    if (callSession) return callSession;
    const s = runtime.session.fromPartition(callMediaPartition, { cache: false });
    s.setPermissionRequestHandler((contents, permission, callback, details) => {
      const media = details as Electron.MediaAccessPermissionRequest;
      callback(callMediaPermission(authorized.has(contents) && contents.getURL() === entry, permission, entry, media.requestingUrl, media.isMainFrame === true, media.mediaTypes));
    });
    s.setPermissionCheckHandler((contents, permission, _origin, details) => callMediaPermission(contents !== null && authorized.has(contents)
      && contents.getURL() === entry, permission, entry, details.requestingUrl, details.isMainFrame === true, [details.mediaType]));
    s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayCallMediaRequest(details.url, entry) }));
    return (callSession = s);
  };
  return (events: { state(s: MediaState): void }): CallMediaLeg => {
    const s = privateSession();
    const win = new runtime.BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session: s,
      preload: fileURLToPath(new URL('../preload/call-media.cjs', import.meta.url)), backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
    const contents = win.webContents;
    const { port1, port2 } = new runtime.MessageChannelMain();
    let dead = false, delivered = false;
    const failures = new Set<() => void>(), queued: unknown[] = [];
    const fault = () => { if (!dead) for (const fn of failures) fn(); };
    contents.setWindowOpenHandler(() => windowOpenAction());
    contents.on('will-navigate', (event, target) => { if (!mayNavigate(target, entry)) { event.preventDefault(); fault(); } });
    contents.on('will-redirect', (event) => { event.preventDefault(); fault(); });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('render-process-gone', fault);
    contents.on('did-fail-load', fault);
    win.on('closed', fault);
    const leg = createCallMediaLeg({
      post: (value) => { if (delivered) port1.postMessage(value); else queued.push(value); },
      onMessage: (fn) => { port1.on('message', (event) => fn(event.data)); port1.start(); },
      onFailure: (fn) => { failures.add(fn); },
      stop: () => {
        if (dead) return;
        dead = true; authorized.delete(contents);
        try {
          if (!win.isDestroyed()) { try { if (!contents.isDestroyed()) contents.setAudioMuted(true); } finally { win.destroy(); } }
        } finally { port1.close(); port2.close(); failures.clear(); queued.length = 0; void s.clearStorageData().catch(() => undefined); }
      },
    }, (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); }, events, options.output ?? 'speaker');
    contents.once('did-finish-load', () => {
      if (dead) return;
      if (contents.mainFrame.url !== entry) { fault(); return; }
      authorized.add(contents);
      contents.mainFrame.postMessage('call-media.port', null, [port2]);
      delivered = true;
      for (const value of queued.splice(0)) port1.postMessage(value);
    });
    void win.loadURL(entry).catch(fault);
    // The OS microphone permission (macOS TCC) is asked before the host opens the microphone; refused = mic-denied, nothing opened.
    const microphone = options.microphone ?? (() => Promise.resolve(true));
    const guarded = async <T>(work: () => Promise<T>, denied: T): Promise<T> => ((await microphone().catch(() => false)) ? work() : denied);
    return Object.freeze({ ...leg,
      offer: (servers: readonly IceServer[]) => guarded<LegAnswer>(() => leg.offer(servers), { kind: 'denied' }),
      answer: (servers: readonly IceServer[], sdp: string) => guarded<LegAnswer>(() => leg.answer(servers, sdp), { kind: 'denied' }) });
  };
}
