// MSGR-15.10-DESKTOP: the public-path facts (only the registry, the dispatcher, the shipped markup and the shipped sources), so the
// pre-fix baseline can run this file alone and fail on behaviour, not on a missing import (test/fixtures/calls/prefix-red-msgr-15-10.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { trustedCallRoutes } from '../dist/main/call-security.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8').catch(() => '');
const html = await read('src/renderer/index.html');
const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);

test('MSGR-15.10 the registry has call.camera, call.switchCamera and call.videoArea, and call.status / call.place carry the video fields', async () => {
  assert.deepEqual(Object.keys(capabilities).filter((c) => /^call\.(camera|switchCamera|videoArea)$/.test(c)), ['call.camera', 'call.switchCamera', 'call.videoArea']);
  assert.deepEqual(Object.keys(capabilities['call.place']?.request ?? {}), ['ref', 'video']);
  assert.deepEqual(Object.keys(capabilities['call.status']?.response ?? {}), ['schemaVersion', 'state', 'reason', 'incoming', 'muted', 'ringback', 'revision', 'video', 'camera', 'remoteVideo', 'cameraRef', 'window', 'withheld', 'withheldNote', 'share', 'shareLabel']); // MSGR-15.11-DESKTOP widened it in place with `window`, MSGR-16.3-DESKTOP with `withheld` / `withheldNote`, MSGR-15.12-DESKTOP with `share` / `shareLabel`
  assert.equal(validateCapabilityRequest('call.videoArea', { x: 0, y: 0, width: 320, height: 240 }).ok, true);
  assert.equal(validateCapabilityRequest('call.videoArea', { x: 0, y: 0, width: -1, height: 240 }).ok, false);
  assert.equal(validateCapabilityRequest('call.switchCamera', { ref: 'raw-camera-id' }).ok, false, 'a device ID is never a ref');
  assert.deepEqual(await dispatchCapability({ 'call.videoArea': () => ({ schemaVersion: 1, done: true }) },
    { senderUrl: entry, entrypoint: entry, channel: 'call.videoArea', payload: { x: 1, y: 2, width: 3, height: 4 } }), { schemaVersion: 1, done: true });
});

test('MSGR-15.10 the camera channels open a device, so IPC reaches them only as call:trusted-camera and call:trusted-switch-camera', async () => {
  assert.equal(trustedCallRoutes['call.camera'], 'call:trusted-camera');
  assert.equal(trustedCallRoutes['call.switchCamera'], 'call:trusted-switch-camera');
  assert.equal(trustedCallRoutes['call.videoArea'], undefined, 'reporting a rectangle opens nothing');
  for (const channel of ['call.camera', 'call.switchCamera']) {
    await assert.rejects(dispatchCapability({ [channel]: () => ({ schemaVersion: 1, done: true, camera: 'on' }) },
      { senderUrl: entry, entrypoint: entry, channel, payload: channel === 'call.camera' ? { on: true } : { ref }, trustedCall: false }), /capability refused/, channel);
  }
});

test('MSGR-15.10 the shipped page has Video call, the video area, the camera toggle and the camera list', () => {
  assert.match(html, /<button id="call-video"[^>]*>Video call<\/button>/);
  assert.match(html, /<div id="call-video-area"[^>]*hidden><\/div>/);
  assert.match(html, /<button id="call-camera"[^>]*>Turn camera on<\/button>/);
  assert.match(html, /<button id="call-camera-choose"[^>]*aria-expanded="false"[^>]*>Choose camera<\/button>/);
  assert.match(html, /<ul id="call-cameras"[^>]*role="listbox"[^>]*hidden><\/ul>/);
});

test('MSGR-15.10 the preload refuses call.camera and call.switchCamera on the generic bridge', async () => {
  const preload = await read('src/preload/preload.cjs');
  assert.match(preload, /const trustedOnly = Object\.freeze\(\[[^\]]*'call\.camera'[^\]]*'call\.switchCamera'[^\]]*\]\)/);
  assert.match(preload, /call:trusted-camera/);
  assert.match(preload, /call:trusted-switch-camera/);
});

test('MSGR-15.10 AC1 the call consumes CallDevices.forCall: the composition binds every leg through call-video.ts', async () => {
  const video = await read('src/main/call-video.ts'), compose = await read('src/main/call-compose.ts');
  assert.match(video, /devices\.forCall\(/);
  assert.match(compose, /bindCallMedia\(/);
  assert.doesNotMatch(compose, /media: \(events\) => host\(events\)/, 'no leg is opened without the chosen devices');
});
