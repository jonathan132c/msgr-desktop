import { app, BrowserWindow, session } from 'electron';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { attachmentRoutes } from '../../dist/main/attachment-ports.js';
import { sealChunked, sealedLength } from '../../dist/main/attachments-codec.js';
import { dispatchCapability, windowPreferences } from '../../dist/main/security.js';
import { storyMedia } from '../../dist/main/story-media.js';
import { electronStoryVideo, storyVideoPartition } from '../../dist/main/story-video-electron.js';
import { storiesViewerBoundary } from '../../dist/main/stories-viewer-boundary.js';
import { storedStory } from '../fixtures/stories/stories-ui.mjs';
import { storyState } from '../fixtures/stories/state.mjs';
import { within } from '../fixtures/settings/settings-ui.mjs';
import { launchDigest } from './evidence.mjs';

const id = 'fedcba98-7654-4321-8765-0123456789ab';
const entrypoint = new URL('../../dist/renderer/index.html', import.meta.url).href;
const reportDir = new URL('../fixtures/stories/retained/', import.meta.url);
const reportFile = new URL(`video-${process.platform}-${process.arch}.json`, reportDir);
const fixtureWindow = () => new BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), partition: 'msgr-story-video-fixture',
  backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
const digest = (bytes) => createHash('sha256').update(bytes).digest();

async function fixture(win) {
  await win.loadURL('about:blank');
  return Buffer.from(await within(win.webContents.executeJavaScript(`(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 64; document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d'), stream = canvas.captureStream(24);
    const audio = new AudioContext(), destination = audio.createMediaStreamDestination(), tone = audio.createOscillator();
    tone.frequency.value = 520; tone.connect(destination); tone.start(); await audio.resume();
    const tracks = [...stream.getVideoTracks(), ...destination.stream.getAudioTracks()];
    const mimeType = ['video/mp4;codecs=avc1.42001f,mp4a.40.2', 'video/mp4'].find(MediaRecorder.isTypeSupported);
    if (!mimeType) throw new Error('MP4 recorder unavailable');
    try {
      const recorder = new MediaRecorder(new MediaStream(tracks), { mimeType });
      const data = [], stopped = new Promise((resolve, reject) => {
        recorder.ondataavailable = ({ data: blob }) => data.push(blob);
        recorder.onstop = resolve;
        recorder.onerror = reject;
      });
      recorder.start();
      for (let i = 0; i < 110; i++) {
        await new Promise(requestAnimationFrame);
        ctx.fillStyle = i < 55 ? '#d83b24' : '#2348ce';
        ctx.fillRect(0, 0, 96, 64);
      }
      recorder.stop(); await stopped;
      return [...new Uint8Array(await new Blob(data).arrayBuffer())];
    } finally { for (const track of tracks) track.stop(); await audio.close(); }
  })()`, true), 'MP4 fixture recorder stops'));
}

export async function storyVideoProbe() {
  const win = fixtureWindow();
  let bytes;
  try { bytes = await fixture(win); } finally { win.destroy(); }
  assert.equal(bytes.toString('ascii', 4, 8), 'ftyp');
  const source = digest(bytes).toString('hex');
  const key = Buffer.alloc(32, 0x39), nonce = Buffer.alloc(12, 0xbb);
  const sealed = sealChunked(key, nonce, bytes);
  const now = 1_800_000_000_000, story = storedStory({ authorAci: id, timestamp: now }), declaredDuration = 5000;
  story.text = null;
  story.attachment = { attachmentId: id, viewOnce: false, contentType: 'video/mp4', duration: declaredDuration,
    size: bytes.length, key: key.toString('base64'), nonce: nonce.toString('base64'), digest: digest(sealed).toString('base64') };
  bytes.fill(0); key.fill(0); nonce.fill(0);
  const { stories } = storyState({ seed: [story], now, members: () => [{ aci: story.authorAci, row: { kind: 'direct' } }] }), calls = [];
  const url = 'https://example.org/video?signature=fixture';
  const auth = { aci: id, deviceId: 2, authPassword: 'fixture-credential' };
  const routes = attachmentRoutes(async (method, path, received) => {
    assert.deepEqual([method, path, received], ['GET', `/v1/attachments/${id}/download-url`, auth]);
    calls.push('authenticated download-url');
    return { status: 200, body: Buffer.from(JSON.stringify({ downloadUrl: url })) };
  });
  let host;
  const hostEvents = [];
  const viewer = storiesViewerBoundary({ service: () => stories, allowed: () => true,
    media: storyMedia({ auth: () => auth, routes, transfer: { get: async (target, limit) => {
      assert.equal(target, url);
      assert.equal(limit, sealedLength(story.attachment.size));
      calls.push('bounded signed GET'); return sealed;
    } }, decoder: {} }), video: (plain) => {
      const output = electronStoryVideo(plain);
      host = BrowserWindow.getAllWindows().find((window) => window.webContents.session === outputSession());
      const debug = host.webContents.debugger;
      debug.attach();
      debug.on('message', (_event, method, params) => {
        if (method === 'Network.loadingFailed') hostEvents.push({ method, error: params.errorText, reason: params.blockedReason });
        if (method === 'Media.playerErrorsRaised') hostEvents.push({ method, errors: params.errors.map(({ code, errorType }) => ({ code, errorType })) });
      });
      host.webContents.on('did-fail-load', (_event, code) => hostEvents.push({ method: 'did-fail-load', code }));
      host.webContents.on('did-finish-load', () => {
        hostEvents.push({ method: 'did-finish-load' });
        void host.webContents.executeJavaScript(`(() => {
          const v = document.querySelector('video');
          if (!v) return console.debug('fixture-host missing video element');
          for (const event of ['loadstart', 'loadedmetadata', 'loadeddata', 'play', 'playing', 'error']) v.addEventListener(event,
            () => console.debug('fixture-host ' + event + ' ' + v.readyState + ' ' + v.duration + ' ' + (v.error?.code ?? '')));
          console.debug('fixture-host initial ' + Boolean(v.src) + ' ' + v.readyState);
        })()`).catch(() => undefined);
      });
      host.webContents.on('console-message', ({ message }) => { if (message.startsWith('fixture-host ')) hostEvents.push(message); });
      void debug.sendCommand('Network.enable').catch(() => undefined);
      void debug.sendCommand('Media.enable').catch(() => undefined);
      return output;
    } });
  const call = (channel, payload) => dispatchCapability(viewer.handlers, { channel, payload, senderUrl: entrypoint, entrypoint });
  const request = { ref: stories.list()[0].ref, index: 0 };
  const poll = (muted, paused) => call('stories.media', { ...request, muted, paused });
  const run = (script) => host.webContents.executeJavaScript(script);
  try {
    await call('stories.open', request);
    await call('stories.story', request);
    const first = await within((async () => {
      for (;;) {
        const answer = await poll(true, false);
        if (answer.state !== 'busy') return answer;
        await delay(75);
      }
    })(), 'first decoded video frame', 9000);
    assert.equal(first.state, 'video', JSON.stringify(hostEvents));
    assert.deepEqual([first.width, first.height, first.duration], [96, 64, declaredDuration]);
    assert.deepEqual(calls, ['authenticated download-url', 'bounded signed GET']);
    assert.ok(sealed.every((byte) => byte === 0));
    const pixels = Buffer.from(first.rgba, 'base64');
    assert.equal(pixels.length, 96 * 64 * 4);
    assert.ok(pixels[0] > pixels[2] && pixels[3] === 255, 'Chromium decoded the red frame');
    pixels.fill(0);
    const firstControl = await run("(() => { const v = document.querySelector('video'); return [v.muted, v.paused]; })()");
    await poll(false, true);
    const paused = await run("(() => { const v = document.querySelector('video'); return [v.muted, v.paused]; })()");
    await poll(false, false);
    const resumed = await run("(() => { const v = document.querySelector('video'); return [v.muted, v.paused]; })()");
    assert.deepEqual([firstControl, paused, resumed], [[true, false], [false, true], [false, false]]);
    const audio = await within(run(`(async () => {
      const video = document.querySelector('video');
      while (!video.webkitAudioDecodedByteCount && !video.ended) await new Promise(requestAnimationFrame);
      return video.webkitAudioDecodedByteCount > 0;
    })()`), 'isolated Chromium decodes audio');
    assert.equal(audio, true);
    const hostile = await run(`(async () => ({
      node: [typeof process, typeof require, typeof window.msgr].join(','),
      opened: window.open('about:blank') !== null,
      remote: await fetch('https://example.org/').then(() => true, () => false),
      file: await fetch('file:///etc/hosts').then(() => true, () => false),
      permission: await navigator.permissions.query({ name: 'camera' }).then((p) => p.state)
    }))()`);
    assert.deepEqual(hostile, { node: 'undefined,undefined,undefined', opened: false, remote: false, file: false, permission: 'denied' });
    const decodedDuration = await run("document.querySelector('video').duration");
    assert.ok(Number.isFinite(decodedDuration) && decodedDuration > 0);
    const destroyed = once(host, 'closed');
    await call('stories.open', { index: -1, ref: '' });
    await within(destroyed, 'private video window destroyed');
    await mkdir(reportDir, { recursive: true });
    await writeFile(reportFile, JSON.stringify({ sourceDigest: await launchDigest(), fixtureDigest: source, platform: process.platform, arch: process.arch,
      electron: process.versions.electron, chrome: process.versions.chrome, dimensions: [first.width, first.height],
      declaredDuration, decodedDuration, controls: { first: firstControl, paused, resumed }, audioDecoded: audio, hostile, destroyed: true }, null, 2) + '\n');
  } finally { viewer.close(); }
}

const outputSession = () => session.fromPartition(storyVideoPartition);
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  app.enableSandbox();
  app.on('window-all-closed', () => {});
  void app.whenReady().then(storyVideoProbe).then(() => app.exit(0), (error) => {
    process.stderr.write(String(error) + '\n'); app.exit(1);
  });
}
