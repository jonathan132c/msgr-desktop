'use strict';
// MSGR-15.11-DESKTOP: the preload of the call's OWN window (src/renderer/call-window.html). Sandboxed preloads cannot be ESM, hence CommonJS.
// It exposes ONE frozen request function, window.msgr.invoke, over the call window's closed channel list ONLY (main's callWindowChannels in
// call-security.ts, which bindWorkspaceCapabilities enforces again per sender; test/call-window-capability.test.mjs pins this list to it): the
// call's state / peer / end / mute / video area, the return-to-chat action, and the camera pickers' listing. Nothing else of the workspace's
// registry is reachable from here, and call.place / call.accept (the microphone) never are.
// call.camera, call.switchCamera and calls.allow open a device, so (as the workspace preload's) the generic invoke refuses them and they leave
// ONLY through this file's trusted listeners: a trusted press or Enter / Space on #call-camera (call:trusted-camera, ONE route per press), a
// trusted press or key on a row of #call-cameras (call:trusted-switch-camera) and the one consent a trusted click on #call-camera-choose
// opens (calls:trusted-allow, camera only, within a second of the click). Raise hand has NO listener and NO channel here (no 1:1 wire form for a
// raised hand exists): its button is rendered disabled.
// MSGR-15.12-DESKTOP: screen sharing opens the OS's screen-recording consent and then captures, so (as the camera) its two opening channels leave ONLY
// through this file: call.shareList (the picker's listing) is mapped by the generic invoke to call:trusted-share-list only within a second of a trusted
// click on an ENABLED #call-share that is not already sharing, and a trusted press or Enter / Space on a row of #call-share-sources sends
// call:trusted-share {ref} (a 32-hex ref only), then dispatches `call-trusted` on the list. call.share itself is NOT in the generic list. The generic list
// carries call.shareSource (a bounded row read) and call.shareStop (Stop sharing and Cancel: nothing opens). No source id, label or thumbnail is held here.
const { contextBridge, ipcRenderer } = require('electron');
const channels = Object.freeze(['call.status', 'call.peer', 'call.end', 'call.mute', 'call.videoArea', 'call.window', 'calls.devices', 'calls.device', 'lock.status', 'lock.unlock', 'lock.now',
  'call.shareSource', 'call.shareStop']);
let gesture = { at: 0 }, shareGesture = { at: 0 };
document.addEventListener('click', (event) => {
  const target = event.target, control = target?.id === 'call-share' ? target : target?.closest?.('#call-share') ?? null;
  shareGesture = event.isTrusted && control !== null && !control.disabled && control.getAttribute('aria-pressed') !== 'true' ? { at: Date.now() } : { at: 0 };
}, true);
const listShare = () => {
  const { at } = shareGesture;
  shareGesture = { at: 0 };
  return Date.now() - at < 1000 ? ipcRenderer.invoke('call:trusted-share-list', {}) : Promise.reject(new Error('capability refused'));
};
document.addEventListener('click', (event) => {
  gesture = event.isTrusted && event.target?.id === 'call-camera-choose' && event.target.getAttribute('aria-expanded') !== 'true' ? { at: Date.now() } : { at: 0 };
}, true);
const allowCamera = (payload) => {
  const { at } = gesture;
  gesture = { at: 0 };
  return payload?.kind === 'camera' && Date.now() - at < 1000
    ? ipcRenderer.invoke('calls:trusted-allow', { kind: 'camera' }) : Promise.reject(new Error('capability refused'));
};
contextBridge.exposeInMainWorld('msgr', Object.freeze({ invoke: (channel, payload) => (channel === 'calls.allow' ? allowCamera(payload)
  : channel === 'call.shareList' ? listShare()
  : channels.includes(channel) ? ipcRenderer.invoke(channel, payload) : Promise.reject(new Error('capability refused'))) }));

// A trusted primary-button press or Enter / Space on `control` itself, then its trusted click: `run` (the workspace preload's rule).
function trustedActivation(control, run) {
  let pressed = '';
  document.addEventListener('pointerdown', (event) => {
    pressed = event.isTrusted && event.button === 0 && event.composedPath()[0] === control ? 'pointer' : '';
  }, true);
  document.addEventListener('pointerup', (event) => {
    if (pressed === 'pointer') pressed = event.isTrusted && event.composedPath()[0] === control ? 'click' : '';
  }, true);
  document.addEventListener('keydown', (event) => {
    pressed = event.isTrusted && event.target === control && (event.key === 'Enter' || event.key === ' ') ? 'click' : '';
  }, true);
  document.addEventListener('pointercancel', () => { pressed = ''; }, true);
  control.addEventListener('blur', () => { pressed = ''; });
  control.addEventListener('click', (event) => {
    if (!event.isTrusted || pressed !== 'click') return;
    pressed = '';
    if (control.hidden || control.disabled || document.hidden) return;
    run();
  }, true);
}

document.addEventListener('DOMContentLoaded', () => {
  const camera = document.getElementById('call-camera'), cameras = document.getElementById('call-cameras');
  const answered = (control) => () => control.dispatchEvent(new Event('call-trusted'));
  if (camera) trustedActivation(camera, () => {
    void ipcRenderer.invoke('call:trusted-camera', { on: camera.dataset.camera !== 'on' }).then(answered(camera), answered(camera));
  });
  if (cameras) {
    const pick = (event) => {
      const row = event.target?.closest?.('.call-camera-option');
      const ref = row?.dataset.ref;
      if (!event.isTrusted || !row || !cameras.contains(row) || !/^[0-9a-f]{32}$/.test(ref || '') || document.hidden) return;
      void ipcRenderer.invoke('call:trusted-switch-camera', { ref }).then(answered(cameras), answered(cameras));
    };
    cameras.addEventListener('click', pick, true);
    cameras.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') pick(event); }, true);
  }
  const sources = document.getElementById('call-share-sources');
  if (sources) {
    const choose = (event) => {
      const row = event.target?.closest?.('.call-share-option');
      const ref = row?.dataset.ref;
      if (!event.isTrusted || !row || !sources.contains(row) || !/^[0-9a-f]{32}$/.test(ref || '') || document.hidden) return;
      void ipcRenderer.invoke('call:trusted-share', { ref }).then(answered(sources), answered(sources));
    };
    sources.addEventListener('click', choose, true);
    sources.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') choose(event); }, true);
  }
}, { once: true });
