import { BrowserWindow, MessageChannelMain, session, type Session } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createVoiceMedia, type VoiceChannel } from './voice-media.js';
import { mayNavigate, mayVoiceMediaRequest, permissionDecision, windowOpenAction, windowPreferences } from './security.js';
import type { VoiceOutput } from './voice-playback.js';

/** The ONE in-memory voice partition (no persist prefix): Electron never destroys a partition's session, so every
 * play reuses this one instead of leaking a fresh BrowserContext + handlers per play. Never shared with the workspace. */
export const voicePartition = 'msgr-voice-media';
let voiceSession: Session | null = null;
function privateVoiceSession(entry: string): Session {
  if (voiceSession) return voiceSession;
  // In-memory, cache-less: no persistent cookies, cache or storage; handlers installed once for the app's lifetime.
  const s = session.fromPartition(voicePartition, { cache: false });
  s.setPermissionRequestHandler((_contents, _permission, callback) => callback(permissionDecision()));
  s.setPermissionCheckHandler(() => permissionDecision());
  s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayVoiceMediaRequest(details.url, entry) }));
  voiceSession = s;
  return s;
}

/** Separate sandboxed Chromium process: no account preload, keys, store, credentials, file picker or network. */
export function electronVoiceOutput(ended: () => void, failed: () => void): VoiceOutput {
  const entry = pathToFileURL(fileURLToPath(new URL('../renderer/voice-media.html', import.meta.url))).href;
  const privateSession = privateVoiceSession(entry);
  const win = new BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session: privateSession,
    preload: fileURLToPath(new URL('../preload/voice-media.cjs', import.meta.url)), backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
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
  const channel: VoiceChannel = {
    post: (value) => port1.postMessage(value),
    onMessage: (fn) => { port1.on('message', (event) => fn(event.data)); port1.start(); },
    onFailure: (fn) => { failures.add(fn); },
    stop: () => {
      if (dead) return;
      dead = true;
      // Main-process mute is requested synchronously even if the decoder is hung. Destruction drops its compressed/PCM heap.
      try {
        if (!win.isDestroyed()) {
          try { if (!win.webContents.isDestroyed()) win.webContents.setAudioMuted(true); } finally { win.destroy(); }
        }
      } finally {
        port1.close(); port2.close(); failures.clear();
        // The shared partition keeps nothing from one play to the next.
        void privateSession.clearStorageData().catch(() => undefined);
      }
    },
  };
  const output = createVoiceMedia(channel, (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); }, ended, failed);
  win.webContents.once('did-finish-load', () => { if (!dead) win.webContents.mainFrame.postMessage('voice-media.port', null, [port2]); });
  void win.loadURL(entry).catch(fault);
  return output;
}
