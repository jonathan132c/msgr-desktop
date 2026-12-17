// MSGR-23.25-DESKTOP (tests named MSGR-23.25): the private story-video playback host. (1) The PRODUCTION page script
// (src/renderer/story-video-media.js) runs verbatim in a vm realm over a controlled window, document, Blob, URL and <video> /
// canvas: it must refuse a hostile container BEFORE allocating anything, admit the structurally valid MP4 of fixtures/stories/mp4.mjs to
// the controlled decoder edge, post bounded frames at a bounded rate, and revoke / zero everything on disposal. The real Chromium
// H.264 / AAC decode behind <video> is NOT claimed here (contracts/msgr-23-25-desktop.yaml names it). (2) The private channel's strict
// message re-derivation (story-video.ts) and request predicate. (3) Static isolation pins, mirroring voice-isolation.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { mayStoryVideoRequest, storyVideoEdge, storyVideoFps, storyVideoMessage, storyVideoProtocol } from '../dist/main/story-video.js';
import { windowPreferences } from '../dist/main/security.js';
import { box, mp4, mp4Canary, track } from './fixtures/stories/mp4.mjs';

const protocol = storyVideoProtocol;
const source = await readFile(new URL('../src/renderer/story-video-media.js', import.meta.url), 'utf8');
const read = (file) => readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');

/** The page over fakes. `video` shapes the controlled decoder: its size, duration and whether it errors. */
function hostFixture({ videoWidth = 1280, videoHeight = 720, duration = 9, fail = false, noFrameCallback = false, readyState = 4 } = {}) {
  const listeners = {}, posted = [], blobs = [], revoked = [], videos = [], counts = { urls: 0 };
  let clock = 0;
  const window = { addEventListener: (name, fn) => { listeners[name] = fn; } };
  const port = { posted, closed: false, onmessage: null, onmessageerror: null, start() {}, close() { port.closed = true; }, postMessage: (v, t) => posted.push({ v, t }) };
  class Blob { constructor(parts, options) { this.copy = parts.map((p) => Buffer.from(p)); this.type = options?.type; blobs.push(this); } }
  const makeVideo = () => {
    const v = { paused: true, muted: false, currentTime: 1.5, readyState, duration, videoWidth, videoHeight, plays: 0, removed: false, frames: [], onloadedmetadata: null, onloadeddata: null, onerror: null, onended: null };
    Object.defineProperty(v, 'src', { set(url) { v.url = url; queueMicrotask(() => (fail ? v.onerror?.() : v.onloadedmetadata?.())); } });
    v.play = async () => { v.paused = false; v.plays++; };
    v.pause = () => { v.paused = true; };
    v.removeAttribute = (name) => { if (name === 'src') v.removed = true; };
    v.load = () => {};
    if (!noFrameCallback) v.requestVideoFrameCallback = (fn) => { v.frames.push(fn); return v.frames.length; };
    videos.push(v);
    return v;
  };
  const canvas = () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {}, getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(7) }) }) });
  const document = { createElement: (tag) => (tag === 'video' ? makeVideo() : canvas()) };
  const URL = { createObjectURL: () => `blob:null/${(++counts.urls).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`, revokeObjectURL: (u) => revoked.push(u) };
  runInNewContext(source, { window, document, URL, Blob, performance: { now: () => clock }, Uint8Array, Uint8ClampedArray });
  const waiting = [];
  port.postMessage = (v, t) => { posted.push({ v, t }); waiting.splice(0).forEach((fn) => fn()); };
  const next = async (count) => {
    for (let turn = 0; turn < 2000 && posted.length < count; turn++) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(posted.length >= count, `the host posted ${count} message(s)`);
    return posted[count - 1].v;
  };
  const accept = () => listeners.message({ source: window, data: 'msgr-story-video-port/1', ports: [port] });
  const send = (data) => port.onmessage({ data });
  let id = 0;
  const command = (name, fields = {}) => send({ v: protocol, id: ++id, generation: 1, command: name, ...fields });
  return { listeners, posted, blobs, revoked, videos, port, window, accept, send, command, next, tick: (ms) => { clock += ms; }, dispose: () => listeners.pagehide?.() };
}

for (const [name, body] of [
  ['no ftyp first', mp4({ head: false })],
  ['nesting deeper than 8 levels', Buffer.concat([box('ftyp', Buffer.from('isomxxxx')), box('moov', track('avc1', { depth: 7 })), box('mdat', Buffer.from(mp4Canary))])],
  ['two video tracks', mp4({ video: 2 })],
  ['no video track', mp4({ video: 0 })],
  ['two audio tracks', mp4({ audio: 2 })],
  ['a movie fragment', mp4({ extra: [box('moof', Buffer.alloc(8))] })],
  ['a compressed movie box', mp4({ extra: [box('cmov', Buffer.alloc(8))] })],
  ['an encrypted sample description', Buffer.concat([box('ftyp', Buffer.from('isomxxxx')), box('moov', track('encv')), box('mdat', Buffer.alloc(8))])],
  ['an unknown codec', Buffer.concat([box('ftyp', Buffer.from('isomxxxx')), box('moov', track('vp09')), box('mdat', Buffer.alloc(8))])],
  ['a duration over 600 s', mp4({ seconds: 601 })],
  ['a truncated box', mp4().subarray(0, 61)],
  ['a 64-bit box size', Buffer.concat([box('ftyp', Buffer.from('isomxxxx')), Buffer.from([0, 0, 0, 1, 0x6d, 0x64, 0x61, 0x74, 0, 0, 0, 0, 0, 0, 0, 20])])],
]) test(`MSGR-23.25 host: ${name} is refused before anything is allocated`, async () => {
  const h = hostFixture(), bytes = Uint8Array.from(body);
  h.accept();
  h.command('load', { bytes });
  const answer = await h.next(1);
  assert.deepEqual([answer.kind, answer.state, answer.duration, answer.width, answer.height], ['reply', 'decode', 0, 0, 0]);
  assert.equal(h.blobs.length, 0, 'no Blob');
  assert.equal(h.videos.length, 0, 'no <video> element');
  assert.equal(h.port.closed, true, 'the host disposed');
  assert.ok(bytes.every((n) => n === 0), 'the refused compressed handoff is erased');
  assert.ok(storyVideoMessage(answer) !== null, 'and its answer is one main accepts');
});

test('MSGR-23.25 host: more than 100 MiB is refused before the container is read', async () => {
  const h = hostFixture();
  h.accept();
  h.command('load', { bytes: new Uint8Array(100 * 1048576 + 1) });
  assert.equal((await h.next(1)).state, 'decode');
  assert.equal(h.blobs.length, 0);
});

test('MSGR-23.25 host: a valid MP4 reaches the controlled decoder; ready carries its duration and the frame size scaled to 720; the bytes are erased', async () => {
  const h = hostFixture(), body = mp4(), bytes = Uint8Array.from(body);
  h.accept();
  h.command('load', { bytes });
  const ready = await h.next(1);
  assert.deepEqual({ ...ready }, { v: protocol, kind: 'reply', id: 1, generation: 1, state: 'ready', duration: 9000, width: 720, height: 405, paused: true, muted: true });
  assert.deepEqual(storyVideoMessage(ready)?.kind, 'reply', 'main accepts exactly this answer');
  assert.equal(h.blobs.length, 1);
  assert.deepEqual(h.blobs[0].copy[0], body, 'the blob holds the container');
  assert.equal(h.blobs[0].type, 'video/mp4');
  assert.ok(bytes.every((n) => n === 0), 'the handed-over bytes were erased once copied into the blob');
  assert.equal(h.videos.length, 1);
  assert.match(h.videos[0].url, /^blob:null\/[0-9a-f]{8}-/);
  assert.equal(h.videos[0].plays, 0, 'loaded, not played: the viewer plays it');
  assert.equal(h.videos[0].muted, true);
});

// MSGR-11.275-DESKTOP nit 4: after `ready` the host posts ONE poster frame (message 2); every later message index below counts it.
test('MSGR-23.25 review F3: load starts the video MUTED and PAUSED; only a play command starts playback and the frame loop (once)', async () => {
  const h = hostFixture();
  h.accept();
  h.command('load', { bytes: Uint8Array.from(mp4()) });
  const ready = await h.next(1);
  const video = h.videos[0];
  assert.deepEqual([ready.state, ready.paused, ready.muted], ['ready', true, true], 'ready answers the paused, muted state');
  assert.deepEqual([video.plays, video.muted, video.frames.length], [0, true, 0], 'no sound, no playback and one poster frame, but no frame loop, before the viewer says so');
  h.command('unmute');
  assert.deepEqual([(await h.next(3)).muted, video.plays], [false, 0]);
  h.command('play');
  assert.deepEqual([(await h.next(4)).paused, video.plays, video.frames.length], [false, 1, 1], 'play starts the frame loop');
  h.command('pause');
  await h.next(5);
  h.command('play');
  await h.next(6);
  assert.equal(video.frames.length, 1, 'a second play does not start a second frame loop');
});

test('MSGR-23.25 host: frames are bounded by the edge and the rate, carry exact RGBA bytes, are transferred, and positions never pass the duration', async () => {
  const h = hostFixture();
  h.accept();
  h.command('load', { bytes: Uint8Array.from(mp4()) });
  await h.next(2); // the ready reply and the poster frame
  h.command('play');
  await h.next(3);
  const video = h.videos[0];
  assert.equal(video.frames.length, 1, 'one video-frame callback is pending');
  h.tick(100); video.frames.shift()();
  const first = await h.next(4);
  assert.deepEqual([first.kind, first.seq, first.width, first.height, first.position, first.rgba.byteLength], ['frame', 2, 720, 405, 1500, 720 * 405 * 4]);
  assert.ok(first.rgba instanceof Uint8Array);
  assert.equal(h.posted[3].t.length, 1);
  assert.equal(h.posted[3].t[0], first.rgba.buffer, 'the buffer is TRANSFERRED, not copied');
  assert.ok(storyVideoMessage(first) !== null);
  h.tick(10); video.frames.shift()();
  assert.equal(h.posted.length, 4, 'a frame 10 ms after the last is skipped (at most 30 a second)');
  video.currentTime = 99; // past the decoded duration
  h.tick(40); video.frames.shift()();
  const third = await h.next(5);
  assert.deepEqual([third.seq, third.position], [3, 9000], 'seq counts posted frames; position is clamped to the duration');
  assert.equal(video.frames.length, 1, 'the loop keeps asking');
});

test('MSGR-23.25 host: play, pause, mute and unmute drive the video and answer its own state', async () => {
  const h = hostFixture();
  h.accept();
  h.command('load', { bytes: Uint8Array.from(mp4()) });
  await h.next(2);
  const video = h.videos[0];
  h.command('pause');
  assert.deepEqual([(await h.next(3)).state, video.paused, h.posted[2].v.paused], ['ok', true, true]);
  h.command('mute');
  assert.deepEqual([(await h.next(4)).muted, video.muted], [true, true]);
  h.command('play');
  assert.deepEqual([(await h.next(5)).paused, video.paused], [false, false]);
  h.command('unmute');
  assert.deepEqual([(await h.next(6)).muted, video.muted], [false, false]);
  for (const n of [3, 4, 5, 6]) assert.ok(storyVideoMessage(h.posted[n - 1].v) !== null);
});

test('MSGR-11.275 N4 host: ready is followed by exactly ONE poster frame (seq 1, the load position), still muted and paused, with no play and no frame loop', async () => {
  const h = hostFixture();
  h.accept();
  h.command('load', { bytes: Uint8Array.from(mp4()) });
  await h.next(2);
  const [ready, poster] = [h.posted[0].v, h.posted[1].v];
  assert.deepEqual([ready.kind, ready.state, ready.paused, ready.muted], ['reply', 'ready', true, true], 'the reply comes FIRST: main reads an earlier frame as unsolicited');
  assert.deepEqual([poster.kind, poster.seq, poster.position, poster.width, poster.height, poster.rgba.byteLength], ['frame', 1, 1500, 720, 405, 720 * 405 * 4]);
  assert.ok(poster.rgba.every((n) => n === 7), 'the exact pixels drawn');
  assert.equal(h.posted[1].t[0], poster.rgba.buffer, 'transferred');
  assert.ok(storyVideoMessage(poster) !== null, 'main accepts exactly this frame');
  const video = h.videos[0];
  assert.deepEqual([video.plays, video.paused, video.muted, video.frames.length, h.posted.length], [0, true, true, 0, 2], 'no play, no frame callback registered, nothing else posted');
});

test('MSGR-11.275 N4 host: a video without current data waits for loadeddata before it answers ready, and an error there is a decode refusal', async () => {
  const h = hostFixture({ readyState: 1 });
  h.accept();
  h.command('load', { bytes: Uint8Array.from(mp4()) });
  for (let turn = 0; turn < 2000 && typeof h.videos[0]?.onloadeddata !== 'function'; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof h.videos[0]?.onloadeddata, 'function', 'the host is waiting for loadeddata');
  assert.equal(h.posted.length, 0, 'not ready, no frame yet');
  h.videos[0].onloadeddata();
  assert.deepEqual([(await h.next(2)) && h.posted[0].v.state, h.posted[1].v.kind], ['ready', 'frame']);
  const bad = hostFixture({ readyState: 1 });
  bad.accept();
  bad.command('load', { bytes: Uint8Array.from(mp4()) });
  for (let turn = 0; turn < 2000 && typeof bad.videos[0]?.onloadeddata !== 'function'; turn++) await new Promise((resolve) => setImmediate(resolve));
  bad.videos[0].onerror();
  assert.deepEqual([(await bad.next(1)).state, bad.posted.length, bad.port.closed], ['decode', 1, true], 'no frame after a refusal');
});

test('MSGR-23.25 host: a malformed, unsolicited or out-of-order command disposes the host without an answer', async () => {
  for (const [name, data] of [['a skipped id', { v: protocol, id: 2, generation: 1, command: 'load', bytes: Uint8Array.from(mp4()) }],
    ['an unknown command', { v: protocol, id: 1, generation: 1, command: 'eject' }], ['an extra field', { v: protocol, id: 1, generation: 1, command: 'pause', extra: 1 }],
    ['a foreign protocol', { v: 'msgr-voice-media/1', id: 1, generation: 1, command: 'pause' }], ['a missing generation', { v: protocol, id: 1, command: 'pause' }],
    ['a non-object', 'pause'], ['an array', []]]) {
    const h = hostFixture();
    h.accept();
    h.send(data);
    assert.equal(h.port.closed, true, name);
    assert.equal(h.posted.length, 0, `${name}: no answer`);
    assert.equal(h.videos.length + h.blobs.length, 0, name);
  }
  const h = hostFixture();
  h.accept();
  h.command('pause'); // nothing is loaded
  assert.equal((await h.next(1)).state, 'failed');
  assert.equal(h.port.closed, true);
});

test('MSGR-23.25 host: the video\'s natural end is reported once, then everything is revoked and the port closed', async () => {
  const h = hostFixture();
  h.accept();
  h.command('load', { bytes: Uint8Array.from(mp4()) });
  await h.next(2); // ready, then the poster frame
  const video = h.videos[0];
  video.onended();
  const ended = await h.next(3);
  assert.deepEqual({ ...ended }, { v: protocol, kind: 'ended', generation: 1 });
  assert.ok(storyVideoMessage(ended) !== null);
  assert.deepEqual([h.port.closed, video.removed, h.revoked.length, video.paused], [true, true, 1, true]);
});

test('MSGR-23.25 host: a decoder error answers decode and disposes; pagehide revokes the URL, removes the source and closes the port', async () => {
  const bad = hostFixture({ fail: true });
  bad.accept();
  bad.command('load', { bytes: Uint8Array.from(mp4()) });
  assert.deepEqual([(await bad.next(1)).state, bad.port.closed, bad.revoked.length], ['decode', true, 1]);
  const noCallback = hostFixture({ noFrameCallback: true });
  noCallback.accept();
  noCallback.command('load', { bytes: Uint8Array.from(mp4()) });
  assert.equal((await noCallback.next(1)).state, 'decode', 'a decoder that cannot present frames is refused');
  const h = hostFixture();
  h.accept();
  h.command('load', { bytes: Uint8Array.from(mp4()) });
  await h.next(1);
  h.dispose();
  assert.deepEqual([h.port.closed, h.videos[0].removed, h.revoked.length, h.videos[0].paused], [true, true, 1, true]);
});

test('MSGR-23.25 host: the port is accepted only from the page itself, once, with the exact marker', () => {
  const h = hostFixture();
  h.listeners.message({ source: {}, data: 'msgr-story-video-port/1', ports: [h.port] });
  h.listeners.message({ source: h.window, data: 'msgr-voice-port/1', ports: [h.port] });
  h.listeners.message({ source: h.window, data: 'msgr-story-video-port/1', ports: [] });
  assert.equal(h.port.onmessage, null, 'none of those attached');
  h.accept();
  assert.equal(typeof h.port.onmessage, 'function');
  const other = { ...h.port, onmessage: null, start() {}, close() {} };
  h.listeners.message({ source: h.window, data: 'msgr-story-video-port/1', ports: [other] });
  assert.equal(other.onmessage, null, 'a second port is ignored');
});

test('MSGR-23.25 protocol: main accepts only exact, bounded host messages', () => {
  const frame = { v: protocol, kind: 'frame', generation: 1, seq: 1, position: 0, width: 2, height: 1, rgba: new Uint8Array(8) };
  const replyOk = { v: protocol, kind: 'reply', id: 1, generation: 1, state: 'ready', duration: 9000, width: 2, height: 1, paused: false, muted: false };
  assert.ok(storyVideoMessage(frame) && storyVideoMessage(replyOk) && storyVideoMessage({ v: protocol, kind: 'ended', generation: 1 }) && storyVideoMessage({ v: protocol, kind: 'failed', generation: 1 }));
  for (const [name, value] of [['a wrong length', { ...frame, rgba: new Uint8Array(7) }], ['a regular array', { ...frame, rgba: [0, 0, 0, 0, 0, 0, 0, 0] }], ['721 wide', { ...frame, width: 721, rgba: new Uint8Array(721 * 4) }],
    ['0 high', { ...frame, height: 0, rgba: new Uint8Array(0) }], ['seq 0', { ...frame, seq: 0 }], ['a fractional seq', { ...frame, seq: 1.5 }], ['a position past 10 minutes', { ...frame, position: 600_001 }],
    ['an extra key', { ...frame, extra: 1 }], ['generation 0', { ...frame, generation: 0 }], ['another protocol', { ...frame, v: 'x' }], ['an unknown kind', { ...frame, kind: 'audio' }],
    ['a ready reply with no duration', { ...replyOk, duration: 0 }], ['a ready reply over 10 minutes', { ...replyOk, duration: 600_001 }], ['a ready reply with a 721 edge', { ...replyOk, width: 721 }],
    ['a decode reply carrying a size', { ...replyOk, state: 'decode' }], ['an unknown reply state', { ...replyOk, state: 'playing' }], ['a reply with a non-boolean', { ...replyOk, muted: 1 }], [null, null], ['null', 'null']]) {
    assert.equal(storyVideoMessage(value), null, String(name));
  }
});

test('MSGR-23.25 isolation: the private host loads exactly its page, script and own blob; nothing else', () => {
  const entry = 'file:///app/dist/renderer/story-video-media.html';
  for (const url of [entry, 'file:///app/dist/renderer/story-video-media.js', 'blob:null/0f1e2d3c-4b5a-4968-8776-655443322110', 'blob:file:///0f1e2d3c-4b5a-4968-8776-655443322110']) assert.equal(mayStoryVideoRequest(url, entry), true, url);
  for (const url of [`${entry}?x`, 'file:///app/dist/renderer/index.html', 'file:///app/dist/renderer/voice-media.js', 'file:///etc/passwd', 'https://objects.test/a', 'http://127.0.0.1/a', 'devtools://x',
    'blob:https://objects.test/0f1e2d3c-4b5a-4968-8776-655443322110', 'blob:null/../../etc', 'blob:null/x', 'data:video/mp4;base64,AAAA', 'ws://x/']) assert.equal(mayStoryVideoRequest(url, entry), false, url);
  assert.equal(mayStoryVideoRequest(entry, 'file:///app/dist/renderer/voice-media.html'), false, 'a foreign entry admits nothing');
});

test('MSGR-23.25 isolation: sandboxed hidden window, one fixed in-memory partition, denied permissions, muted before destroyed, its own CSP and an empty preload', async () => {
  assert.equal(windowPreferences().sandbox, true); assert.equal(windowPreferences().contextIsolation, true); assert.equal(windowPreferences().nodeIntegration, false);
  const host = await read('main/story-video-electron.ts'), page = await read('renderer/story-video-media.html'), preload = await read('preload/story-video-media.cjs');
  assert.match(page, /default-src 'none'; script-src 'self'; media-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'/);
  assert.match(host, /show: false/); assert.match(host, /\.\.\.windowPreferences\(\)/); assert.match(host, /backgroundThrottling: false/);
  assert.match(host, /MessageChannelMain/); assert.match(host, /mainFrame\.postMessage\('story-video-media\.port'/);
  assert.equal((host.match(/session\.fromPartition\(/g) ?? []).length, 1);
  assert.match(host, /session\.fromPartition\(storyVideoPartition, \{ cache: false \}\)/);
  assert.match(host, /export const storyVideoPartition = 'msgr-story-video';/);
  assert.match(host, /if \(videoSession\) return videoSession;/);
  assert.doesNotMatch(host, /randomUUID|['`]persist:/, 'in memory: no persist: prefix, no per-play partition');
  assert.match(host, /setPermissionRequestHandler\(\(_contents, _permission, callback\) => callback\(permissionDecision\(\)\)\)/);
  assert.match(host, /setPermissionCheckHandler\(\(\) => permissionDecision\(\)\)/);
  assert.match(host, /onBeforeRequest\(\(details, callback\) => callback\(\{ cancel: !mayStoryVideoRequest\(details\.url, entry\) \}\)\)/);
  assert.match(host, /setWindowOpenHandler\(\(\) => windowOpenAction\(\)\)/);
  assert.match(host, /will-navigate/); assert.match(host, /will-attach-webview/); assert.match(host, /render-process-gone/); assert.match(host, /did-fail-load/);
  assert.ok(host.indexOf('setAudioMuted(true)') < host.indexOf('win.destroy()'), 'muted before destroyed');
  assert.match(host, /setAudioMuted\(command === 'mute'\)/, 'mute reaches the process\'s own audio too');
  assert.match(host, /clearStorageData\(\)/);
  assert.doesNotMatch(preload, /exposeInMainWorld|\.invoke\(|\.send\(|require\('(?!electron)/);
  assert.match(source, new RegExp(`protocol = '${protocol}', maxBytes = 100 \\* 1048576, maxSeconds = 600, edge = ${storyVideoEdge}, fps = ${storyVideoFps};`), 'the page mirrors main\'s protocol, edge and rate');
  assert.doesNotMatch(await read('renderer/story-video-media.js'), /console\.|fetch\(|XMLHttpRequest|WebSocket|localStorage|indexedDB|eval\(|new Function/);
  assert.equal((await readFile(new URL('../scripts/copy-ui.mjs', import.meta.url), 'utf8')).includes("'src/preload/story-video-media.cjs', 'dist/preload/story-video-media.cjs'"), true, 'the preload ships');
});
