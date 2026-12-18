import { BrowserWindow, MessageChannelMain, session, type Session } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mayNavigate, permissionDecision, windowOpenAction, windowPreferences } from './security.js';
import { createStoryVideo, mayStoryVideoRequest, type StoryVideo, type StoryVideoChannel } from './story-video.js';

/** The ONE in-memory story-video partition (no persist prefix, no cache): Electron never destroys a partition's session, so every
 * story reuses this one, and nothing (blob, cookie, cache) survives a stop. Never shared with the workspace or the voice host. */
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

/** A separate sandboxed, hidden Chromium process: no account preload, keys, store, credentials, file picker or network. */
function electronStoryVideoChannel(): StoryVideoChannel {
  const entry = pathToFileURL(fileURLToPath(new URL('../renderer/story-video-media.html', import.meta.url))).href;
  const privateSession = privateVideoSession(entry);
  const win = new BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session: privateSession,
    preload: fileURLToPath(new URL('../preload/story-video-media.cjs', import.meta.url)), backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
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
  win.webContents.once('did-finish-load', () => { if (!dead) win.webContents.mainFrame.postMessage('story-video-media.port', null, [port2]); });
  void win.loadURL(entry).catch(fault);
  return {
    post: (value) => {
      // Mute / unmute reach both the page's <video> and the process's own audio output.
      const command = typeof value === 'object' && value !== null ? (value as { command?: unknown }).command : undefined;
      if ((command === 'mute' || command === 'unmute') && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.setAudioMuted(command === 'mute');
      port1.postMessage(value);
    },
    onMessage: (fn) => { port1.on('message', (event) => fn(event.data)); port1.start(); },
    onFailure: (fn) => { failures.add(fn); },
    stop: () => {
      if (dead) return;
      dead = true;
      // Mute is requested synchronously even if the decoder is hung; destruction drops the compressed and decoded heap.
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
}

/** main.ts's one story playback: the pure controller over the Electron host and a real (unref'd) timer. */
export function electronStoryVideo(): StoryVideo {
  return createStoryVideo({ host: electronStoryVideoChannel, timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); } });
}
