import { BrowserWindow, MessageChannelMain, session, type Session } from 'electron';
import { fileURLToPath } from 'node:url';
import { mayNavigate, mayStoryVideoRequest, permissionDecision, windowOpenAction, windowPreferences } from './security.js';
import { createStoryVideo, type StoryVideo, type StoryVideoChannel } from './story-video.js';

export const storyVideoPartition = 'msgr-story-video';
const entry = new URL('../renderer/story-video.html', import.meta.url).href;
let isolatedSession: Session | undefined;

function privateSession(): Session {
  if (isolatedSession) return isolatedSession;
  const s = session.fromPartition(storyVideoPartition, { cache: false });
  s.setPermissionRequestHandler((_contents, _permission, callback) => callback(permissionDecision()));
  s.setPermissionCheckHandler(() => permissionDecision());
  s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayStoryVideoRequest(details.url, entry) }));
  isolatedSession = s;
  return s;
}

export function electronStoryVideo(bytes: Buffer): StoryVideo {
  const win = new BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session: privateSession(),
    preload: fileURLToPath(new URL('../preload/story-video.cjs', import.meta.url)), backgroundThrottling: false,
    autoplayPolicy: 'no-user-gesture-required' } });
  const { port1, port2 } = new MessageChannelMain();
  let dead = false;
  let failure: (() => void) | undefined;
  const fault = () => { if (!dead) failure?.(); };
  win.webContents.setWindowOpenHandler(() => windowOpenAction());
  win.webContents.on('will-navigate', (event, target) => { if (!mayNavigate(target, entry)) { event.preventDefault(); fault(); } });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  win.webContents.on('render-process-gone', fault);
  win.webContents.on('did-fail-load', fault);
  win.on('closed', fault);
  const channel: StoryVideoChannel = {
    post: (value) => port1.postMessage(value),
    onMessage: (fn) => { port1.on('message', (event) => fn(event.data)); port1.start(); },
    onFailure: (fn) => { failure = fn; },
    stop: () => {
      if (dead) return;
      dead = true;
      try {
        if (!win.isDestroyed()) {
          try { if (!win.webContents.isDestroyed()) win.webContents.setAudioMuted(true); } finally { win.destroy(); }
        }
      } finally { port1.close(); port2.close(); }
    },
  };
  const host = createStoryVideo(channel, bytes, (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  });
  win.webContents.once('did-finish-load', () => { if (!dead) win.webContents.mainFrame.postMessage('story-video.port', null, [port2]); });
  void win.loadURL(entry).catch(fault);
  return host;
}
