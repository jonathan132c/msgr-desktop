import { BrowserWindow, MessageChannelMain, session, type Session } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mayNavigate, mayStoryVideoRequest, permissionDecision, windowOpenAction, windowPreferences } from './security.js';
import { createStoryVideo, type StoryVideoChannel, type StoryVideoOutput } from './story-video.js';

/** The ONE in-memory story video partition (no persist prefix), created and configured once, never the workspace's or voice's. */
export const storyVideoPartition = 'msgr-story-video';
let videoSession: Session | null = null;
function privateVideoSession(entry: string): Session {
  if (videoSession) return videoSession;
  const s = session.fromPartition(storyVideoPartition, { cache: false });
  s.setPermissionRequestHandler((_contents, _permission, callback) => callback(permissionDecision()));
  s.setPermissionCheckHandler(() => permissionDecision());
  s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayStoryVideoRequest(details.url, entry) }));
  videoSession = s;
  return s;
}

/**
 * The isolated story video decoder (MSGR-23.13-DESKTOP): a separate hidden sandboxed Chromium process with no account preload,
 * keys, store, credentials, file picker or network; it decodes the MP4 it is handed and plays its audio. One per shown video,
 * destroyed (muted first) on stop; the shared partition's storage cleared each time.
 */
export function electronStoryVideo(): StoryVideoOutput {
  const entry = pathToFileURL(fileURLToPath(new URL('../renderer/story-video.html', import.meta.url))).href;
  const privateSession = privateVideoSession(entry);
  const win = new BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session: privateSession,
    preload: fileURLToPath(new URL('../preload/story-video.cjs', import.meta.url)), backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
  const { port1, port2 } = new MessageChannelMain();
  let dead = false;
  const failures = new Set<() => void>();
  const fault = () => { if (!dead) for (const fn of failures) fn(); };
  win.webContents.setWindowOpenHandler(() => windowOpenAction());
  win.webContents.on('will-navigate', (event, target) => { if (!mayNavigate(target, entry)) { event.preventDefault(); fault(); } });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  win.webContents.on('render-process-gone', fault);
  win.webContents.on('did-fail-load', fault);
  win.on('closed', fault);
  const channel: StoryVideoChannel = {
    post: (value) => port1.postMessage(value),
    onMessage: (fn) => { port1.on('message', (event) => fn(event.data)); port1.start(); },
    onFailure: (fn) => { failures.add(fn); },
    stop: () => {
      if (dead) return;
      dead = true;
      try {
        if (!win.isDestroyed()) {
          try { if (!win.webContents.isDestroyed()) win.webContents.setAudioMuted(true); } finally { win.destroy(); }
        }
      } finally {
        port1.close(); port2.close(); failures.clear();
        void privateSession.clearStorageData().catch(() => undefined);
      }
    },
  };
  const output = createStoryVideo(channel, (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); });
  win.webContents.once('did-finish-load', () => { if (!dead) win.webContents.mainFrame.postMessage('story-video.port', null, [port2]); });
  void win.loadURL(entry).catch(fault);
  return output;
}
