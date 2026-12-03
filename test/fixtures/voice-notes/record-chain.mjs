// TEST BUILD ONLY (MSGR-14.13-DESKTOP AC1): the recording path end to end over PRODUCTION code: the shipped composer
// (voice-record.js) and preload (preload.cjs) run verbatim in node:vm over the shipped markup, the workspace IPC binding with
// its native Record prompt (voice-record-boundary.ts), the recorder (voice-record.ts), the private capture host
// (voice-record-host.ts) and its capture scripts (voice-record-media.js, voice-record-worklet.js). Controlled: Electron's
// runtime objects, the OS answers (macOS askForMediaAccess, getUserMedia), the AAC encoder, the dialog's answer, time and the
// upload port (the sealed upload is voice-record-send.test.mjs's). Waits are on named signals, bounded by within().
// This is NOT native microphone, OS permission or phone playback evidence (docs/evidence/voice-notes-msgr-14.13-desktop.md).
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createElectronRecording } from '../../../dist/main/voice-record-host.js';
import { createVoiceRecorder } from '../../../dist/main/voice-record.js';
import { bindWorkspaceCapabilities, canRecordVoice, createVoiceRecordConsent, voiceRecordBoundary } from '../../../dist/main/voice-record-boundary.js';
import { createMediaProtection } from '../../../dist/main/media-protection.js';
import { createDom } from '../settings/dom.mjs';
import { within } from '../unlink/harness.mjs';
import { chat, entrypoint, voiceClock } from './harness.mjs';

export { chat };
export const group = 'b'.repeat(32);
const read = (path) => readFile(new URL(path, new URL('../../../', import.meta.url)), 'utf8');

export async function recordChain() {
  const [mediaScript, workletScript, preload, composer, html] = await Promise.all(['src/renderer/voice-record-media.js',
    'src/renderer/voice-record-worklet.js', 'src/preload/preload.cjs', 'src/renderer/voice-record.js', 'src/renderer/index.html'].map(read));
  const bus = new EventEmitter(), log = [];
  const note = (name, detail) => { log.push({ name, detail }); bus.emit('event'); };
  /** Resolves once `name` happened `n` times (its n-th detail), or rejects named after the bound. */
  const happened = (name, n = 1) => within(new Promise((resolve) => {
    const check = () => { const seen = log.filter((e) => e.name === name); if (seen.length >= n) { bus.off('event', check); resolve(seen[n - 1].detail); } };
    bus.on('event', check); check();
  }), `${name} #${n}`);
  /** Resolves once `predicate()` holds after an effect; checked again after every recorded event. */
  const until = (predicate, name) => within(new Promise((resolve) => {
    const check = () => { if (predicate()) { bus.off('event', check); resolve(); } };
    bus.on('event', check); check();
  }), name);

  // The OS: its microphones and whether it lets this app use them.
  const os = { microphone: true, inputs: [{ kind: 'audioinput', deviceId: 'raw-device-a', label: 'Input A' },
    { kind: 'audioinput', deviceId: 'raw-device-b', label: 'Input B' }] };
  const processors = [];
  const mediaWindow = () => {
    const events = new Map(), window = { addEventListener: (type, fn) => events.set(type, fn) };
    let Worklet;
    runInNewContext(workletScript, { Float32Array, AudioWorkletProcessor: class { port = {}; }, registerProcessor: (_n, ctor) => { Worklet = ctor; } });
    const mediaDevices = { enumerateDevices: async () => os.inputs.map((d) => ({ ...d })), addEventListener() {},
      getUserMedia: async (constraints) => {
        note('getUserMedia', JSON.parse(JSON.stringify(constraints)));
        if (!os.microphone) throw Object.assign(new Error('permission denied'), { name: 'NotAllowedError' });
        const want = constraints.audio === true ? os.inputs[0]?.deviceId : constraints.audio.deviceId.exact;
        if (!os.inputs.some((d) => d.deviceId === want)) throw Object.assign(new Error('no such input'), { name: 'OverconstrainedError' });
        const track = { readyState: 'live', getSettings: () => ({ deviceId: want }), addEventListener() {},
          stop() { if (this.readyState === 'live') { this.readyState = 'ended'; note('track stopped', want); } } };
        note('track live', want);
        return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
      } };
    class AudioEncoder {
      state = 'configured';
      constructor({ output }) { this.output = output; }
      static async isConfigSupported() { return { supported: true }; }
      configure() {}
      encode() { this.output({ byteLength: 1, copyTo(bytes) { bytes[0] = 42; } }); }
      async flush() {}
      close() { this.state = 'closed'; }
    }
    class AudioContext { audioWorklet = { addModule: async () => {} }; createMediaStreamSource() { return { connect() {}, disconnect() {} }; } async resume() {} async close() {} destination = {}; }
    class AudioWorkletNode {
      constructor() {
        const processor = new Worklet(); processors.push(processor);
        this.port = { close() {}, postMessage: (data) => processor.port.onmessage({ data }) };
        processor.port.postMessage = (data) => this.port.onmessage({ data });
      }
      connect() {}
      disconnect() {}
    }
    runInNewContext(mediaScript, { window, navigator: { mediaDevices }, Float32Array, Uint8Array, AudioContext, AudioWorkletNode,
      AudioEncoder, AudioData: class { close() {} } });
    return { window, events };
  };
  // Electron's runtime objects: each hidden capture window runs the capture script; the MessageChannelMain pair is wired to it.
  const runtime = {
    systemPreferences: { askForMediaAccess: async (kind) => { note('askForMediaAccess', kind); return os.microphone; } },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} } }) },
    MessageChannelMain: class {
      constructor() {
        this.port1 = Object.assign(new EventEmitter(), { postMessage: (data) => { void Promise.resolve().then(() => this.port2.script?.onmessage({ data })); },
          start() {}, close() {} });
        this.port2 = { close() {}, peer: this.port1 };
      }
    },
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super();
        const media = mediaWindow(), gone = () => media.events.get('pagehide')?.();
        note('capture window');
        this.webContents = Object.assign(new EventEmitter(), { getURL() { return this.mainFrame.url; }, setWindowOpenHandler() {},
          isDestroyed: () => false, isCrashed: () => false, forcefullyCrashRenderer: gone,
          mainFrame: { url: '', postMessage: (_channel, _message, [port]) => {
            port.script = { postMessage: (data) => port.peer.emit('message', { data }) };
            media.events.get('message')({ source: media.window, data: 'msgr-voice-record-port/1', ports: [port.script] });
          } } });
        this.destroy = () => { gone(); note('capture window destroyed'); this.emit('closed'); };
      }
      async loadURL(url) { this.webContents.mainFrame.url = url; queueMicrotask(() => this.webContents.emit('did-finish-load')); }
      isDestroyed() { return false; }
    },
  };
  const adapter = createElectronRecording(runtime);

  // The main process: protection, the linked chat list, the recorder and the workspace IPC binding with its native prompt.
  const clock = voiceClock(), policy = createMediaProtection({ linked: () => true }, { hidden: false });
  const rowsMain = [{ ref: chat, kind: 'direct' }, { ref: group, kind: 'group' }];
  const transfers = [];
  const recorder = createVoiceRecorder({ allowed: () => policy.revealAllowed(), now: clock.now, timer: clock.timer,
    eligible: (ref) => canRecordVoice({ rows: () => rowsMain }, { status: () => ({ known: true, blocked: false }) }, ref),
    list: adapter.list, capture: (id, events) => adapter.capture(id, events),
    stage: (bytes, duration) => {
      const transfer = { body: Buffer.from(bytes), duration };
      transfers.push(transfer); note('staged', transfer);
      return { discard() {}, send: async () => 'sent' };
    } });
  const state = { answer: 'Record', focused: true };
  const senderFrame = { url: entrypoint }, sender = { mainFrame: senderFrame };
  const win = { isFocused: () => state.focused, isDestroyed: () => false, webContents: sender };
  const routes = new Map();
  bindWorkspaceCapabilities(voiceRecordBoundary(recorder), { entrypoint, window: () => win, eligible: (ref) => canRecordVoice(
    { rows: () => rowsMain }, { status: () => ({ known: true, blocked: false }) }, ref), consent: createVoiceRecordConsent(),
  ipc: { handle: (route, fn) => routes.set(route, fn), removeHandler: (route) => routes.delete(route) },
  dialog: { showMessageBox: async (parent, options) => { note('prompt', { parent, options }); return { response: options.buttons.indexOf(state.answer) }; } } });
  /** ipcRenderer.invoke: the route's handler, as Electron calls it; every settled answer is a signal after the caller's continuation. */
  const ipc = (channel, payload) => {
    const route = routes.get(channel);
    const answer = route ? route({ sender, senderFrame }, structuredClone(payload)) : Promise.reject(new Error('no handler'));
    const settled = () => new Promise(setImmediate).then(() => note(`answer ${channel}`));
    answer.then(settled, settled);
    return answer;
  };

  // The renderer: the shipped markup, the selected direct chat row, the preload and the composer script.
  const dom = createDom(), { document, body } = dom;
  body.appendChild(dom.parse(html, '<div id="voice-record"', 'div'));
  const rows = body.appendChild(dom.element('div', { id: 'chat-rows' }));
  const row = rows.appendChild(dom.element('button', { 'aria-selected': 'true', 'data-kind': 'direct', 'data-ref': chat }));
  body.dataset.view = 'workspace';
  const $ = (id) => document.getElementById(id);
  const picker = $('voice-record-device'), record = $('voice-record-start');
  picker.append = (child) => picker.appendChild(child);
  picker.replaceChildren = (...children) => { picker.textContent = ''; children.forEach(picker.append); };
  record.dispatchEvent = (event) => { dom.dispatch(record, event.type); return true; };
  const preloadListeners = {}, window = { addEventListener() {} };
  const preloadDocument = { get hidden() { return document.hidden; }, get body() { return document.body; },
    getElementById: document.getElementById, addEventListener: (type, fn) => { (preloadListeners[type] ??= []).push(fn); } };
  runInNewContext(preload, { document: preloadDocument, Event, require: () => ({
    contextBridge: { exposeInMainWorld: (key, value) => { window[key] = value; } }, ipcRenderer: { invoke: ipc } }) });
  runInNewContext(composer, { window, document, MutationObserver: dom.MutationObserver });
  for (const fn of preloadListeners.DOMContentLoaded ?? []) fn();

  /** A trusted pointer press and click on the shipped Record control (the only route to a recording start). */
  const press = () => {
    for (const type of ['pointerdown', 'pointerup']) for (const fn of preloadListeners[type] ?? []) fn({ isTrusted: true, button: 0, composedPath: () => [record] });
    dom.dispatch(record, 'click');
  };
  /** Waits until the recorder's own status reaches `want` (its long-poll moves on every state change). */
  const reach = (want) => within((async () => {
    let view = await recorder.status(-1);
    while (view.state !== want) view = await recorder.status(view.revision);
    return view;
  })(), `recorder ${want}`);
  const shown = (id) => dom.visible($(id));
  /** The newest capture worklet hears speech (one partial frame the encoder flushes at Stop). */
  const speak = () => processors.at(-1).process([[[0.5, 0.25]]]);
  return { os, state, log, happened, until, ipc, press, reach, recorder, transfers, clock, dom, $, row, picker, shown, speak,
    count: (name) => log.filter((e) => e.name === name).length, details: (name) => log.filter((e) => e.name === name).map((e) => e.detail) };
}
