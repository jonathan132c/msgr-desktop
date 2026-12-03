// TEST BUILD ONLY (MSGR-15.9-DESKTOP): loads the production call script (src/renderer/call.js, verbatim) in a vm context
// with a minimal DOM, the bridge wired to the PRODUCTION dispatcher (security.ts dispatchCapability) over the given
// handler table, and the browser media edge faked: navigator.mediaDevices.getUserMedia (records constraints; grants or
// refuses) and RTCPeerConnection (records its configuration, tracks and applied descriptions; gathers a host + srflx +
// relay candidate mix). Modeled on fixtures/delivery/delivery-ui.mjs: each data-state write snapshots what the card
// SHOWS (hidden, status text, the peer's name, initials and painted picture, which controls are shown), so a test measures
// content, not element presence. `rows` is the chat list the page follows ({ ref, kind, selected }); a canvas records the
// RGBA it was painted with. Timers run only on tick(); waits are bounded and named. click() is a TRUSTED click unless
// { trusted: false } (the page acts on trusted clicks only).
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dispatchCapability } from '../../../dist/main/security.js';
import { entrypoint, within } from '../unlink/harness.mjs';

export const gathered = Object.freeze([
  { candidate: 'candidate:1 1 udp 2122260223 198.51.100.7 50000 typ host generation 0', sdpMid: '0', sdpMLineIndex: 0 },
  { candidate: 'candidate:2 1 udp 1686052607 203.0.113.8 50001 typ srflx raddr 0.0.0.0 rport 0', sdpMid: '0', sdpMLineIndex: 0 },
  { candidate: 'candidate:3 1 udp 41885439 192.0.2.9 3478 typ relay raddr 0.0.0.0 rport 0 generation 0', sdpMid: '0', sdpMLineIndex: 0 }]);
/** A direct chat row the page can call (opaque 32-hex ref, as chats.js renders it). */
export const directRow = (ref, selected = true) => ({ ref, kind: 'direct', selected });

export async function loadCallUi(handlers, { mic = 'granted', senderUrl = entrypoint, rows = [] } = {}) {
  const source = await readFile(new URL('../../../src/renderer/call.js', import.meta.url), 'utf8');
  const log = [], calls = [], captures = [], peers = [], streams = [], canvases = [];
  const media = { mic };
  const element = (tag, id) => {
    const node = { tag, id, hidden: false, disabled: false, value: '', srcObject: null, listeners: {}, children: [], parentNode: null, dataset: {}, attributes: {},
      _text: '',
      get textContent() { return this._text + this.children.map((c) => c.textContent ?? '').join(''); },
      set textContent(v) { for (const c of this.children) c.parentNode = null; this.children = []; this._text = String(v); },
      append(child) { if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((c) => c !== child); child.parentNode = this; this.children.push(child); },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; },
      getAttribute(name) { return this.attributes[name] ?? null; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); } };
    return node;
  };
  const ids = ['call', 'call-status', 'call-name', 'call-avatar', 'call-accept', 'call-end', 'call-close', 'call-audio', 'call-start', 'call-place', 'chat-rows'];
  const nodes = Object.fromEntries(ids.map((id) => [id, element(id === 'call' ? 'section' : 'node', id)]));
  for (const id of ['call', 'call-accept', 'call-end', 'call-close', 'call-start']) nodes[id].hidden = true;
  const setRows = (list) => {
    nodes['chat-rows'].children = list.map((r) => { const row = element('div', ''); row.dataset = { ref: r.ref, kind: r.kind }; row.attributes['aria-selected'] = r.selected ? 'true' : 'false'; return row; });
  };
  setRows(rows);
  const avatar = nodes['call-avatar'];
  const painted = () => avatar.children.find((c) => c.tag === 'canvas') ?? null;
  const snapshot = () => ({ state: nodes.call.dataset.state, reason: nodes.call.dataset.reason, hidden: nodes.call.hidden, text: nodes['call-status'].textContent,
    name: nodes['call-name'].textContent, initials: avatar._text, picture: painted() ? { width: painted().width, height: painted().height, rgba: painted().rgba } : null,
    start: !nodes['call-start'].hidden, accept: !nodes['call-accept'].hidden, end: !nodes['call-end'].hidden, close: !nodes['call-close'].hidden });
  nodes.call.dataset = new Proxy({}, { set: (t, k, v) => { t[k] = v; if (k === 'state') log.push(snapshot()); return true; } });
  // Electron's IPC structured-clones the payload into the main process's realm; so does this bridge.
  const invoke = async (channel, payload) => { const copy = structuredClone(payload); calls.push({ channel, payload: copy });
    return structuredClone(await dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload: copy })); };
  let timers = [], timerId = 0;
  const setTimeout = (fn, ms) => { const id = ++timerId; timers.push({ id, fn, ms }); return id; };
  const clearTimeout = (id) => { timers = timers.filter((t) => t.id !== id); };
  const track = () => ({ kind: 'audio', stopped: false, stop() { this.stopped = true; } });
  const newStream = () => { const tracks = [track()]; const stream = { tracks, getTracks: () => tracks, getAudioTracks: () => tracks }; streams.push(stream); return stream; };
  // mic: 'granted' | 'denied' | 'hang' (the capture never settles until media.release() hands it a stream, as a Chromium
  // capture did in a real-WebRTC launcher attempt whose fake device file the sandboxed audio service could not read).
  const navigator = { mediaDevices: { getUserMedia: async (constraints) => {
    captures.push(structuredClone(constraints));
    if (media.mic === 'hang') return new Promise((resolve) => { media.release = () => resolve(newStream()); });
    if (media.mic !== 'granted') throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    return newStream();
  } } };
  class RTCPeerConnection {
    constructor(config) {
      this.config = structuredClone(config); this.listeners = {}; this.tracks = []; this.remote = []; this.added = []; this.closed = false;
      this.iceGatheringState = 'new'; this.connectionState = 'new'; this.localDescription = null; peers.push(this);
    }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    fire(type, event = {}) { for (const fn of this.listeners[type] ?? []) fn(event); }
    addTrack(t, s) { this.tracks.push({ t, s }); }
    async createOffer() { return { type: 'offer', sdp: `v=0\r\no=- offer\r\na=candidate:${gathered[0].candidate.slice(10)}\r\n` }; }
    async createAnswer() { return { type: 'answer', sdp: 'v=0\r\no=- answer\r\n' }; }
    async setLocalDescription(d) {
      this.localDescription = d;
      for (const c of gathered) this.fire('icecandidate', { candidate: c });
      this.fire('icecandidate', { candidate: null });
      this.iceGatheringState = 'complete'; this.fire('icegatheringstatechange');
    }
    async setRemoteDescription(d) { this.remote.push(d); }
    async addIceCandidate(c) { this.added.push(c); }
    close() { this.closed = true; }
    /** The relayed media connecting (or failing), as Chromium reports it. */
    connect(state = 'connected') { this.connectionState = state; this.fire('connectionstatechange'); }
  }
  // A 2D canvas that keeps the RGBA putImageData painted (base64, so a test compares it with call.peer's answer).
  const createElement = (tag) => {
    const node = element(tag, '');
    if (tag === 'canvas') {
      node.width = 0; node.height = 0; node.rgba = null; canvases.push(node);
      node.getContext = () => ({ createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (image) => { node.rgba = Buffer.from(image.data).toString('base64'); } });
    }
    return node;
  };
  const document = { getElementById: (id) => nodes[id] ?? null, createElement };
  const atob = (s) => Buffer.from(s, 'base64').toString('latin1');
  vm.runInNewContext(source, { window: { msgr: Object.freeze({ invoke }) }, document, setTimeout, clearTimeout, navigator, RTCPeerConnection, JSON,
    atob, Uint8ClampedArray });
  /** Fires every timer pending now (not ones they arm); returns how many ran. */
  const tick = () => { const due = timers; timers = []; for (const t of due) t.fn(); return due.length; };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  /** Runs the page's poll loop (tick + let it answer) until `pred(lastSnapshot)` holds; bounded and named. */
  const until = async (pred, name) => {
    let alive = true;
    try {
      return await within((async () => {
        while (alive) {
          const last = log.at(-1);
          if (last && pred(last)) return last;
          tick();
          for (let i = 0; i < 20; i++) await settle();
        }
        return null;
      })(), name);
    } finally { alive = false; }
  };
  const click = (id, { trusted = true } = {}) => { for (const fn of nodes[id].listeners.click ?? []) fn({ type: 'click', isTrusted: trusted }); };
  /** Replaces the chat list and lets the page notice the selection (as a click on #chat-rows does). */
  const select = (list) => { setRows(list); for (const fn of nodes['chat-rows'].listeners.click ?? []) fn({ type: 'click', isTrusted: true }); };
  return { nodes, log, calls, captures, peers, streams, canvases, media, tick, until, click, select, settle, snapshot };
}
