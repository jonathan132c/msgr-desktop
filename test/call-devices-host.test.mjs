// MSGR-15.14-DESKTOP: the private call-device host. The permission predicates and the installed session handlers over a fake Electron
// runtime (call-devices-host.ts), the msgr-call-devices/1 protocol (call-devices-media.ts) and the host PAGE's own script
// (src/renderer/call-devices-media.js) run verbatim in a vm over a fake navigator: exact constraints, a device change is a `device`
// failure and never a new request. Every wait is on a promise the fake resolves, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createElectronCallDevices } from '../dist/main/call-devices-host.js';
import { callProtocol, createCallProtocol } from '../dist/main/call-devices-media.js';
import { callMediaPermission, mayCallMediaRequest } from '../dist/main/call-devices-security.js';
import { mayRecordMediaRequest, voiceRecordPermission } from '../dist/main/voice-record-security.js';
import { permissionDecision } from '../dist/main/security.js';
import { within } from './fixtures/call-devices/harness.mjs';

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const entryOf = (name = 'call-devices-media.html') => `file:///app/dist/renderer/${name}`;

function fakeRuntime() {
  const state = { windows: [], ports: [], handlers: {}, partitions: [], consent: null, crashed: [] };
  const session = { setPermissionRequestHandler(fn) { state.handlers.request = fn; }, setPermissionCheckHandler(fn) { state.handlers.check = fn; },
    webRequest: { onBeforeRequest(fn) { state.handlers.webRequest = fn; } } };
  const runtime = {
    session: { fromPartition(name, options) { state.partitions.push([name, options]); return session; } },
    systemPreferences: { askForMediaAccess: (kind) => { state.consent = { kind, ...deferred() }; return state.consent.promise; } },
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super(); this.options = options; state.windows.push(this);
        this.webContents = Object.assign(new EventEmitter(), { mainFrame: { postMessage() {} }, getURL() { return this.mainFrame.url; },
          setWindowOpenHandler() {}, isDestroyed: () => false, isCrashed: () => false, forcefullyCrashRenderer: () => { state.crashed.push(this); } });
      }
      async loadURL(url) { this.webContents.mainFrame.url = url; }
      isDestroyed() { return this.gone === true; }
      destroy() { this.gone = true; this.emit('closed'); }
    },
    MessageChannelMain: class {
      constructor() {
        const commands = [], posted = deferred();
        this.port1 = Object.assign(new EventEmitter(), { commands, posted, postMessage(v) { commands.push(v); posted.resolve(v); }, start() {}, close() {} });
        this.port2 = { close() {} }; state.ports.push(this.port1);
      }
    },
  };
  const last = () => state.windows.at(-1);
  const ask = (wc, permission, kind, override = {}) => {
    let answer;
    state.handlers.request(wc, permission, (v) => { answer = v; }, { requestingUrl: wc.getURL?.(), isMainFrame: true, mediaTypes: kind, ...override });
    return answer;
  };
  const check = (wc, permission, mediaType, override = {}) => state.handlers.check(wc, permission, 'file://', { requestingUrl: wc?.getURL?.(), isMainFrame: true, mediaType, ...override });
  return { runtime, state, last, ask, check };
}

test('MSGR-15.14 the permission predicate grants only the purpose\'s media types, from the exact entrypoint\'s main frame, while authorized', () => {
  const entry = entryOf();
  assert.equal(mayCallMediaRequest(entry, entry), true);
  assert.equal(mayCallMediaRequest(new URL('./call-devices-media.js', entry).href, entry), true);
  for (const url of [new URL('./voice-record-media.js', entry).href, new URL('./call-devices-worklet.js', entry).href, 'https://example.test/x.js']) assert.equal(mayCallMediaRequest(url, entry), false, url);
  const grant = (...args) => callMediaPermission(true, 'media', entry, entry, true, ...args);
  assert.equal(grant(['audio'], ['audio']), true); assert.equal(grant(['video'], ['video']), true); assert.equal(grant(['audio', 'video'], ['audio', 'video']), true);
  for (const [media, granted] of [[['video'], ['audio']], [['audio', 'video'], ['audio']], [[], ['audio']], [undefined, ['audio']], [['display'], ['audio']], [['audio'], []]]) {
    assert.equal(grant(media, granted), false, JSON.stringify([media, granted]));
  }
  assert.equal(callMediaPermission(false, 'media', entry, entry, true, ['audio'], ['audio']), false, 'not authorized');
  assert.equal(callMediaPermission(true, 'media', entry, entry, false, ['audio'], ['audio']), false, 'a subframe');
  assert.equal(callMediaPermission(true, 'media', entry, entry + '?foreign', true, ['audio'], ['audio']), false, 'another document');
  assert.equal(callMediaPermission(true, 'display-capture', entry, entry, true, ['audio'], ['audio']), false, 'another permission');
  assert.equal(callMediaPermission(true, 'speaker-selection', entry, entry, true, undefined, ['speaker']), true);
  assert.equal(callMediaPermission(true, 'speaker-selection', entry, entry, true, undefined, ['audio', 'video']), false);
});

test('MSGR-15.14 AC2 the camera stays refused everywhere else: the voice-record host and the main window', () => {
  const entry = entryOf('voice-record-media.html');
  assert.equal(voiceRecordPermission(true, 'media', entry, entry, true, ['video']), false);
  assert.equal(voiceRecordPermission(true, 'media', entry, entry, true, ['audio', 'video']), false);
  assert.equal(mayRecordMediaRequest(entryOf('call-devices-media.html'), entry), false, 'the recorder never loads this ticket\'s page');
  assert.equal(permissionDecision(), false, 'the main window still denies every permission request and check');
});

test('MSGR-15.14 a listing host is granted permission CHECKS for its kind only, never a request, and none after it is disposed', async () => {
  const f = fakeRuntime(), adapter = createElectronCallDevices(f.runtime);
  const seen = [], abort = new AbortController();
  adapter.list('camera', { devices: (d) => seen.push(d), failed: assert.fail }, abort.signal);
  const win = f.last(), wc = win.webContents, entry = wc.getURL();
  assert.deepEqual(f.state.partitions, [['msgr-call-devices', { cache: false }]], 'one in-memory, cache-less partition');
  assert.match(wc.getURL(), /\/dist\/renderer\/call-devices-media\.html$/);
  wc.emit('did-finish-load');
  const command = await within(f.state.ports[0].posted.promise, 'the list command reached the private host');
  assert.deepEqual(command, { protocol: callProtocol, kind: 'list', device: 'videoinput' });
  assert.equal(f.check(wc, 'media', 'video'), true);
  for (const mediaType of ['audio', 'unknown', undefined]) assert.equal(f.check(wc, 'media', mediaType), false, `check ${mediaType}`);
  assert.equal(f.ask(wc, 'media', ['video']), false, 'a listing host is never granted a request');
  assert.equal(f.check(wc, 'media', 'video', { isMainFrame: false }), false);
  assert.equal(f.check(wc, 'media', 'video', { requestingUrl: entry + '?other' }), false);
  assert.equal(f.check(null, 'media', 'video'), false);
  assert.equal(f.check({ getURL: () => entry }, 'media', 'video'), false, 'a stranger window is not a registered host');
  assert.equal(f.state.handlers.webRequest !== undefined, true);
  let cancelled; f.state.handlers.webRequest({ url: 'https://example.test/' }, (v) => { cancelled = v.cancel; }); assert.equal(cancelled, true);
  f.state.handlers.webRequest({ url: entry }, (v) => { cancelled = v.cancel; }); assert.equal(cancelled, false);
  // The watcher reports every device change, not only the first answer.
  const port = f.state.ports[0];
  port.emit('message', { data: { protocol: callProtocol, kind: 'devices', items: [{ id: 'cam-a', label: 'Webcam' }] } });
  port.emit('message', { data: { protocol: callProtocol, kind: 'devices', items: [] } });
  assert.deepEqual(seen, [[{ id: 'cam-a', label: 'Webcam' }], []]);
  assert.equal(f.check(wc, 'media', 'video'), true, 'still listening after the first answer');
  abort.abort();
  assert.equal(f.check(wc, 'media', 'video'), false); assert.equal(win.gone, true);
  assert.deepEqual(f.state.crashed, [], 'a listing host holds no capture to kill');
});

test('MSGR-15.14 an acquiring host is granted requests only after consent, for exactly its selection\'s media types, and never after disposal', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  try {
    const f = fakeRuntime(), adapter = createElectronCallDevices(f.runtime), outcomes = [];
    const host = adapter.acquire({ microphone: 'mic-b', speaker: 'spk-b', camera: null }, { ready: () => outcomes.push('ready'), failed: (s) => outcomes.push(s) });
    const wc = f.last().webContents;
    wc.emit('did-finish-load');
    assert.equal(f.ask(wc, 'media', ['audio']), false, 'nothing is granted before the OS consent');
    assert.equal(f.check(wc, 'media', 'audio'), false);
    f.state.consent.resolve(true);
    const command = await within(f.state.ports[0].posted.promise, 'the acquire command reached the private host after consent');
    assert.deepEqual(command, { protocol: callProtocol, kind: 'acquire', microphone: 'mic-b', speaker: 'spk-b', camera: null }, 'exactly the selection: no fallback field');
    assert.equal(f.state.consent.kind, 'microphone');
    assert.equal(f.ask(wc, 'media', ['audio']), true); assert.equal(f.check(wc, 'media', 'audio'), true);
    assert.equal(f.ask(wc, 'speaker-selection', undefined), true);
    for (const types of [['video'], ['audio', 'video'], [], undefined]) assert.equal(f.ask(wc, 'media', types), false, JSON.stringify(types));
    assert.equal(f.check(wc, 'media', 'video'), false, 'the camera was not selected');
    assert.equal(f.ask(wc, 'media', ['audio'], { isMainFrame: false }), false);
    const home = wc.mainFrame.url;
    wc.mainFrame.url = home + '?navigated'; assert.equal(f.ask(wc, 'media', ['audio']), false); wc.mainFrame.url = home;
    f.state.ports[0].emit('message', { data: { protocol: callProtocol, kind: 'ready' } });
    assert.deepEqual(outcomes, ['ready']);
    host.dispose();
    assert.equal(f.ask(wc, 'media', ['audio']), false); assert.equal(f.check(wc, 'media', 'audio'), false);
    assert.equal(f.state.crashed.length, 1, 'a host that may own a device has its renderer killed, not asked to stop');
  } finally { Object.defineProperty(process, 'platform', platform); }
});

test('MSGR-15.14 AC2 a refused OS consent fails the acquisition as denied before any device is requested', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  try {
    const f = fakeRuntime(), adapter = createElectronCallDevices(f.runtime), failed = deferred();
    adapter.acquire({ microphone: '', speaker: '', camera: 'cam' }, { ready: assert.fail, failed: failed.resolve });
    const wc = f.last().webContents;
    wc.emit('did-finish-load');
    f.state.consent.resolve(true);
    await within(Promise.resolve().then(() => new Promise((r) => setImmediate(r))), 'microphone consent settled');
    assert.equal(f.state.consent.kind, 'camera', 'each selected capture kind asks its own consent');
    f.state.consent.resolve(false);
    assert.equal(await within(failed.promise, 'the denial reached the service'), 'denied');
    assert.equal(f.state.ports[0].commands.length, 0, 'no command, so no getUserMedia, ever reached the host');
  } finally { Object.defineProperty(process, 'platform', platform); }
});

test('MSGR-15.14 the private channel re-derives every host message: malformed, unsolicited and late messages end the host', () => {
  const run = (request, messages, phase = 'live') => {
    const events = [], posted = [];
    const host = createCallProtocol({ post: (v) => posted.push(v), dispose: () => events.push('disposed') }, request,
      { devices: (d) => events.push(['devices', d.length]), ready: () => events.push('ready'), failed: (s) => events.push(s) });
    if (phase === 'live') { host.loaded(); }
    return new Promise((resolve) => setImmediate(() => { for (const m of messages) host.receive(m); resolve({ events, posted }); }));
  };
  const base = { protocol: callProtocol };
  const list = { kind: 'list', device: 'audioinput' }, acquire = { kind: 'acquire', selection: { microphone: 'a', speaker: '', camera: null } };
  return Promise.all([
    run(list, [{ ...base, kind: 'devices', items: [{ id: 'a', label: 'A' }] }, { ...base, kind: 'devices', items: [] }]).then((r) => assert.deepEqual(r.events, [['devices', 1], ['devices', 0]])),
    run(list, [{ ...base, kind: 'devices', items: [{ id: 'has space', label: 'A' }] }]).then((r) => assert.deepEqual(r.events, ['disposed', 'failed'])),
    run(list, [{ ...base, kind: 'devices', items: [{ id: 'a', label: 'x'.repeat(97) }] }]).then((r) => assert.deepEqual(r.events, ['disposed', 'failed'])),
    run(list, [{ ...base, kind: 'devices', items: Array.from({ length: 33 }, (_, i) => ({ id: `d${i}`, label: '' })) }]).then((r) => assert.deepEqual(r.events, ['disposed', 'failed'])),
    run(list, [{ ...base, kind: 'devices', items: [{ id: 'a', label: 'A', deviceId: 'x' }] }]).then((r) => assert.deepEqual(r.events, ['disposed', 'failed'])),
    run(list, [{ ...base, kind: 'ready' }]).then((r) => assert.deepEqual(r.events, ['disposed', 'failed'])),
    run(acquire, [{ ...base, kind: 'devices', items: [] }]).then((r) => assert.deepEqual(r.events, ['disposed', 'failed'])),
    run(acquire, [{ ...base, kind: 'ready' }, { ...base, kind: 'ready' }]).then((r) => assert.deepEqual(r.events, ['ready', 'disposed', 'failed'])),
    run(acquire, [{ ...base, kind: 'failure', state: 'device' }, { ...base, kind: 'ready' }]).then((r) => assert.deepEqual(r.events, ['disposed', 'device'], 'a late message after a failure is ignored')),
    run(acquire, [{ ...base, kind: 'failure', state: 'boom' }]).then((r) => assert.deepEqual(r.events, ['disposed', 'failed'])),
    run(acquire, [{ protocol: 'other/1', kind: 'ready' }]).then((r) => assert.deepEqual(r.events, ['disposed', 'failed'])),
    run(acquire, [null]).then((r) => assert.deepEqual(r.events, ['disposed', 'failed'])),
    run(acquire, [{ ...base, kind: 'ready' }], 'unloaded').then((r) => assert.deepEqual(r.events, ['disposed', 'failed'], 'a message before the host was loaded and authorized')),
  ]);
});

/** The host page's own script in a vm over a fake navigator: what it asks the browser for and what it posts back. */
async function page({ devices, failGetUserMedia, settingsId } = {}) {
  const source = await readFile(new URL('../src/renderer/call-devices-media.js', import.meta.url), 'utf8');
  const posted = [], requests = [], listeners = {}, pageListeners = {}, sinks = [], stopped = [];
  const state = { devices: devices ?? [] };
  const track = (id) => ({ readyState: 'live', getSettings: () => ({ deviceId: settingsId ?? id }), stop() { stopped.push(id); this.readyState = 'ended'; }, addEventListener() {} });
  const navigator = { mediaDevices: {
    enumerateDevices: async () => state.devices,
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
    getUserMedia: async (constraints) => {
      requests.push(structuredClone(constraints));
      if (failGetUserMedia) throw Object.assign(new Error('no'), { name: failGetUserMedia });
      const id = (constraints.audio || constraints.video)?.deviceId?.exact ?? 'default-device';
      const t = track(id);
      return { getTracks: () => [t], getAudioTracks: () => (constraints.audio ? [t] : []), getVideoTracks: () => (constraints.video ? [t] : []) };
    } } };
  class Audio { async setSinkId(id) { sinks.push(id); this.sinkId = id; } }
  const window = { addEventListener: (type, fn) => { (pageListeners[type] ??= []).push(fn); } };
  vm.runInNewContext(source, { window, navigator, Audio, setTimeout, queueMicrotask }, { filename: 'call-devices-media.js' });
  const port = { postMessage: (v) => posted.push(structuredClone(v)), onmessage: null };
  for (const fn of pageListeners.message) fn({ source: window, data: 'msgr-call-devices-port/1', ports: [port] });
  window.self = window;
  const send = async (data) => { await port.onmessage({ data: { protocol: callProtocol, ...data } }); };
  const until = async (name, ok) => { await within((async () => { while (!ok()) await new Promise((r) => setImmediate(r)); })(), name); };
  return { posted, requests, sinks, stopped, state, send, until, change: () => { for (const fn of listeners.devicechange ?? []) fn(); } };
}
const d = (kind, deviceId, label = deviceId) => ({ kind, deviceId, label });

test('MSGR-15.14 AC1 the host page requests EXACTLY the selected devices and binds the speaker sink, and never anything else', async () => {
  const p = await page({ devices: [d('audioinput', 'mic-b'), d('audiooutput', 'spk-b'), d('videoinput', 'cam-b')] });
  await p.send({ kind: 'acquire', microphone: 'mic-b', speaker: 'spk-b', camera: 'cam-b' });
  assert.deepEqual(p.requests, [{ audio: { deviceId: { exact: 'mic-b' } }, video: false }, { video: { deviceId: { exact: 'cam-b' } }, audio: false }]);
  assert.deepEqual(p.sinks, ['spk-b']);
  assert.deepEqual(p.posted, [{ protocol: callProtocol, kind: 'ready' }]);
  const off = await page();
  await off.send({ kind: 'acquire', microphone: null, speaker: '', camera: null });
  assert.deepEqual([off.requests, off.sinks, off.posted.map((m) => m.kind)], [[], [], ['ready']], 'an OFF kind requests nothing and System default sets no sink');
  const system = await page();
  await system.send({ kind: 'acquire', microphone: '', speaker: '', camera: null });
  assert.deepEqual(system.requests, [{ audio: true, video: false }], 'System default is resolved here, by the browser, at acquire time');
});

test('MSGR-15.14 AC2 a track whose settings name another device, a refused permission and a missing device are failures, never a fallback', async () => {
  const wrong = await page({ settingsId: 'mic-a' });
  await wrong.send({ kind: 'acquire', microphone: 'mic-b', speaker: '', camera: null });
  assert.deepEqual(wrong.posted, [{ protocol: callProtocol, kind: 'failure', state: 'device' }]);
  assert.deepEqual(wrong.requests.length, 1, 'no second request for another microphone');
  assert.deepEqual(wrong.stopped, ['mic-b'], 'the track was stopped');
  for (const [name, state] of [['NotAllowedError', 'denied'], ['SecurityError', 'denied'], ['NotFoundError', 'device'], ['OverconstrainedError', 'device']]) {
    const p = await page({ failGetUserMedia: name });
    await p.send({ kind: 'acquire', microphone: 'mic-b', speaker: '', camera: null });
    assert.deepEqual(p.posted, [{ protocol: callProtocol, kind: 'failure', state }], name);
    assert.equal(p.requests.length, 1, `${name}: exactly one request`);
  }
});

test('MSGR-15.14 AC1 AC2 an unplug during an acquired call stops the tracks and posts a device failure; it never requests a device again', async () => {
  const p = await page({ devices: [d('audioinput', 'mic-a'), d('audioinput', 'mic-b')] });
  await p.send({ kind: 'acquire', microphone: 'mic-b', speaker: '', camera: null });
  assert.equal(p.posted.at(-1).kind, 'ready');
  p.state.devices = [d('audioinput', 'mic-a')];
  p.change();
  await p.until('the unplug reached main as a device failure', () => p.posted.some((m) => m.kind === 'failure'));
  assert.deepEqual(p.posted.at(-1), { protocol: callProtocol, kind: 'failure', state: 'device' });
  assert.deepEqual(p.stopped, ['mic-b']);
  assert.equal(p.requests.length, 1, 'getUserMedia was not called again for the other microphone');
  // An unrelated device change leaves a live acquisition alone.
  const q = await page({ devices: [d('audioinput', 'mic-a'), d('audioinput', 'mic-b')] });
  await q.send({ kind: 'acquire', microphone: 'mic-b', speaker: '', camera: null });
  q.state.devices = [d('audioinput', 'mic-a'), d('audioinput', 'mic-b'), d('videoinput', 'cam-z')];
  q.change();
  for (let turn = 0; turn < 5; turn++) await new Promise((r) => setImmediate(r)); // the one re-read has run: nothing to report
  assert.deepEqual(q.posted.map((m) => m.kind), ['ready']);
});

test('MSGR-15.14 AC1 the listing page reports its kind\'s devices at once and again on every device change, with bounded ids and labels', async () => {
  const p = await page({ devices: [d('audioinput', 'default'), d('audioinput', 'mic-a', 'x'.repeat(200)), d('audiooutput', 'spk-a'), d('audioinput', 'bad id!')] });
  await p.send({ kind: 'list', device: 'audioinput' });
  await p.until('the first list', () => p.posted.length === 1);
  const first = p.posted[0];
  assert.deepEqual([first.kind, first.items.map((i) => i.id)], ['devices', ['default', 'mic-a']], 'only its kind, only ids the channel admits (main drops the alias)');
  assert.equal(first.items[1].label.length, 96);
  p.state.devices = [d('audioinput', 'mic-a', 'Desk')];
  p.change();
  await p.until('the change was reported', () => p.posted.length === 2);
  assert.deepEqual(p.posted[1].items, [{ id: 'mic-a', label: 'Desk' }]);
  assert.equal(p.requests.length, 0, 'listing never captures');
});
