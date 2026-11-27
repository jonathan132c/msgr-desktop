// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the isolated story video host. The PRODUCTION story-video.ts channel against
// fabricated replies (deadline, malformed, foreign, off-shape: each terminates the host), the SHIPPED story-video.js host over
// fixtures/stories/video-host.mjs (only Chromium's <video> / canvas faked), and the private process's request filter, page CSP
// and source pins (the voice-isolation.test.mjs model).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mayStoryVideoRequest, windowPreferences } from '../dist/main/security.js';
import { createStoryVideo, storyVideoDeadlineMs, storyVideoProtocol, videoFrameEdge } from '../dist/main/story-video.js';
import { videoHosts } from './fixtures/stories/video-host.mjs';
import { videoCanary, videoPlain } from './fixtures/stories/viewer-ui.mjs';

const read = (file) => readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');
function channelFixture() {
  let receive, stopped = false;
  const sent = [], due = new Set();
  const timer = (fn, ms) => { const t = { fn, ms }; due.add(t); return () => due.delete(t); };
  const output = createStoryVideo({ post: (q) => sent.push(q), onMessage: (fn) => { receive = fn; }, onFailure: () => {}, stop: () => { stopped = true; } }, timer);
  const reply = (changes = {}) => { const q = sent.at(-1); receive({ v: storyVideoProtocol, id: q.id, generation: q.generation, state: 'ready', muted: false, width: 4, height: 6, duration: 8000, rgba: new Uint8Array(0), ...changes }); };
  return { output, sent, due, reply, receive: (v) => receive(v), stopped: () => stopped };
}

test('MSGR-23.13 AC8: the deadline, a malformed, foreign-generation, off-size or unsolicited reply each terminate the host', async () => {
  for (const fault of ['deadline', 'shape', 'generation', 'edge', 'duration', 'unsolicited']) {
    const f = channelFixture(), loading = f.output.load(videoPlain()), refused = assert.rejects(loading, /video failed/);
    if (fault === 'deadline') { const [t] = f.due; assert.equal(t.ms, storyVideoDeadlineMs); t.fn(); }
    else if (fault === 'unsolicited') f.receive({ v: storyVideoProtocol, id: 99, generation: f.sent[0].generation, state: 'ready', muted: false, width: 4, height: 6, duration: 8000, rgba: new Uint8Array(0) });
    else f.reply(fault === 'shape' ? { secret: 1 } : fault === 'generation' ? { generation: 0 } : fault === 'edge' ? { width: videoFrameEdge + 1 } : { duration: 600_001 });
    await refused;
    assert.equal(f.stopped(), true, fault);
  }
});

test('MSGR-23.13 AC8: a frame must be exactly the loaded size; a mute acknowledgement must say the asked state', async () => {
  const f = channelFixture();
  const loading = f.output.load(videoPlain()); f.reply(); assert.deepEqual({ ...(await loading) }, { width: 4, height: 6, duration: 8000 });
  assert.ok(f.sent[0].bytes.every((b) => b === 0), 'the posted copy is zeroed once posted');
  const frame = f.output.frame(); f.reply({ state: 'frame', rgba: new Uint8Array(96).fill(3) });
  assert.equal((await frame).rgba.length, 96);
  const muting = f.output.mute(true); f.reply({ state: 'paused', muted: true }); await muting;
  const wrong = f.output.frame(), refused = assert.rejects(wrong, /video failed/);
  const bad = new Uint8Array(96).fill(5);
  f.reply({ state: 'frame', muted: false, rgba: bad }); // the host claims unmuted after a mute
  await refused;
  assert.equal(f.stopped(), true);
  assert.ok(bad.every((b) => b === 0), 'a refused frame\'s pixels are zeroed');
  await assert.rejects(f.output.play(), /video failed/, 'a stopped host takes nothing more');
});

test('MSGR-23.13 AC8: the shipped host decodes an MP4 handed once, plays and mutes ITS element, and answers frames fit within the stage edge', async () => {
  const hosts = videoHosts({ videoWidth: 1920, videoHeight: 1080, duration: 3.5 });
  const out = hosts.create(), host = hosts.hosts[0];
  const meta = await out.load(videoPlain());
  assert.deepEqual({ ...meta }, { width: videoFrameEdge, height: 394, duration: 3500 });
  assert.equal(Buffer.from(await host.handed[0].arrayBuffer()).includes(Buffer.from(videoCanary)), true);
  assert.match(host.urls[0], /^blob:file:\/\/\/[0-9a-f-]{36}$/);
  assert.equal(mayStoryVideoRequest(host.urls[0], 'file:///app/dist/renderer/story-video.html'), true, 'the request filter admits the host\'s own blob:');
  assert.equal(host.audio(), 'paused', 'loaded paused');
  await out.play(); assert.equal(host.audio(), 'audible');
  await out.mute(true); assert.equal(host.audio(), 'muted');
  const f = await out.frame();
  assert.deepEqual([f.width, f.height, f.rgba.length], [videoFrameEdge, 394, videoFrameEdge * 394 * 4]);
  assert.deepEqual(host.draws.at(-1), { w: videoFrameEdge, h: 394, playing: true, muted: true });
  await out.mute(false); await out.pause(); assert.equal(host.audio(), 'paused');
  out.stop();
  assert.equal(host.audio(), 'silent');
  assert.deepEqual(host.revoked, host.urls, 'the blob: URL is revoked with the host');
});

test('MSGR-23.13 AC8: the shipped host refuses a non-MP4, an undecodable file and a video past 10 min before answering ready', async () => {
  for (const [name, options, bytes] of [['not ftyp', {}, Buffer.from('definitely not an mp4 file')], ['undecodable', { decode: false }, videoPlain()],
    ['too long', { duration: 601 }, videoPlain()], ['too large a source', { videoWidth: 9000 }, videoPlain()]]) {
    const hosts = videoHosts(options), out = hosts.create();
    await assert.rejects(out.load(bytes), /video (decode|failed)/, name);
    assert.equal(hosts.hosts[0].stopped, true, name);
  }
});

test('MSGR-23.13 AC8: the private process keeps the sandbox and exact assets; the conversation renderer never decodes video or creates media URLs', async () => {
  assert.equal(windowPreferences().sandbox, true); assert.equal(windowPreferences().contextIsolation, true); assert.equal(windowPreferences().nodeIntegration, false);
  const entry = 'file:///app/dist/renderer/story-video.html';
  for (const url of [entry, 'file:///app/dist/renderer/story-video.js', 'blob:file:///0a1b2c3d-0000-4000-8000-000000000001']) assert.equal(mayStoryVideoRequest(url, entry), true, url);
  for (const url of [entry + '?x', 'file:///app/dist/renderer/index.html', 'file:///etc/passwd', 'https://objects.test/a', 'blob:https://evil.example/0a1b2c3d-0000-4000-8000-000000000001',
    'blob:x', 'devtools://x', 'data:video/mp4;base64,AAAA']) assert.equal(mayStoryVideoRequest(url, entry), false, url);
  assert.equal(mayStoryVideoRequest(entry, 'file:///app/dist/renderer/index.html'), false, 'only the story video page');
  const page = await read('renderer/story-video.html'), host = await read('main/story-video-electron.ts');
  assert.match(page, /default-src 'none'; script-src 'self'; media-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'/);
  assert.match(host, /MessageChannelMain/); assert.match(host, /mainFrame.postMessage/); assert.match(host, /cache: false/);
  assert.ok(host.indexOf('setAudioMuted(true)') < host.indexOf('win.destroy()'));
  assert.equal((host.match(/session\.fromPartition\(/g) ?? []).length, 1);
  assert.match(host, /export const storyVideoPartition = 'msgr-story-video';/);
  assert.match(host, /clearStorageData\(\)/);
  assert.doesNotMatch(await read('renderer/stories-viewer.js'), /createElement\('video'\)|<video|createObjectURL|decodeAudioData|fetch\(|XMLHttpRequest|WebSocket/);
  assert.doesNotMatch(await read('preload/story-video.cjs'), /exposeInMainWorld|\.invoke\(|\.send\(|require\('(?!electron)/);
  assert.match(await read('../scripts/copy-ui.mjs'), /src\/preload\/story-video\.cjs/);
});
