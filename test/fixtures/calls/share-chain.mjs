// TEST BUILD ONLY (MSGR-15.12-DESKTOP): the screen-share chain, every link PRODUCTION code over a fake Electron runtime:
//   call.ts (createCall) -> call-video.ts (bindCallMedia) -> call-media-electron.ts (createElectronCallMedia: grants, the display request handler,
//   the crash-on-stop rule) -> its private port bridged (a MessageChannelMain fake) into the media realm running the PRODUCTION call-media.js
//   (fixtures/calls/media-realm.mjs), plus call-share.ts (createShareController) over call-share-electron.ts (createElectronShare), the call window factory
//   (createElectronCallWindows: the ONE screen-lock binding and app-lock subscription) and call-boundary.ts (the call.* handlers).
// What is faked is only what Electron / Chromium own: the BrowserWindow / WebContentsView objects (recording content protection, crashes, closes), the
// session whose display-media handler the realm's getDisplayMedia is ROUTED THROUGH (so "only the chosen source" is proved end to end: a null answer is
// a NotAllowedError in the page), desktopCapturer's listing, the OS screen-recording consent, powerMonitor's lock events and the app lock. Nothing sleeps:
// every wait is a bounded turn loop on the signal itself.
import { createElectronCallMedia } from '../../../dist/main/call-media-electron.js';
import { createElectronCallWindows } from '../../../dist/main/call-window-electron.js';
import { createCallWindows } from '../../../dist/main/call-window.js';
import { createElectronShare } from '../../../dist/main/call-share-electron.js';
import { createShareController, shareDecision } from '../../../dist/main/call-share.js';
import { bindCallMedia } from '../../../dist/main/call-video.js';
import { callBoundary } from '../../../dist/main/call-boundary.js';
import { harness } from '../call-devices/harness.mjs';
import { domError, loadMediaHost } from './media-realm.mjs';
import { callPorts, createCall, peerAci, rowRef, sdp } from './state.mjs';

export const callId = '3f2b8c1d-4e5a-4b6c-9d7e-8f9a0b1c2d3e';
export const entry = new URL('../../../dist/renderer/call-media.html', import.meta.url).href;
export const videoSdp = (byte = 'AB') => `${sdp({ byte })}m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\na=rtpmap:96 VP8/90000\r\n`;
/** What the OS lists: two screens' worth of sources, one window of another application and Messenger's own two windows (never to be offered). */
export const osSources = Object.freeze([{ id: 'screen:1:0', name: 'Entire screen' }, { id: 'window:42:0', name: 'Quarterly plan' },
  { id: 'window:1:0', name: 'Messenger' }, { id: 'window:900:0', name: 'Call' }]);
export const turns = async (condition, name, limit = 400) => {
  for (let turn = 0; turn < limit; turn++) { if (await condition()) return; await new Promise((resolve) => setImmediate(resolve)); }
  throw new Error(`timed out waiting for: ${name}`);
};

export async function shareChain({ platform = 'darwin', consent = 'granted', allow = false, protectedNow = false, callShielded = false, listing = osSources, productionDecision = false,
  surfaceFor = (id) => (id.startsWith('screen:') ? 'monitor' : 'window') } = {}) {
  const d = harness();
  for (const kind of ['microphone', 'speaker', 'camera']) { await d.open(kind); await d.pick(kind, 1); }
  const state = { screenLocked: false, appLocked: false, protectedNow, callShielded, consent, listing, sourceRequests: [], displayAsks: 0, displayAnswers: [], crashes: 0, platform };
  const realm = await loadMediaHost({ devices: { video: { 'raw-cam-b': 'raw-cam-b' } }, localSdp: () => videoSdp(),
    display: async () => {
      state.displayAsks++;
      const view = views.at(-1);
      return new Promise((resolve) => handlers.display({ frame: state.frame ?? view.webContents.mainFrame, videoRequested: true, audioRequested: false, securityOrigin: 'file://', userGesture: false },
        (streams) => {
          state.displayAnswers.push(streams);
          if (!streams) { resolve(domError('NotAllowedError')); return; }
          resolve({ deviceId: streams.video.id, surface: surfaceFor(streams.video.id) });
        }));
    } });
  const views = [], handlers = {};
  const session = { setPermissionRequestHandler: (fn) => { handlers.request = fn; }, setPermissionCheckHandler: (fn) => { handlers.check = fn; },
    setDisplayMediaRequestHandler: (fn) => { handlers.display = fn; }, webRequest: { onBeforeRequest() {} } };
  class WebContentsView {
    constructor() {
      const once = {};
      const contents = { destroyed: false, crashed: false, crashes: 0, closed: 0, getURL: () => entry, isDestroyed: () => contents.destroyed, isCrashed: () => contents.crashed,
        setWindowOpenHandler() {}, on() {}, once: (name, fn) => { once[name] = fn; }, setAudioMuted() {}, mainFrame: { url: entry, postMessage() {} },
        loadURL: () => { queueMicrotask(() => once['did-finish-load']?.()); return Promise.resolve(); },
        forcefullyCrashRenderer() { contents.crashes++; contents.crashed = true; state.crashes++; }, close() { contents.closed++; contents.destroyed = true; } };
      this.webContents = contents; this.visible = false; views.push(this);
    }
    setBounds() {} setVisible(v) { this.visible = v; } setBorderRadius() {}
  }
  class MessageChannelMain {
    constructor() {
      const listeners = [];
      this.port1 = { postMessage: (value) => realm.deliver(value), on: (name, fn) => { if (name === 'message') listeners.push(fn); }, start() {}, close() {} };
      realm.hooks.push((value) => { for (const fn of listeners) fn({ data: value }); });
      this.port2 = { close() {} };
    }
  }
  const media = createElectronCallMedia({ BrowserWindow: class {}, MessageChannelMain, WebContentsView, session: { fromPartition: () => session } },
    { microphone: () => Promise.resolve(true), camera: () => Promise.resolve(true), window: () => windows.current(), allowed: () => windows.mayReveal() === true });

  // The call window's Electron: a BrowserWindow recording its content protection, and powerMonitor's lock events.
  const monitor = { listeners: {}, getSystemIdleState: () => 'active', on(name, fn) { (monitor.listeners[name] ??= []).push(fn); },
    emit(name) { for (const fn of monitor.listeners[name] ?? []) fn(); } };
  const made = [], protection = [];
  class BrowserWindow {
    constructor() {
      this.destroyed = false; this.visible = false; this.minimized = false; this.handlers = {};
      this.webContents = { setWindowOpenHandler() {}, on() {}, loadURL: () => Promise.resolve(), getZoomFactor: () => 1 };
      this.contentView = { addChildView() {}, removeChildView() {} };
      made.push(this);
    }
    setContentProtection(on) { protection.push(on); }
    getMediaSourceId() { return 'window:900:0'; }
    getContentSize() { return [960, 660]; }
    show() { this.visible = true; for (const fn of this.handlers.show ?? []) fn(); }
    hide() { this.visible = false; for (const fn of this.handlers.hide ?? []) fn(); }
    minimize() { this.minimized = true; for (const fn of this.handlers.minimize ?? []) fn(); }
    restore() { this.minimized = false; for (const fn of this.handlers.restore ?? []) fn(); }
    focus() {} isFocused() { return true; } isVisible() { return this.visible; } isMinimized() { return this.minimized; } isDestroyed() { return this.destroyed; }
    on(event, fn) { (this.handlers[event] ??= []).push(fn); } once(event, fn) { this.on(event, fn); }
    close() { this.destroyed = true; for (const fn of this.handlers.closed ?? []) fn(); } destroy() { this.close(); }
  }
  const appSubscribers = [];
  const appLock = { locked: () => state.appLocked, subscribe: (fn) => { appSubscribers.push(fn); }, bindWindow() {} };
  const workspace = { isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' };

  // The call, the controller and the boundary: production.
  const f = callPorts();
  const adapter = createElectronShare({ desktopCapturer: { getSources: async (options) => { state.sourceRequests.push(options); return [...state.listing]; } },
    systemPreferences: { getMediaAccessStatus: (type) => { if (type !== 'screen') throw new Error(`asked ${type}`); return typeof state.consent === 'function' ? state.consent() : state.consent; } } },
  { platform, windows: () => [workspace, windows.current()] });
  const timers = [];
  let refs = 0;
  const decision = productionDecision ? shareDecision({ app: { version: '0.0.0' } }) : () => ({ allow: state.allow ?? allow, reason: (state.allow ?? allow) ? 'certified' : 'uncertified' });
  const shares = createShareController({ list: () => adapter.list(), consent: () => adapter.consent(), ownSources: () => adapter.ownSources(), decision,
    protectedNow: () => state.protectedNow || state.callShielded, locked: () => state.screenLocked || appLock.locked(),
    timer: (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; }, refs: () => (++refs).toString(16).padStart(32, '0') });
  const call = createCall({ ...f.ports, media: bindCallMedia({ devices: d.service, host: media, share: shares }) });
  const windows = createCallWindows({ call, focusMain() {},
    create: createElectronCallWindows({ BrowserWindow, powerMonitor: monitor }, { linked: () => true, protectCamera: () => call.protectCamera(), shielded: () => state.callShielded,
      protectable: () => platform !== 'linux', certified: () => true, /* MSGR-16.3: a controlled fixture proving the share policy, never evidence */ lockShare: () => call.protectShare('locked'), appLock }) });
  const boundary = callBoundary(() => call, () => ({}), windows, () => shares);
  const status = () => boundary['call.status']({});

  /** An outgoing VIDEO call carried to in-call with its camera on: placed, answered, media connected. */
  async function connect() {
    if (await call.place(rowRef, { video: true }) !== true) throw new Error(`the call was not placed: ${call.view().state}`);
    call.received(peerAci, { callId, type: 'answer', video: true, sdp: videoSdp('CD') }, f.clock.now);
    await turns(() => call.view().state === 'connecting' && realm.posted.some((m) => m.kind === 'done'), 'the answer is applied by the page');
    realm.connect();
    await turns(() => call.view().state === 'in-call', 'in-call');
    await turns(() => call.view().camera === 'on', 'the camera is on');
  }
  /** The user's Share screen press then a row: the listing, the row of `kind`, its ref, call.share. Answers the share word (and the listing's state). */
  async function startShare(kind = 'display') {
    const list = await boundary['call.shareList']({});
    if (list.state !== 'ready') return { list, rows: [], answer: null };
    const rows = [];
    for (let index = 0; index < list.count; index++) rows.push(await boundary['call.shareSource']({ index }));
    const row = rows.find((r) => r.kind === kind);
    const answer = row ? await boundary['call.share']({ ref: row.ref }) : null;
    return { list, rows, row, answer };
  }
  const displayTrack = () => realm.displayTracks.at(-1);
  const videoSender = () => realm.senders[0];
  return { d, f, call, windows, boundary, status, shares, realm, state, views, handlers, session, monitor, made, protection, appSubscribers, appLock, timers, connect, startShare,
    displayTrack, videoSender, hangups: () => f.sent.filter((s) => s.doc.type === 'hangup'),
    lockScreen: () => { state.screenLocked = true; monitor.emit('lock-screen'); }, unlockScreen: () => { state.screenLocked = false; monitor.emit('unlock-screen'); },
    lockApp: () => { state.appLocked = true; for (const fn of appSubscribers) fn(true); }, unlockApp: () => { state.appLocked = false; for (const fn of appSubscribers) fn(false); },
    expireListing: () => { for (const t of timers.splice(0)) if (!t.cancelled) t.fn(); } };
}
