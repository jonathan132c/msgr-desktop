// TEST BUILD ONLY (MSGR-23.13-DESKTOP): the isolated story video host as production wires it, minus Chromium. The SHIPPED
// src/renderer/story-video.js runs verbatim in a vm context, connected to the PRODUCTION story-video.ts createStoryVideo() by
// a structured-cloning port pair (the MessageChannelMain stand-in). FAKES (named): the <video> element (it "decodes" by firing
// loadeddata with the declared duration / size, or error for `decode: false`; play / pause / muted are its own state, so
// `audio()` reports what a listener would hear), the 2D canvas (drawImage records the video's play state; getImageData answers
// a frame whose bytes are all `frameByte`), Blob / URL.createObjectURL (the handed bytes are recorded). Every hop is async.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createStoryVideo } from '../../../dist/main/story-video.js';

const source = readFile(new URL('../../../src/renderer/story-video.js', import.meta.url), 'utf8');
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** One host per created output; `hosts` records each (the bytes it was handed, its element, whether it was stopped). */
export function videoHosts({ duration = 8, videoWidth = 360, videoHeight = 640, decode = true, frameByte = 9, timer } = {}) {
  const hosts = [];
  const create = () => {
    const listeners = new Map(), host = { handed: [], element: null, stopped: false, draws: [], urls: [], revoked: [] };
    let toMain = null, hostPort = null;
    const element = () => {
      const on = {};
      const v = { muted: false, paused: true, ended: false, duration, videoWidth, videoHeight, preload: '', playsInline: false, attrs: {},
        addEventListener: (type, fn) => { (on[type] ??= []).push(fn); },
        set src(url) { v.attrs.src = url; void turn().then(() => { for (const fn of on[decode ? 'loadeddata' : 'error'] ?? []) fn({}); }); },
        get src() { return v.attrs.src ?? ''; },
        removeAttribute: (name) => { delete v.attrs[name]; }, load() {},
        play: async () => { v.paused = false; }, pause: () => { v.paused = true; } };
      host.element = v;
      return v;
    };
    const canvas = () => {
      const c = { width: 0, height: 0, getContext: () => ({
        drawImage: (_v, x, y, w, h) => { host.draws.push({ w, h, playing: !host.element.paused, muted: host.element.muted }); },
        getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(frameByte) }), clearRect() {} }) };
      return c;
    };
    const document = { createElement: (tag) => (tag === 'video' ? element() : canvas()) };
    const URL = { createObjectURL: (blob) => { host.handed.push(blob); const u = `blob:file:///00000000-0000-4000-8000-${String(hosts.length).padStart(12, '0')}`; host.urls.push(u); return u; },
      revokeObjectURL: (u) => { host.revoked.push(u); } };
    const window = { addEventListener: (name, fn) => listeners.set(name, fn) };
    const ready = source.then((code) => {
      vm.runInNewContext(code, { window, document, URL, Blob, Uint8Array, Uint8ClampedArray, String, Number, Math, Object, Array, Promise, Error });
      hostPort = { postMessage: (reply) => { const copy = structuredClone(reply); void turn().then(() => toMain?.(copy)); }, close() {}, start() {} };
      listeners.get('message')({ source: window, data: 'msgr-story-video-port/1', ports: [hostPort] });
    });
    const channel = {
      post: (q) => { const copy = structuredClone(q); void ready.then(turn).then(() => hostPort.onmessage({ data: copy })); },
      onMessage: (fn) => { toMain = fn; }, onFailure: () => {},
      stop: () => { host.stopped = true; toMain = null; listeners.get('pagehide')?.(); },
    };
    host.audio = () => (host.stopped || !host.element ? 'silent' : host.element.paused ? 'paused' : host.element.muted ? 'muted' : 'audible');
    hosts.push(host);
    return createStoryVideo(channel, timer ?? (() => () => undefined));
  };
  return { create, hosts };
}
