// `npm run voice-record:ui-evidence` (MSGR-14.13-DESKTOP): controller-run REAL Electron evidence of the recording path. The
// production workspace (index.html + voice-record-ui.js) records through the production capture host (voice-record-electron.ts:
// its own partition, sandboxed hidden window, getUserMedia + WebCodecs AAC) from Chromium's FAKE audio capture device
// (--use-fake-device-for-media-stream: a generated tone, never a person's audio; no physical microphone, no OS prompt), then
// the recorder muxes, seals and sends it through the attachment path, the phone side opens it, and the production playback
// host (Chromium's AAC decoder) decodes the sent note. Layout is MEASURED (getBoundingClientRect), not merely present.
// The OS permission port is the controlled edge here: the native macOS / Windows prompt stays an attended observation.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { performance } from 'node:perf_hooks';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capabilities, dispatchCapability, mayNavigate, mayRequest, permissionDecision, windowOpenAction, windowPreferences } from '../../dist/main/security.js';
import { bindRecordPermission, electronRecordHost, recordPartition } from '../../dist/main/voice-record-electron.js';
import { electronVoiceOutput } from '../../dist/main/voice-media-electron.js';
import { syncBoundary } from '../../dist/main/sync-boundary.js';
import { createOnboarding } from '../../dist/main/onboarding.js';
import { onboardingBoundary } from '../../dist/main/onboarding-boundary.js';
import { readM4a, recordFixture } from '../fixtures/voice-record/harness.mjs';
import { digest, retained } from '../fixtures/voice-record/evidence.mjs';
import { alice } from '../fixtures/messages/harness.mjs';
import { within } from '../fixtures/unlink/harness.mjs';

app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.enableSandbox();
app.on('window-all-closed', () => {});
let fixture, win, profile;
const report = { schema: 'msgr-voice-record-ui/1', status: 'incomplete', checks: [], microphone: 'Chromium fake capture device (generated tone); no physical microphone',
  osPermission: 'incomplete: controlled port, no native prompt observed', host: `${process.platform}-${process.arch}`, electron: process.versions.electron };
const check = (name, pass, measured) => { report.checks.push({ name, pass: pass === true, measured }); if (!pass) throw new Error('voice record UI assertion'); };
const entry = new URL('../../dist/renderer/index.html', import.meta.url).href;
const wait = (expression, name, ms = 20000) => within(win.webContents.executeJavaScript(`new Promise((resolve) => {
  const done = () => { if (${expression}) { observer.disconnect(); resolve(true); } };
  const observer = new MutationObserver(done); observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true }); done();
})`), name, ms);
const run = (code) => within(win.webContents.executeJavaScript(code), 'voice record renderer measurement', 20000);
const rect = (id) => run(`(() => { const n = document.getElementById('${id}'), r = n.getBoundingClientRect(), s = getComputedStyle(n);
  return { x: r.x, y: r.y, width: r.width, height: r.height, display: s.display, visibility: s.visibility,
    control: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--size-control')) }; })()`);
/** A real (trusted) mouse click at the centre of the element. */
const click = async (id) => {
  const r = await rect(id), x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
  win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
};
const key = (keyCode) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode }); };

async function probe() {
  profile = await mkdtemp(join(tmpdir(), 'msgr-voice-record-ui-')); app.setPath('userData', profile);
  await app.whenReady();
  await mkdir(retained, { recursive: true }); report.sourceDigest = await digest();
  const captureHosts = [];
  app.on('browser-window-created', (_event, created) => {
    if (created !== win) created.webContents.once('did-finish-load', () => { if (created.webContents.getURL().endsWith('/voice-record.html')) captureHosts.push(created); });
  });
  const clock = { now: () => performance.now(), timer: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };
  fixture = await recordFixture({ clock, host: electronRecordHost, output: electronVoiceOutput });
  bindRecordPermission((kind) => fixture.recorder.permits(kind));
  await fixture.a.h.store().put('inbox', 'onboarding', { format: 'msgr-onboarding/1', username: 'fixture.42', claimedAt: 1, completedAt: 2 });
  const onboarding = createOnboarding({ store: () => fixture.a.h.store(), linked: () => true, usernames: () => null, now: Date.now });
  const handlers = { ...fixture.handlers, ...syncBoundary(() => fixture.a.h.sync), ...onboardingBoundary(() => onboarding) };
  for (const channel of Object.keys(capabilities)) ipcMain.handle(channel, (event, payload) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('capability refused');
    return dispatchCapability(handlers, { senderUrl: event.senderFrame?.url ?? '', entrypoint: entry, channel, payload });
  });
  session.defaultSession.setPermissionRequestHandler((_c, _p, callback) => callback(permissionDecision()));
  session.defaultSession.setPermissionCheckHandler(() => permissionDecision());
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayRequest(details.url, new URL('./', entry).href) }));
  win = new BrowserWindow({ width: 1280, height: 800, webPreferences: { ...windowPreferences(), preload: fileURLToPath(new URL('../../dist/preload/preload.cjs', import.meta.url)) } });
  win.webContents.setWindowOpenHandler(() => windowOpenAction());
  win.webContents.on('will-navigate', (event, url) => { if (!mayNavigate(url, entry)) event.preventDefault(); });
  await win.loadURL(entry);
  await wait("document.body.dataset.view === 'workspace' && document.querySelector('#chat-rows [data-title=\"Alice Liddell\"]')", 'linked production workspace');
  await run("document.querySelector('#chat-rows [data-title=\"Alice Liddell\"]').click()");
  await wait("!document.getElementById('composer-record').disabled", 'recording offered in a direct chat');

  // Measured: both controls render at the shared hit-target size in the composer row.
  const before = { record: await rect('composer-record'), mic: await rect('composer-mic'), transcript: await rect('transcript'), composer: await rect('composer') };
  check('record and microphone buttons are 44 px+ targets in the composer row', [before.record, before.mic].every((m) => m.width >= m.control && m.height >= m.control
    && m.display !== 'none' && m.visibility !== 'hidden' && Math.abs(m.y - before.composer.y) < before.composer.height), before);

  // The microphone menu, listed in context from Chromium's fake devices.
  await click('composer-mic');
  await wait("!document.getElementById('record-menu').hidden", 'microphone menu open');
  const menu = await run("[...document.getElementById('record-menu').children].map((b) => ({ text: b.textContent, role: b.getAttribute('role'), checked: b.getAttribute('aria-checked') }))");
  check('the microphone menu lists System default and the capture devices (labels via the capture session only)', menu.length >= 2 && menu[0].text === 'System default'
    && menu.every((m) => m.role === 'menuitemradio'), { items: menu.length, roles: [...new Set(menu.map((m) => m.role))] });
  key('Escape');
  await wait("document.getElementById('record-menu').hidden && document.activeElement === document.getElementById('composer-mic')", 'menu closed, focus returned');

  // A synthetic click has no authority; a trusted one records.
  await run("document.getElementById('composer-record').click()");
  check('a script-made click does not start recording', (await fixture.recorder.status(-1)).state === 'idle' && fixture.access.asked === 0, {});
  await click('composer-record');
  await wait("document.getElementById('composer-recording').dataset.state === 'recording'", 'recording from the fake capture device');
  const during = { chip: await rect('composer-recording'), stop: await rect('composer-recording-stop'), transcript: await rect('transcript') };
  check('the recording state is a measured layout change: a 44 px+ chip above the composer, the transcript shorter by it', during.chip.height >= during.chip.control
    && during.stop.height >= during.stop.control && during.transcript.height < before.transcript.height && during.chip.y + during.chip.height <= before.composer.y + 1, { before: before.transcript, during });
  check('the capture host is a separate sandboxed process in its own partition', captureHosts.length >= 1
    && captureHosts.at(-1).webContents.getOSProcessId() !== win.webContents.getOSProcessId() && captureHosts.at(-1).webContents.getLastWebPreferences().sandbox === true
    && captureHosts.at(-1).webContents.session === session.fromPartition(recordPartition, { cache: false }), { hosts: captureHosts.length });
  await wait("document.getElementById('composer-recording-time').textContent === '0:01'", 'one real second recorded', 30000);
  check('AAC frames reached the main process from the capture host', fixture.copies.length > 0, { frames: fixture.copies.length });
  await writeFile(new URL(`ui-${process.platform}-${process.arch}-recording.png`, retained), (await win.webContents.capturePage()).toPNG());
  await click('composer-recording-stop');
  await wait("document.getElementById('composer').dataset.recording === 'sent'", 'stopped, sealed and sent', 30000);
  await fixture.a.settled('recorded note sent');
  check('the capture host and its microphone are gone once stopped', captureHosts.every((h) => h.isDestroyed()) && fixture.recorder.permits('check') === false, {});
  check('every capture buffer was zeroed', fixture.copies.every((b) => b.every((x) => x === 0)), { frames: fixture.copies.length });

  // The phone side opens it (independent producer-side AEAD) and it is the shared unfragmented AAC-LC M4A.
  const [got] = await fixture.a.peerReceives(fixture.a.f.device(alice, 1));
  const file = got.doc.attachments[0], m4a = readM4a(got.plaintext);
  check('the sent note is the shared voice-note wire: audio/mp4, integer ms duration, not view-once, unfragmented AAC-LC M4A', file.contentType === 'audio/mp4' && file.viewOnce === false
    && Number.isSafeInteger(file.duration) && file.duration >= 1000 && !m4a.fragmented && m4a.frames.length > 0 && m4a.sttsDelta === 1024 && (m4a.config[0] >> 3) === 2,
  { duration: file.duration, frames: m4a.frames.length, sampleRate: m4a.sampleRate, channels: m4a.channels, bytes: got.plaintext.length });
  // Chromium's own AAC decoder (the production playback host) decodes this computer's own sent note.
  const [row] = (await fixture.a.transcript('Alice Liddell')).filter((m) => m.kind === 'voice' && m.outgoing);
  const played = await fixture.call('voice.play', { chatRef: fixture.chatRef, messageRef: row.messageRef });
  check('the recorded note decodes and plays in the real isolated playback host', played.state === 'playing' && played.duration > 0
    && Math.abs(played.duration - file.duration) < 250, { state: played.state, decoded: played.duration, declared: file.duration });
  await fixture.call('voice.stop');

  // An OS denial (the controlled port) leaves recording off: no capture host is opened.
  fixture.access.answer = false; const hostsBefore = captureHosts.length;
  await click('composer-record');
  await wait("document.getElementById('composer-recording').dataset.state === 'denied'", 'denial shown');
  check('a denied microphone leaves recording off: no capture host', captureHosts.length === hostsBefore, {});
  await click('composer-recording-cancel');
  await wait("document.getElementById('composer-recording').hidden", 'denial dismissed');

  const geometry = [];
  for (const width of [480, 800, 1600]) {
    win.setContentSize(width, 800);
    const measured = await run(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(
      ['composer-mic', 'composer-record', 'composer-field'].map((id) => { const n = document.getElementById(id), r = n.getBoundingClientRect(), s = getComputedStyle(n);
        return { id, width: r.width, height: r.height, display: s.display, control: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--size-control')) }; })))))`);
    const [mic, record, field] = measured;
    // Below 900 px (the slide-over and stacked layouts) the chooser is not shown, so the field keeps its width; at and above it both show.
    const narrow = width < 900;
    check(`recording controls keep 44 px+ targets at ${width}${narrow ? ' (the chooser not shown, the field kept wide)' : ''}`,
      record.width >= record.control && record.height >= record.control && record.display !== 'none'
      && (narrow ? mic.display === 'none' && field.width >= 3 * field.control
        : mic.width >= mic.control && mic.height >= mic.control && mic.display !== 'none'), measured);
    geometry.push({ width, measured });
    await writeFile(new URL(`ui-${process.platform}-${process.arch}-${width}.png`, retained), (await win.webContents.capturePage()).toPNG());
  }
  report.geometry = geometry;
  report.status = 'observed-controlled';
}
const failedStep = (error) => { const message = String(error?.message ?? '');
  if (message.startsWith('timed out waiting for: ')) return message;
  const failed = report.checks.find((c) => !c.pass); return failed ? `check failed: ${failed.name}` : 'fixture, backend or UI proof unavailable/failed'; };
void probe().catch(async (error) => {
  report.status = 'incomplete'; report.failure = failedStep(error); process.exitCode = 1;
  // State words only: where the recorder stood when the step failed.
  report.recorderState = await fixture?.recorder.status(-1).then((v) => v.state, () => 'unreadable');
}).finally(async () => {
  if (win && !win.isDestroyed()) win.destroy();
  try { await fixture?.cleanup(); if (profile) await rm(profile, { recursive: true, force: true }); }
  catch (error) { report.status = 'incomplete'; report.cleanup = String(error?.code ?? error?.name ?? 'error'); process.exitCode = 1; }
  try { await mkdir(retained, { recursive: true }); await writeFile(new URL(`ui-${process.platform}-${process.arch}.json`, retained), JSON.stringify(report, null, 2) + '\n'); }
  finally { app.exit(process.exitCode ?? 0); }
});
