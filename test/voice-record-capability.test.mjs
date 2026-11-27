// MSGR-14.13-DESKTOP AC3: the recorder's public surface is the reviewed registry, its preload channel list and the boundary
// TOGETHER: opaque refs, state words and bounded numbers only; a malformed request never reaches the recorder; an off-shape
// answer never reaches the renderer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { recordCapabilities } from '../dist/main/voice-record-boundary.js';
import { recordStates } from '../dist/main/voice-record.js';

const entrypoint = 'file:///app/dist/renderer/index.html';
const channels = ['voice.recordStatus', 'voice.recordList', 'voice.recordDevice', 'voice.recordChoose', 'voice.recordStart', 'voice.recordStop', 'voice.recordCancel', 'voice.recordSend'];
const view = { schemaVersion: 1, state: 'recording', elapsed: 1200, devices: 2, device: 1, limit: false, revision: 3 };
const call = (channel, payload, answer = () => view) => dispatchCapability({ [channel]: answer }, { senderUrl: entrypoint, entrypoint, channel, payload });

test('the registry, the preload list and the boundary carry exactly the eight record channels, newest last', async () => {
  assert.deepEqual(Object.keys(capabilities).slice(-8), channels);
  assert.deepEqual(Object.keys(recordCapabilities), channels);
  for (const c of channels) assert.equal(capabilities[c], recordCapabilities[c], `${c} is the reviewed spec itself`);
  assert.deepEqual(capabilities['voice.recordStart'].request, { chatRef: 'string' });
  assert.deepEqual(capabilities['voice.recordChoose'].request, { ref: 'string' });
  assert.deepEqual(capabilities['voice.recordDevice'].response, { schemaVersion: 'number', found: 'boolean', ref: 'string', label: 'string', selected: 'boolean' });
  for (const c of channels.filter((x) => x !== 'voice.recordDevice')) assert.deepEqual(Object.keys(capabilities[c].response), Object.keys(view), c);
  // No field may name an audio byte, a device id, a path, a URL or key material, either way.
  for (const c of channels) for (const f of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) {
    assert.doesNotMatch(f, /bytes|audio|deviceId|path|url|key|secret/i, `${c}.${f}`);
  }
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  for (const c of channels) assert.ok(preload.includes(`'${c}'`), c);
});

test('malformed refs, indexes and revisions are refused before the recorder runs', async () => {
  let calls = 0;
  const cases = [['voice.recordStart', { chatRef: 'mic-usb' }], ['voice.recordStart', { chatRef: 'A'.repeat(32) }], ['voice.recordStart', { chatRef: '', extra: 1 }],
    ['voice.recordChoose', { ref: 'mic-usb' }], ['voice.recordChoose', { ref: 'a'.repeat(33) }], ['voice.recordChoose', { ref: 1 }],
    ...[-1, 32, 1.5, NaN, Infinity].map((index) => ['voice.recordDevice', { index }]),
    ...[-2, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1].map((revision) => ['voice.recordStatus', { revision }]),
    ['voice.recordStop', { force: true }], ['voice.recordList', { deviceId: 'mic-usb' }]];
  for (const [channel, payload] of cases) await assert.rejects(call(channel, payload, () => { calls++; return view; }), /^Error: capability refused$/, `${channel} ${JSON.stringify(payload)}`);
  assert.equal(calls, 0);
  assert.deepEqual(await call('voice.recordChoose', { ref: '' }), view, 'the system default ("") is a valid choice');
});

test('answers outside the reviewed bounds never reach the renderer', async () => {
  assert.deepEqual(await call('voice.recordStatus', { revision: -1 }), view);
  for (const state of recordStates) assert.equal((await call('voice.recordStatus', { revision: -1 }, () => ({ ...view, state, device: -1 }))).state, state);
  for (const change of [{ schemaVersion: 2 }, { state: 'mic-usb' }, { elapsed: 600001 }, { elapsed: -1 }, { elapsed: 1.5 }, { devices: 33 },
    { device: 2 }, { device: -2 }, { revision: -1 }, { limit: 'no' }, { deviceId: 'mic-usb' }]) {
    await assert.rejects(call('voice.recordStatus', { revision: -1 }, () => ({ ...view, ...change })), /^Error: capability refused$/, JSON.stringify(change));
  }
  const device = { schemaVersion: 1, found: true, ref: 'a'.repeat(32), label: 'USB Microphone', selected: false };
  assert.deepEqual(await call('voice.recordDevice', { index: 0 }, () => device), device);
  for (const change of [{ ref: 'mic-usb' }, { label: 'USB\u0000Microphone' }, { label: 'x'.repeat(257) }, { found: false }, { deviceId: 'mic-usb' }]) {
    await assert.rejects(call('voice.recordDevice', { index: 0 }, () => ({ ...device, ...change })), /^Error: capability refused$/, JSON.stringify(change));
  }
  assert.deepEqual(await call('voice.recordDevice', { index: 0 }, () => ({ schemaVersion: 1, found: false, ref: '', label: '', selected: false })).then((d) => d.found), false);
});

test('only the workspace entrypoint may call: the capture host page (and anything else) is refused', async () => {
  for (const senderUrl of ['file:///app/dist/renderer/voice-record.html', 'file:///app/dist/renderer/voice-media.html', 'https://example.com/']) {
    await assert.rejects(dispatchCapability({ 'voice.recordStart': () => view }, { senderUrl, entrypoint, channel: 'voice.recordStart', payload: { chatRef: 'a'.repeat(32) } }), /capability refused/);
  }
});
