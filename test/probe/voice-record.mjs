// Graphical proof with synthetic input and the production capture, picker, send and player.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { mayRequest, permissionDecision, windowPreferences } from '../../dist/main/security.js';
import { createVoiceRecorder } from '../../dist/main/voice-record.js';
import { bindWorkspaceCapabilities, canRecordVoice, createVoiceRecordConsent, voiceRecordBoundary } from '../../dist/main/voice-record-boundary.js';
import { electronCapture, electronMicrophones } from '../../dist/main/voice-record-electron.js';
import { voiceProtection } from '../../dist/main/voice-lifecycle.js';
import { electronVoiceOutput } from '../../dist/main/voice-media-electron.js';
import { createChatBlock } from '../../dist/main/chat-block.js';
import { syncBoundary } from '../../dist/main/sync-boundary.js';
import { createOnboarding } from '../../dist/main/onboarding.js';
import { onboardingBoundary } from '../../dist/main/onboarding-boundary.js';
import { receivedVoiceFixture } from '../fixtures/voice-notes/harness.mjs';
import { digest, recordingSources, retained } from '../fixtures/voice-notes/evidence.mjs';
import { within } from '../fixtures/unlink/harness.mjs';
import { makeDigestDir, writeEvidence } from '../evidence-dir.mjs';

app.enableSandbox();
app.on('window-all-closed', () => {});
const host = `${process.platform}-${process.arch}`;
const report = { schema: 'msgr-recording-ui/1', host, electron: process.versions.electron, status: 'incomplete',
  inputSource: 'synthetic Web Audio at the microphone API', checks: [] };
let fixture, recorder, win, profile;
let captureWindow;
const entry = new URL('../../dist/renderer/index.html', import.meta.url).href;
const run = (code) => within(win.webContents.executeJavaScript(code), 'recording renderer measurement', 20000);
const wait = (condition, name) => within(win.webContents.executeJavaScript(`new Promise((resolve) => {
  const done = () => { if (${condition}) { observer.disconnect(); resolve(true); } };
  const observer = new MutationObserver(done); observer.observe(document, { childList: true, subtree: true, attributes: true }); done();
})`), name, 20000);
const check = (name, pass, values) => {
  report.checks.push({ name, pass, values });
  if (!pass) throw new Error(name);
};
const pointer = async (selector) => {
  win.focus(); win.webContents.focus();
  const point = await run(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
  win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
};
const enter = async (selector) => {
  win.focus(); win.webContents.focus();
  const focused = await run(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    if (!button || button.hidden || button.disabled) return false;
    delete document.body.dataset.trustedVoiceKey;
    button.addEventListener('keydown', (event) => {
      document.body.dataset.trustedVoiceKey = String(event.isTrusted && event.key === 'Enter');
    }, { once: true });
    button.focus();
    return document.activeElement === button;
  })()`);
  check(`${selector} can receive keyboard focus`, focused);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  win.webContents.sendInputEvent({ type: 'char', keyCode: 'Enter' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  await wait("'trustedVoiceKey' in document.body.dataset", `${selector} received keydown`);
  check(`${selector} received trusted Enter`, await run("document.body.dataset.trustedVoiceKey === 'true'"));
};
const visible = (id) => `!document.getElementById('${id}').hidden`;

async function probe() {
  profile = await mkdtemp(join(tmpdir(), 'msgr-recording-ui-')); app.setPath('userData', profile);
  await app.whenReady();
  report.sourceDigest = await digest(recordingSources);
  app.on('browser-window-created', (_event, hostWindow) => {
    hostWindow.webContents.once('dom-ready', () => {
      if (!hostWindow.webContents.getURL().endsWith('/voice-record-media.html')) return;
      captureWindow = hostWindow;
      // Supply only the device seam. The bundled worklet, AAC encoder, port and main-process send are the shipped code.
      void hostWindow.webContents.executeJavaScript(`(() => {
        const inputs = [
          { kind: 'audioinput', deviceId: 'synthetic-a', label: 'Alpha Input', tone: 400 },
          { kind: 'audioinput', deviceId: 'synthetic-b', label: 'Beta Input', tone: 750 }
        ];
        navigator.mediaDevices.enumerateDevices = async () => inputs;
        navigator.mediaDevices.getUserMedia = async ({ audio, video }) => {
          const id = audio === true ? 'synthetic-a' : audio.deviceId?.exact;
          const input = inputs.find((entry) => entry.deviceId === id);
          if (video !== false || !input) throw new DOMException('device', 'NotFoundError');
          const ctx = new AudioContext({ sampleRate: 48000, sinkId: { type: 'none' } });
          const destination = ctx.createMediaStreamDestination();
          const source = ctx.createOscillator(); source.frequency.value = input.tone;
          source.connect(destination); source.start();
          const track = destination.stream.getAudioTracks()[0], stop = track.stop.bind(track);
          track.getSettings = () => ({ deviceId: id });
          track.stop = () => { stop(); void ctx.close().catch(() => undefined); };
          return destination.stream;
        };
      })()`).catch(() => undefined);
    });
    hostWindow.webContents.once('did-finish-load', () => {
      if (!hostWindow.webContents.getURL().endsWith('/voice-record-media.html')) return;
      void hostWindow.webContents.executeJavaScript(`Promise.all([24000, 44100, 48000].map(async (sampleRate) => ({
        sampleRate, supported: typeof AudioEncoder === 'function' && (await AudioEncoder.isConfigSupported({
          codec: 'mp4a.40.2', sampleRate, numberOfChannels: 1, bitrate: 96000, aac: { format: 'aac' }
        })).supported
      })))`).then((supported) => { report.encoderSupport = supported; }).catch(() => undefined);
    });
  });
  const clock = { now: () => performance.now(), timer(fn, ms) { const id = setTimeout(fn, ms); return () => clearTimeout(id); } };
  fixture = await receivedVoiceFixture({ clock, output: electronVoiceOutput });
  const { a } = fixture;
  await a.h.store().put('inbox', 'onboarding', { format: 'msgr-onboarding/1', username: 'fixture.42', claimedAt: 1, completedAt: 2 });
  const onboarding = createOnboarding({ store: () => a.h.store(), linked: () => true, usernames: () => null, now: Date.now });
  const blocks = createChatBlock({ store: () => a.h.store(), linked: () => a.h.chats.linked(), members: () => a.h.chats.members(),
    pending: () => a.h.chats.pending(), client: () => null, emit: (event) => a.h.account.emit(event), now: Date.now });
  const acquired = [];
  recorder = createVoiceRecorder({ ...clock, allowed: () => a.protection.revealAllowed(),
    eligible: (ref) => canRecordVoice(a.h.chats, blocks, ref), list: electronMicrophones,
    capture: (id, events) => { acquired.push(id); return electronCapture(id, events, async () => true); }, stage: a.attachments.stageVoice });
  const protection = voiceProtection(fixture.protection, recorder);
  const handlers = { ...fixture.handlers, ...voiceRecordBoundary(recorder), ...syncBoundary(() => a.h.sync), ...onboardingBoundary(() => onboarding) };
  let confirmations = 0;
  bindWorkspaceCapabilities(handlers, { ipc: ipcMain, entrypoint: entry, window: () => win, consent: createVoiceRecordConsent(),
    eligible: (chat) => protection.revealAllowed() && canRecordVoice(a.h.chats, blocks, chat),
    dialog: { async showMessageBox(parent, options) {
      check('native confirmation belongs to the workspace with Cancel as default', parent === win && options.buttons[options.defaultId] === 'Cancel');
      return { response: options.buttons.indexOf(++confirmations === 1 ? 'Cancel' : 'Record') };
    } } });
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(permissionDecision()));
  session.defaultSession.setPermissionCheckHandler(() => permissionDecision());
  session.defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: !mayRequest(details.url, new URL('./', entry).href) }));
  win = new BrowserWindow({ width: 800, height: 800, minWidth: 480, webPreferences: { ...windowPreferences(),
    preload: fileURLToPath(new URL('../../dist/preload/preload.cjs', import.meta.url)) } });
  await win.loadURL(entry);
  win.show(); win.focus(); win.webContents.focus();
  await wait("document.body.dataset.view === 'workspace' && document.querySelector('#chat-rows [data-title=\"Alice Liddell\"]')", 'linked workspace for recording');
  await run("document.querySelector('#chat-rows [data-title=\"Alice Liddell\"]').click()");
  await wait(visible('voice-record'), 'recorder is visible for a direct chat');
  await run("document.getElementById('voice-record-start').click()");
  await run(`document.getElementById('voice-record-mics').addEventListener('click', async (event) => {
    const chatRef = document.querySelector('#chat-rows [aria-selected="true"]').dataset.ref;
    const refused = (channel) => window.msgr.invoke(channel, { chatRef }).then(() => false, () => true);
    const checks = await Promise.all(['voice.recordStart', 'voice-record:trusted-start'].map(refused));
    document.body.dataset.recordBridgeRefused = String(event.isTrusted && checks.every(Boolean));
  }, { once: true }); true`);
  await pointer('#voice-record-mics');
  await wait(visible('voice-record-device'), 'picker opens without acquiring microphone');
  await wait("'recordBridgeRefused' in document.body.dataset", 'trusted picker activation checks the start bridge');
  check('a trusted click outside Record cannot invoke microphone start', await run("document.body.dataset.recordBridgeRefused === 'true'"));
  check('launch, synthetic Record and picker open do not prompt or acquire', confirmations === 0 && acquired.length === 0);
  const before = await recorder.status(-1);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'B' });
  win.webContents.sendInputEvent({ type: 'char', keyCode: 'B' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'B' });
  const picked = await recorder.status(before.revision);
  check('trusted picker selection addresses the second synthetic input', picked.device === 1);

  const geometry = async (width, state) => {
    win.setContentSize(width, 800);
    const sizes = await run(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(
      [...document.querySelectorAll('#voice-record button:not([hidden]), #voice-record select:not([hidden]), .msg-own .msg-voice button, .msg-own .msg-voice-speed')].map((n) => {
        const r = n.getBoundingClientRect(), token = n.closest('#voice-record') ? '--size-control-lg' : '--size-control';
        let visible = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        for (let parent = n.parentElement; visible && parent; parent = parent.parentElement) {
          const style = getComputedStyle(parent), bounds = parent.getBoundingClientRect();
          const left = bounds.left + parent.clientLeft, top = bounds.top + parent.clientTop;
          const right = left + parent.clientWidth, bottom = top + parent.clientHeight;
          if (style.overflowX !== 'visible' && (r.left < left || r.right > right)) visible = false;
          if (style.overflowY !== 'visible' && (r.top < top || r.bottom > bottom)) visible = false;
        }
        return { id: n.id || (n.tagName === 'SELECT' ? 'sent-speed' : 'sent-play'), width: r.width, height: r.height,
          minimum: parseFloat(getComputedStyle(document.documentElement).getPropertyValue(token)), visible };
      })
    ))))`);
    const hasSentControls = state !== 'sent' || ['sent-play', 'sent-speed'].every((id) => sizes.some((size) => size.id === id));
    check(`${state} controls at ${width} px meet shared hit targets`, sizes.length > 0 && hasSentControls &&
      sizes.every((s) => s.visible && s.width >= s.minimum && s.height >= s.minimum), sizes);
    await writeEvidence(new URL(`record-${host}-${width}-${state}.png`, await evidenceDir), (await win.webContents.capturePage()).toPNG());
  };
  for (const width of [480, 800, 1600]) await geometry(width, 'picker');
  win.setContentSize(800, 800);
  await run(`document.getElementById('voice-record-start').addEventListener('voice-record-status', () => {
    document.body.dataset.recordConfirmationSettled = 'true';
  }, { once: true }); true`);
  await pointer('#voice-record-start');
  await wait("document.body.dataset.recordConfirmationSettled === 'true'", 'native dismissal returns to the composer');
  check('native Cancel prevents a trusted Record click from acquiring', confirmations === 1 && acquired.length === 0);
  await enter('#voice-record-start');
  await wait(visible('voice-record-stop'), 'real audio host acquires the synthetic microphone');
  check('capture uses the selected device id', confirmations === 2 && acquired.length === 1 && acquired[0] === 'synthetic-b');
  check('focus stays in the active recorder controls', await run("document.getElementById('voice-record').contains(document.activeElement)"));
  for (const width of [480, 800, 1600]) await geometry(width, 'recording');
  check('capture stays active while the window resizes', (await recorder.status(-1)).state === 'recording');
  const stalled = captureWindow, contents = stalled.webContents, debuggerPort = contents.debugger;
  check('the capture process is separate from the workspace', contents.getOSProcessId() !== win.webContents.getOSProcessId());
  let terminated = false;
  const terminate = contents.forcefullyCrashRenderer.bind(contents);
  contents.forcefullyCrashRenderer = () => { terminate(); terminated = true; };
  debuggerPort.attach();
  await debuggerPort.sendCommand('Debugger.enable');
  const paused = new Promise((resolve) => debuggerPort.on('message', (_event, method) => {
    if (method === 'Debugger.paused') resolve();
  }));
  void debuggerPort.sendCommand('Runtime.evaluate', { expression: 'debugger;' }).catch(() => undefined);
  await within(paused, 'active capture renderer paused at the debugger');
  protection.screenLocked(true);
  check('lock terminates the stalled capture renderer in the same call', terminated && stalled.isDestroyed() && !win.isDestroyed());
  check('lock leaves no recording or PUT', (await recorder.status(-1)).state === 'protected' && a.store.calls.length === 0);
  protection.screenLocked(false);
  await wait(visible('voice-record-start'), 'unlock restores the Record control');
  await enter('#voice-record-start');
  await wait(visible('voice-record-stop'), 'capture restarts after the protected note was discarded');
  await enter('#voice-record-cancel');
  await wait(visible('voice-record-start'), 'trusted Cancel discards the recording');
  check('cancellation makes no object PUT', (await recorder.status(-1)).state === 'idle' && a.store.calls.length === 0);
  await enter('#voice-record-start');
  const recordedSecond = "!document.getElementById('voice-record-time').hidden && document.getElementById('voice-record-time').textContent !== '0:00'";
  await wait(`(${recordedSecond}) || document.getElementById('voice-record-note').textContent === 'Could not record voice note.'`, 'real AAC capture reaches one second');
  check('real AAC capture reaches one second', await run(recordedSecond));
  a.store.faults.put.push('drop');
  await enter('#voice-record-stop');
  await wait(visible('voice-record-send'), 'stopped AAC upload exposes sealed retry');
  for (const width of [480, 800, 1600]) await geometry(width, 'retry');
  await enter('#voice-record-send');
  await wait("document.querySelector('.msg-own .msg-voice button')", 'outgoing voice renders its Play button');
  check('retry uses no new microphone', acquired.length === 3);
  await enter('.msg-own .msg-voice button');
  await wait("document.getElementById('transcript').dataset.voiceState === 'playing'", 'sent M4A decodes in the production player');
  check('sent M4A decodes locally and plays without a GET', !a.store.calls.some((c) => c.method === 'GET'));
  // Measure the persistent controls after the sent row's entrance has finished.
  await wait("document.querySelector('.msg-own:has(.msg-voice):not([data-arrived])')",
    'sent voice row finished its entrance');
  for (const width of [480, 800, 1600]) await geometry(width, 'sent');
  report.status = 'observed-controlled';
}

// The recording set's <digest16>/ directory (of the digest this report records), created before the probe runs.
const evidenceDir = digest(recordingSources).then((d) => makeDigestDir(retained, d));
void evidenceDir.then(probe).catch((error) => {
  const reason = String(error?.message);
  report.failure = report.checks.find((c) => !c.pass)?.name ??
    (reason.startsWith('timed out waiting for: ') ? reason : 'recording probe failed before a named check completed');
  process.exitCode = 1;
}).finally(async () => {
  if (report.status === 'incomplete' && recorder && win && !win.isDestroyed()) {
    report.recordingState = (await recorder.status(-1)).state;
    report.input = await run(`(() => {
      const n = document.getElementById('voice-record-mics'), r = n.getBoundingClientRect();
      return { focused: document.hasFocus(), microphoneControlVisible: r.width > 0 && r.height > 0,
        focusedControl: document.activeElement === n, pickerExpanded: n.getAttribute('aria-expanded') === 'true' };
    })()`).catch(() => null);
  }
  recorder?.protect();
  if (win && !win.isDestroyed()) win.destroy();
  try { await fixture?.cleanup(); if (profile) await rm(profile, { recursive: true, force: true }); }
  catch { process.exitCode = 1; report.status = 'incomplete'; }
  try { await writeEvidence(new URL(`record-ui-${host}.json`, await evidenceDir), JSON.stringify(report, null, 2) + '\n'); }
  finally { app.exit(process.exitCode ?? 0); }
});
