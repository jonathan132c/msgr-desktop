// MSGR-15.14-DESKTOP: the public-path facts (only the registry, the dispatcher and the shipped markup), so the pre-fix baseline can run
// this file alone and fail on behaviour, not on a missing import (test/fixtures/call-devices/prefix-red.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';

const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
const entry = 'file:///app/dist/renderer/index.html';

test('MSGR-15.14 the registry has the four calls capabilities and the dispatcher accepts a well-formed devices request', async () => {
  assert.deepEqual(Object.keys(capabilities).filter((c) => c.startsWith('calls.')), ['calls.devices', 'calls.device', 'calls.allow', 'calls.choose']);
  assert.equal(validateCapabilityRequest('calls.devices', { revision: -1 }).ok, true);
  assert.equal(validateCapabilityRequest('calls.choose', { kind: 'microphone', ref: 'raw-device-id' }).ok, false);
  const view = { schemaVersion: 1, microphoneState: 'unasked', speakerState: 'unasked', cameraState: 'unasked', microphones: 0, speakers: 0, cameras: 0,
    microphone: -1, speaker: -1, camera: -1, notice: '', revision: 0 };
  assert.deepEqual(await dispatchCapability({ 'calls.devices': () => view }, { senderUrl: entry, entrypoint: entry, channel: 'calls.devices', payload: { revision: -1 } }), view);
});

test('MSGR-15.14 Settings > Calls ships a labelled Choose button and picker for the microphone, the speaker and the camera', () => {
  for (const kind of ['microphone', 'speaker', 'camera']) {
    assert.match(html, new RegExp(`<button id="calls-${kind}-choose"[^>]*>Choose ${kind}</button>`), `${kind} Choose button`);
    assert.match(html, new RegExp(`<select id="calls-${kind}-device"[^>]*aria-label="[A-Z][a-z]+"[^>]* hidden></select>`), `${kind} picker`);
  }
});

test('MSGR-15.14 AC2 the Calls status is a polite live region and the section no longer says calls are unavailable', () => {
  assert.match(html, /<p id="calls-status"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.doesNotMatch(html, /Calls are not available on this computer yet/);
});

test('MSGR-15.14 AC1 the shipped page loads the call-settings script and its theme file', () => {
  assert.match(html, /<script src="\.\/call-settings\.js" defer><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\.\/call-settings\.css">/);
});
