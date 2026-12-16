// MSGR-15.14-DESKTOP: the calls.* capabilities through the production dispatcher (security.ts) over the production boundary
// (call-devices-boundary.ts) and service: what is accepted, what is refused whole, that no device id crosses, the in-context ask's
// focus rule, and the size gate of the two files the registry and the composition live in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { callDevicesBoundary } from '../dist/main/call-devices-boundary.js';
import { bindWorkspaceCapabilities, createVoiceRecordConsent } from '../dist/main/voice-record-boundary.js';
import { callCopy } from '../dist/main/call-devices.js';
import { harness } from './fixtures/call-devices/harness.mjs';

const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
const refused = (promise, name) => assert.rejects(promise, /capability refused/, name);
const lines = async (path) => (await readFile(new URL(`../${path}`, import.meta.url), 'utf8')).split('\n').length - 1;

function chain({ focused = true, ...options } = {}) {
  let focus = focused; // mutable: the main window gains and loses focus while the renderer's request is in flight
  const h = harness(options), handlers = callDevicesBoundary(h.service, () => focus);
  return { h, handlers, ask: (channel, payload) => call(handlers, channel, payload), focus: (value) => { focus = value; } };
}

test('MSGR-15.14 the four channels are registered with exactly the reviewed request shapes', () => {
  assert.deepEqual(Object.keys(capabilities).filter((c) => c.startsWith('calls.')), ['calls.devices', 'calls.device', 'calls.allow', 'calls.choose']);
  assert.deepEqual(capabilities['calls.devices'].request, { revision: 'number' });
  assert.deepEqual(capabilities['calls.device'].request, { kind: 'string', index: 'number' });
  assert.deepEqual(capabilities['calls.allow'].request, { kind: 'string' });
  assert.deepEqual(capabilities['calls.choose'].request, { kind: 'string', ref: 'string' });
  const ok = (channel, payload) => validateCapabilityRequest(channel, payload).ok;
  assert.equal(ok('calls.devices', { revision: -1 }), true); assert.equal(ok('calls.choose', { kind: 'camera', ref: '' }), true);
  assert.equal(ok('calls.choose', { kind: 'speaker', ref: 'a'.repeat(32) }), true);
});

test('MSGR-15.14 a request outside the closed kinds, refs, ranges or shape is refused whole before any handler runs', async () => {
  const { h, handlers, ask } = chain();
  const bad = [['calls.devices', { revision: -2 }], ['calls.devices', { revision: 1.5 }], ['calls.devices', { revision: 0, extra: 1 }], ['calls.devices', {}],
    ['calls.device', { kind: 'screen', index: 0 }], ['calls.device', { kind: 'microphone', index: 32 }], ['calls.device', { kind: 'microphone', index: -1 }],
    ['calls.allow', { kind: 'Microphone' }], ['calls.allow', { kind: '' }], ['calls.allow', { kind: 'microphone', deviceId: 'raw' }],
    ['calls.choose', { kind: 'camera', ref: 'raw-device-b' }], ['calls.choose', { kind: 'camera', ref: 'A'.repeat(32) }], ['calls.choose', { kind: 'camera', ref: 'a'.repeat(31) }],
    ['calls.choose', { kind: 'projector', ref: '' }], ['calls.choose', { kind: 'camera' }]];
  for (const [channel, payload] of bad) await refused(ask(channel, payload), `${channel} ${JSON.stringify(payload)}`);
  assert.deepEqual([h.asks, h.listings.length, h.writes.length], [[], 0, 0], 'no handler ran');
  await refused(dispatchCapability(handlers, { senderUrl: 'file:///other.html', entrypoint: entry, channel: 'calls.devices', payload: { revision: -1 } }), 'a foreign frame');
});

test('MSGR-15.14 AC1 the picker flow through the dispatcher: ask, list by ref, choose, and the answers carry no device id', async () => {
  const { h, ask } = chain();
  assert.equal((await ask('calls.allow', { kind: 'microphone' })).state, 'ready');
  const view = await ask('calls.devices', { revision: -1 });
  assert.deepEqual([view.microphoneState, view.microphones, view.microphone, view.notice], ['ready', 2, -1, '']);
  const rows = [await ask('calls.device', { kind: 'microphone', index: 0 }), await ask('calls.device', { kind: 'microphone', index: 1 })];
  assert.deepEqual(rows.map((r) => [r.found, r.label, r.selected]), [[true, 'Desk microphone', false], [true, 'Headset microphone', false]]);
  const chosen = await ask('calls.choose', { kind: 'microphone', ref: rows[1].ref });
  assert.equal(chosen.microphone, 1);
  assert.equal((await ask('calls.device', { kind: 'microphone', index: 1 })).selected, true);
  assert.deepEqual(await ask('calls.device', { kind: 'microphone', index: 9 }), { schemaVersion: 1, found: false, ref: '', label: '', selected: false });
  assert.ok(!JSON.stringify([view, rows, chosen]).includes('raw-'), 'no device id crosses');
  await ask('calls.choose', { kind: 'microphone', ref: 'f'.repeat(32) });
  assert.equal(h.writes.length, 1, 'a ref that names no listed device changes nothing');
});

test('MSGR-15.14 AC2 the in-context ask is answered without asking unless the main window is focused', async () => {
  const { h, ask } = chain({ focused: false });
  assert.deepEqual(await ask('calls.allow', { kind: 'camera' }), { schemaVersion: 1, state: 'unasked' });
  assert.deepEqual([h.asks, h.listings.length], [[], 0]);
  const denied = chain(); denied.h.state.os.camera = false;
  assert.deepEqual(await denied.ask('calls.allow', { kind: 'camera' }), { schemaVersion: 1, state: 'denied' });
  assert.equal((await denied.ask('calls.devices', { revision: -1 })).notice, callCopy.denied('camera'));
});

test('MSGR-15.14 a handler answer outside main\'s closed copy and bounds is refused, never relayed', async () => {
  const good = { schemaVersion: 1, microphoneState: 'ready', speakerState: 'unasked', cameraState: 'unasked', microphones: 2, speakers: 0, cameras: 0,
    microphone: -1, speaker: -1, camera: -1, notice: '', revision: 3 };
  const row = { schemaVersion: 1, found: true, ref: 'a'.repeat(32), label: 'Desk', selected: false };
  assert.deepEqual(await call({ 'calls.devices': () => good }, 'calls.devices', { revision: -1 }), good);
  for (const [name, answer] of [['a state word outside the set', { ...good, microphoneState: 'listening' }], ['a notice main never writes', { ...good, notice: 'Your chosen microphone is on fire.' }],
    ['a count over 32', { ...good, microphones: 33 }], ['a selected row past the list', { ...good, microphone: 2 }], ['an off row below -2', { ...good, microphone: -3 }],
    ['the speaker OFF', { ...good, speakerState: 'ready', speakers: 1, speaker: -2 }], ['rows of an unlisted kind', { ...good, cameras: 1 }],
    ['a selection of an unlisted kind', { ...good, camera: 0 }], ['a deviceId field', { ...good, deviceId: 'raw-mic-a' }], ['a missing field', { ...good, revision: undefined }]]) {
    await refused(call({ 'calls.devices': () => answer }, 'calls.devices', { revision: -1 }), name);
  }
  assert.deepEqual(await call({ 'calls.device': () => row }, 'calls.device', { kind: 'microphone', index: 0 }), row);
  for (const [name, answer] of [['a raw device id as the ref', { ...row, ref: 'raw-mic-a' }], ['a label over 96 characters', { ...row, label: 'x'.repeat(97) }],
    ['a control character in the label', { ...row, label: 'Desk\u0000' }], ['a found:false row that is not empty', { ...row, found: false }],
    ['a found:false row with a ref', { ...row, found: false, label: '', selected: false }], ['a deviceId field', { ...row, deviceId: 'raw' }]]) {
    await refused(call({ 'calls.device': () => answer }, 'calls.device', { kind: 'microphone', index: 0 }), name);
  }
  await refused(call({ 'calls.allow': () => ({ schemaVersion: 1, state: 'granted' }) }, 'calls.allow', { kind: 'camera' }), 'an allow state outside the set');
  await refused(call({ 'calls.allow': () => { throw new Error('/Users/x/secret'); } }, 'calls.allow', { kind: 'camera' }), 'a throwing handler');
});

test('MSGR-15.14 the preload lets the renderer reach exactly the four calls channels', async () => {
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  for (const channel of ['calls.devices', 'calls.device', 'calls.allow', 'calls.choose']) assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`), channel);
  assert.doesNotMatch(preload, /'calls\.(?!devices|device|allow|choose)/);
});

test('MSGR-15.14 review: the preload sends calls.allow only right after the user\'s own trusted click on that kind\'s Choose button', async () => {
  const listeners = new Map(), calls = [];
  const document = { addEventListener: (type, listener) => listeners.set(type, listener) };
  let bridge;
  const electron = { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
    ipcRenderer: { invoke: async (channel, payload) => { calls.push([channel, payload]); return { schemaVersion: 1, state: 'ready' }; } } };
  runInNewContext(await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8'), { require: () => electron, document, Event });
  const button = (kind, expanded = 'false') => ({ id: `calls-${kind}-choose`, getAttribute: (name) => (name === 'aria-expanded' ? expanded : null) });
  const click = (target, isTrusted = true) => listeners.get('click')?.({ isTrusted, target });
  const ask = (kind) => bridge.invoke('calls.allow', { kind });
  await refused(ask('camera'), 'no click at all');
  click(button('camera'), false);
  await refused(ask('camera'), 'a script-made click');
  click(button('microphone'));
  await refused(ask('camera'), 'a click on another kind\'s button');
  click(button('camera', 'true'));
  await refused(ask('camera'), 'a click that closes an open picker');
  click({ id: 'calls-camera-device', getAttribute: () => null });
  await refused(ask('camera'), 'a click elsewhere');
  await refused(bridge.invoke('calls:trusted-allow', { kind: 'camera' }), 'the private route by name');
  assert.deepEqual(calls, []);
  click(button('camera'));
  assert.deepEqual(await ask('camera'), { schemaVersion: 1, state: 'ready' });
  await refused(ask('camera'), 'one click, one ask');
  await bridge.invoke('calls.devices', { revision: -1 });
  assert.deepEqual(calls, [['calls:trusted-allow', { kind: 'camera' }], ['calls.devices', { revision: -1 }]]);
});

test('MSGR-15.14 review: main binds calls.allow only to the trusted route, answered only for the focused, current workspace window', async () => {
  const routes = new Map(), h = harness(), senderFrame = { url: entry }, sender = { mainFrame: senderFrame };
  let focused = false;
  const win = { isFocused: () => focused, isDestroyed: () => false, webContents: sender };
  bindWorkspaceCapabilities(callDevicesBoundary(h.service, () => true), { entrypoint: entry, window: () => win, eligible: () => false,
    consent: createVoiceRecordConsent(), dialog: { showMessageBox: () => assert.fail('no dialog') },
    ipc: { handle: (route, handle) => routes.set(route, handle), removeHandler: (route) => routes.delete(route) } });
  assert.equal(routes.has('calls.allow'), false, 'no generic route asks the OS');
  const allow = (event) => routes.get('calls:trusted-allow')(event, { kind: 'camera' });
  await refused(allow({ sender, senderFrame }), 'an unfocused window');
  focused = true;
  await refused(allow({ sender, senderFrame: { url: 'file:///other.html' } }), 'a foreign frame');
  await refused(allow({ sender: { mainFrame: senderFrame }, senderFrame }), 'another webContents');
  assert.deepEqual(h.asks, [], 'nothing was asked');
  assert.equal((await allow({ sender, senderFrame })).state, 'ready');
  assert.deepEqual(h.asks, ['camera']);
});

test('MSGR-11.257 N1 calls.choose is answered with the unchanged view and no write unless the main window is focused', async () => {
  const { h, ask, focus } = chain();
  await h.open('microphone');
  const listed = await ask('calls.device', { kind: 'microphone', index: 1 });
  focus(false);
  const held = await ask('calls.choose', { kind: 'microphone', ref: listed.ref });
  assert.equal(h.writes.length, 0, 'an unfocused window seals nothing');
  assert.deepEqual([held.microphoneState, held.microphone, held.notice], ['ready', -1, '']);
  assert.equal((await ask('calls.device', { kind: 'microphone', index: 1 })).selected, false);
  focus(true);
  const chosen = await ask('calls.choose', { kind: 'microphone', ref: listed.ref });
  assert.equal(h.writes.length, 1, 'the same request is sealed once the window is focused');
  assert.equal(chosen.microphone, 1);
});

test('MSGR-15.14 the size gate: main.ts and security.ts stay within the 700-line limit the registry and composition need', async () => {
  assert.ok(await lines('src/main/main.ts') <= 700, `main.ts has ${await lines('src/main/main.ts')} lines`);
  assert.ok(await lines('src/main/security.ts') <= 700, `security.ts has ${await lines('src/main/security.ts')} lines`);
  for (const file of ['call-devices', 'call-devices-host', 'call-devices-media', 'call-devices-security', 'call-devices-boundary']) {
    assert.ok(await lines(`src/main/${file}.ts`) < 500, `${file}.ts is under the warning size`);
  }
});
