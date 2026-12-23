// TEST BUILD ONLY (MSGR-15.10-DESKTOP): the PRODUCTION private call media host script (src/renderer/call-media.js) run verbatim in a vm
// realm over fakes of exactly the platform surface it touches: navigator.mediaDevices.getUserMedia (scripted per call: a device, a
// thrown NotAllowedError / NotFoundError, or a gate the test opens later), RTCPeerConnection (senders that record replaceTrack),
// MediaStream, tracks that record stop() / readyState / getSettings().deviceId, the <video> / <audio> elements' srcObject / setSinkId,
// the self tile's pointer and keyboard events and its measured rectangle (left / top written by the script, clamped to a 320 x 240
// page). The private port is a recording fake: `send(command)` posts as main does and resolves with the reply of that request id.
// Nothing sleeps: every wait is a promise the script resolves, bounded and named.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const protocol = 'msgr-call-media/1';
export const page = Object.freeze({ width: 320, height: 240, tile: Object.freeze({ width: 104, height: 139 }) });
export async function within(promise, name, ms = 3000) {
  let timeout;
  try { return await Promise.race([promise, new Promise((_r, reject) => { timeout = setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms); timeout.unref(); })]); }
  finally { clearTimeout(timeout); }
}
/** Waits on a signal by turns of the event loop, BOUNDED (a loop that never ends would keep a failing run alive): resolves when `condition()` holds, else rejects naming it. */
export async function turns(condition, name, limit = 400) {
  for (let turn = 0; turn < limit; turn++) { if (condition()) return; await new Promise((resolve) => setImmediate(resolve)); }
  throw new Error(`timed out waiting for: ${name}`);
}
export const domError = (name) => Object.assign(new Error(name), { name });

// MSGR-15.12-DESKTOP: screen share. `display` is the scripted answer of navigator.mediaDevices.getDisplayMedia: a function (constraints) -> {deviceId, surface}
// (a display track that reports them), an Error to throw, or a promise of either; absent = a NotAllowedError (nothing was granted). `localSdp` (a string or a
// function) is what the fake peer connection's createOffer / createAnswer answer, so a test that runs the PRODUCTION call state machine over this realm gets a
// description that passes call.ts's secureSdp / relay check. `connect()` moves the fake peer connection to `connected` as Chromium would, and `deliver(value)` is
// main's side of the private port (the chain fixture bridges main's MessageChannelMain port to it); `posted` hooks see every message the page posts.
export async function loadMediaHost({ devices = {}, sinkFails = false, localSdp = null, display = null } = {}) {
  const source = await readFile(new URL('../../../src/renderer/call-media.js', import.meta.url), 'utf8');
  const log = [];
  const listeners = {};
  const track = (kind, deviceId, surface) => {
    const t = { kind, id: `${kind}-${deviceId}`, deviceId, displaySurface: surface, readyState: 'live', stops: 0, enabled: true, muted: false, onended: null, onmute: null, onunmute: null,
      getSettings: () => ({ deviceId: t.reportedId ?? deviceId, ...(t.reportedSurface ?? t.displaySurface ? { displaySurface: t.reportedSurface ?? t.displaySurface } : {}) }),
      stop() { t.stops++; t.readyState = 'ended'; log.push(['stop', t.id]); },
      /** The platform ends a track on its own (the shared window closed, a device unplugged): `ended` fires and the script hears it. */
      end() { if (t.readyState === 'live') { t.readyState = 'ended'; t.onended?.(); } } };
    return t;
  };
  const stream = (tracks) => ({ getTracks: () => tracks, getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'), getVideoTracks: () => tracks.filter((t) => t.kind === 'video') });
  class MediaStream { constructor(tracks = []) { return stream([...tracks]); } }
  const senders = [];
  const makeSender = () => {
    const sender = { track: null, replaced: [], async replaceTrack(t) { sender.replaced.push(t); sender.track = t; log.push(['replaceTrack', t ? t.id : null]); } };
    senders.push(sender);
    return sender;
  };
  class RTCPeerConnection {
    constructor(config) { this.config = config; this.iceGatheringState = 'complete'; this.connectionState = 'new'; this.localDescription = null; this.audio = []; this.transceivers = []; RTCPeerConnection.last = this; }
    addTrack(t) { this.audio.push(t); }
    addTransceiver(kind, init) {
      const sender = makeSender();
      this.transceivers.push({ kind, init: JSON.parse(JSON.stringify(init)) });
      return { sender };
    }
    // As Chromium: applying an offer that has an m=video section creates the transceiver for it (recvonly until the answerer sets its
    // direction); a section the answerer made itself with addTransceiver is NOT matched to the offered one, so it is not returned here.
    async setRemoteDescription(d) {
      this.remote = d;
      if (/m=video/.test(d.sdp ?? '')) this.offered = { direction: 'recvonly', receiver: { track: { kind: 'video' } }, sender: makeSender() };
    }
    getTransceivers() { return this.offered ? [this.offered] : []; }
    async createOffer() { return { sdp: localSdp ? (typeof localSdp === 'function' ? localSdp() : localSdp) : this.transceivers.length ? 'v=0\r\nm=audio\r\nm=video\r\n' : 'v=0\r\nm=audio\r\n' }; }
    async createAnswer() { return { sdp: localSdp ? (typeof localSdp === 'function' ? localSdp() : localSdp) : this.offered ? `v=0\r\nanswer\r\nm=video ${this.offered.direction}\r\n` : 'v=0\r\nanswer\r\n' }; }
    async setLocalDescription(d) { this.localDescription = d; this.localCalls = (this.localCalls ?? 0) + 1; }
    addEventListener() {}
    async addIceCandidate() {}
    async getStats() { return new Map(); }
  }
  const element = (tag = 'div') => {
    const handlers = {};
    const e = { tag, hidden: false, srcObject: null, style: {}, tabIndex: 0, muted: false, sinks: [], children: [], pointers: [],
      addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); }, emit: (type, event = {}) => { for (const fn of handlers[type] ?? []) fn({ preventDefault() {}, ...event }); },
      appendChild: (c) => { e.children.push(c); return c; }, setSinkId: async (id) => { if (e.sinkFails) throw domError('NotFoundError'); e.sinks.push(id); log.push(['setSinkId', id]); },
      play: async () => undefined, setPointerCapture: (id) => e.pointers.push(['capture', id]), releasePointerCapture: (id) => e.pointers.push(['release', id]),
      get offsetWidth() { return page.tile.width; }, get offsetHeight() { return page.tile.height; },
      getBoundingClientRect() {
        const left = e.style.left !== undefined ? parseFloat(e.style.left) : page.width - page.tile.width - 8, top = e.style.top !== undefined ? parseFloat(e.style.top) : page.height - page.tile.height - 8;
        return { left, top, width: page.tile.width, height: page.tile.height, right: left + page.tile.width, bottom: top + page.tile.height };
      } };
    return e;
  };
  const byId = { 'remote-video': element('video'), 'remote-badge': element('span'), 'self-view': element('video'), 'self-tile': element('div') };
  byId['remote-badge'].hidden = true; byId['self-tile'].hidden = true;
  const document = { body: element('body'), documentElement: { clientWidth: page.width, clientHeight: page.height }, getElementById: (id) => byId[id] ?? null,
    createElement: (tag) => { const e = element(tag); if (tag === 'audio') { document.audio = e; e.sinkFails = sinkFails; } return e; } };
  // getUserMedia: `devices.audio` / `devices.video` are the scripted answers per requested device id: a deviceId string for a track, or an Error to throw.
  const requests = [], gates = [];
  const getUserMedia = async (constraints) => {
    requests.push(structuredClone(constraints));
    log.push(['getUserMedia', JSON.stringify(constraints)]);
    const wantsVideo = !!constraints.video, id = wantsVideo ? constraints.video.deviceId?.exact : constraints.audio?.deviceId?.exact ?? 'default';
    const scripted = (wantsVideo ? devices.video : devices.audio)?.[id] ?? (wantsVideo ? undefined : id);
    const gate = wantsVideo ? gates.find((g) => g.id === id && !g.open) : null;
    if (gate) await gate.promise;
    if (scripted === undefined) throw domError('NotFoundError');
    if (scripted instanceof Error) throw scripted;
    const t = track(wantsVideo ? 'video' : 'audio', scripted);
    created.push(t);
    return stream([t]);
  };
  const created = [];
  // getDisplayMedia: one call per share; the scripted `display` answers it (the chain fixture routes it through the session's display handler).
  const displayRequests = [], displayTracks = [];
  const getDisplayMedia = async (constraints) => {
    displayRequests.push(structuredClone(constraints));
    log.push(['getDisplayMedia', JSON.stringify(constraints)]);
    const answer = display ? await display(constraints) : domError('NotAllowedError');
    if (answer instanceof Error) throw answer;
    const t = track('video', answer.deviceId, answer.surface);
    created.push(t); displayTracks.push(t);
    return stream([t]);
  };
  const window = { addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); } };
  window.self = window;
  const context = vm.createContext({ window, document, navigator: { mediaDevices: { getUserMedia, getDisplayMedia } }, RTCPeerConnection, MediaStream,
    AudioContext: class { constructor() { this.sampleRate = 48000; } resume() { return Promise.resolve(); } createAnalyser() { return { fftSize: 0, frequencyBinCount: 1 }; } createMediaStreamSource() { return { connect() {} }; } },
    setTimeout, clearTimeout, Float32Array, Map, structuredClone });
  vm.runInContext(source, context, { filename: 'call-media.js' });

  // The private port: main's requests in, the host's replies out.
  const posted = [], waiting = new Map(), hooks = [];
  const port = { onmessage: null, start() {}, postMessage: (raw) => {
    const value = JSON.parse(JSON.stringify(raw)); // a plain object of THIS realm, as a structured clone arrives in main
    posted.push(value);
    if (value.id > 0) { waiting.get(value.id)?.(value); waiting.delete(value.id); }
    for (const fn of hooks) fn(value);
  } };
  for (const fn of listeners.message ?? []) fn({ source: window, data: 'msgr-call-port/1', ports: [port] });
  let id = 0;
  /** One request as main posts it; resolves with the reply to that id (a `protect` is never answered: it resolves at once). */
  const send = (command, fields = {}) => {
    const requestId = ++id;
    const reply = command === 'protect' || command === 'unshare' ? Promise.resolve(null) : new Promise((resolve) => waiting.set(requestId, resolve));
    port.onmessage({ data: { v: protocol, id: requestId, command, ...fields } });
    return within(reply, `the reply to ${command}`);
  };
  /** The next unsolicited (id 0) message of a kind, or an already posted one. */
  const event = (kind) => within((async () => { for (let turn = 0; turn < 200; turn++) { const hit = posted.filter((m) => m.id === 0 && m.kind === kind).at(-1); if (hit) return hit; await new Promise((r) => setImmediate(r)); } throw new Error(`no ${kind} event`); })(), `the ${kind} event`);
  const gate = (idOfCamera) => { let release; const g = { id: idOfCamera, open: false, promise: new Promise((resolve) => { release = resolve; }), release: () => { g.open = true; release(); } }; gates.push(g); return g; };
  /** Main's side of the private port, as a structured clone: the page's onmessage hears it. */
  const deliver = (value) => port.onmessage({ data: JSON.parse(JSON.stringify(value)) });
  /** Chromium moves the peer connection to `connected`: the page's onconnectionstatechange hears it. */
  const connect = () => { const pc = RTCPeerConnection.last; pc.connectionState = 'connected'; pc.onconnectionstatechange?.(); };
  return { send, event, posted, log, requests, created, byId, document, window, listeners, senders, RTCPeerConnection, gate, track, stream, element, port, hooks, deliver, connect,
    displayRequests, displayTracks,
    emitWindow: (type, e = {}) => { for (const fn of listeners[type] ?? []) fn(e); } };
}
