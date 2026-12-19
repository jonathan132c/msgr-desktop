// TEST BUILD ONLY (MSGR-15.17-DESKTOP): the PRODUCTION media host script (src/renderer/call-media.js) run verbatim in a node:vm realm
// over FAKE browser parts: window / the private message port, document (an <audio> player that logs its srcObject / muted / play
// history), AudioContext (createBuffer, createBufferSource, createMediaStreamDestination, createAnalyser, createMediaStreamSource:
// every node's start / stop / connect / disconnect recorded), RTCPeerConnection and navigator.mediaDevices. `events` is ONE ordered
// log across all of them, so a test can prove "the tone stopped BEFORE setRemoteDescription / before the remote stream was attached".
// Nothing here synthesises a tone or re-implements the host: the samples tested are the ones the shipped script wrote into its buffer.
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync(new URL('../../../src/renderer/call-media.js', import.meta.url), 'utf8');
export const protocol = 'msgr-call-media/1';

export function mediaHost({ sampleRate = 8000 } = {}) {
  const events = [], sources = [], destinations = [], contexts = [], pcs = [], posted = [], waiters = new Map();
  let nextId = 0, destinationCount = 0;
  const label = (stream) => (stream === null || stream === undefined ? 'null' : stream.label);
  const player = { muted: false, autoplay: false, plays: 0, history: [], current: null,
    get srcObject() { return player.current; },
    set srcObject(value) { player.current = value; player.history.push(label(value)); events.push(`player.srcObject:${label(value)}`); },
    play() { player.plays++; events.push('player.play'); return Promise.resolve(); } };
  const remoteStream = { label: 'remote', getAudioTracks: () => [] };
  class FakeAudioContext {
    constructor() {
      this.sampleRate = sampleRate; this.destination = { label: 'hardware-destination' }; this.analysers = []; this.analyserInputs = [];
      contexts.push(this);
    }
    createBuffer(channels, length, rate) {
      const data = new Float32Array(length);
      return { numberOfChannels: channels, length, sampleRate: rate, duration: length / rate, getChannelData: () => data };
    }
    createBufferSource() {
      const node = { buffer: null, loop: false, starts: 0, stops: 0, connections: [], disconnects: 0,
        connect(target) { node.connections.push(target); events.push('source.connect'); return target; },
        disconnect() { node.disconnects++; node.connections.length = 0; events.push('source.disconnect'); },
        start() { node.starts++; events.push('source.start'); }, stop() { node.stops++; events.push('source.stop'); } };
      sources.push(node);
      return node;
    }
    createMediaStreamDestination() {
      const node = { stream: { label: `ringback-${++destinationCount}` } };
      destinations.push(node);
      return node;
    }
    createAnalyser() {
      const node = { fftSize: 0, frequencyBinCount: 2048 };
      this.analysers.push(node);
      return node;
    }
    createMediaStreamSource(stream) { return { connect: (target) => { this.analyserInputs.push([stream, target]); } }; }
    resume() { return Promise.resolve(); }
  }
  class FakePeerConnection {
    constructor(config) {
      this.config = config; this.iceGatheringState = 'complete'; this.localDescription = { sdp: 'v=0\r\ns=host-fake\r\n' }; this.remote = null; this.added = [];
      pcs.push(this);
    }
    addTrack(track) { this.added.push(track); }
    async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
    async createAnswer() { return { type: 'answer', sdp: 'v=0' }; }
    async setLocalDescription() { events.push('pc.setLocalDescription'); }
    async setRemoteDescription(description) { events.push(`pc.setRemoteDescription:${description.type}`); this.remote = description; }
    async addIceCandidate() { events.push('pc.addIceCandidate'); }
    addEventListener() {}
    async getStats() { return new Map(); }
  }
  const track = { enabled: true };
  const microphone = { getAudioTracks: () => [track] };
  // MSGR-15.10-DESKTOP: the host page's video elements (#remote-video, #self-tile, ...) are absent here, so getElementById finds none.
  const sandbox = { document: { createElement: () => player, getElementById: () => null, body: { appendChild() {} } }, AudioContext: FakeAudioContext, RTCPeerConnection: FakePeerConnection,
    MediaStream: class { constructor() { this.label = 'built-remote'; } }, navigator: { mediaDevices: { getUserMedia: async () => microphone } },
    setTimeout, clearTimeout, Float32Array, Math, Promise, Map, Array, String, Number, Object };
  sandbox.window = sandbox;
  let onmessage = null, listener = null;
  sandbox.addEventListener = (type, fn) => { if (type === 'message') listener = fn; };
  const port = { postMessage: (value) => { posted.push(value); const w = waiters.get(value.id); if (w) { waiters.delete(value.id); w(value); } },
    start() {}, set onmessage(fn) { onmessage = fn; }, get onmessage() { return onmessage; } };
  createContext(sandbox);
  runInContext(source, sandbox);
  listener({ source: runInContext('window', sandbox), data: 'msgr-call-port/1', ports: [port] });
  /** One request to the host; resolves with its reply (the host answers on the same id). */
  const send = (command, fields = {}) => new Promise((resolve) => {
    const id = ++nextId;
    waiters.set(id, resolve);
    onmessage({ data: { v: protocol, id, command, ...fields } });
  });
  /** What a main-process caller does first: the host's own offer (a fake peer connection answers). */
  const offer = (output = 'speaker') => send('offer', { iceServers: [], output });
  return { send, offer, events, sources, destinations, contexts, pcs, posted, player, remoteStream, track,
    /** The peer connection delivers remote audio: the production ontrack handler runs. */
    ontrack: () => pcs[0].ontrack({ streams: [remoteStream], track }) };
}

/** Goertzel power of `data[from, to)` at `hz`, normalised by the window length (a pure measurement over the samples the host wrote). */
export function tonePower(data, from, to, rate, hz) {
  const n = to - from, coefficient = 2 * Math.cos((2 * Math.PI * hz) / rate);
  let s1 = 0, s2 = 0;
  for (let i = from; i < to; i++) { const s = data[i] + coefficient * s1 - s2; s2 = s1; s1 = s; }
  return (s1 * s1 + s2 * s2 - coefficient * s1 * s2) / (n * n);
}
