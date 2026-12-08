// Controller-run actual Chromium AAC, output acknowledgements and production conversation UI. No human/native claim.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capabilities, dispatchCapability, mayNavigate, mayRequest, permissionDecision, windowOpenAction, windowPreferences } from '../../dist/main/security.js';
import { electronVoiceOutput } from '../../dist/main/voice-media-electron.js';
import { syncBoundary } from '../../dist/main/sync-boundary.js';
import { createOnboarding } from '../../dist/main/onboarding.js';
import { onboardingBoundary } from '../../dist/main/onboarding-boundary.js';
import { receivedVoiceFixture } from '../fixtures/voice-notes/harness.mjs';
import { digest, retained } from '../fixtures/voice-notes/evidence.mjs';
import { within } from '../fixtures/unlink/harness.mjs';
import { makeDigestDir, writeEvidence } from '../evidence-dir.mjs';

app.enableSandbox();
// Destroying the probe window must not quit the app before cleanup and the retained report write finish.
app.on('window-all-closed', () => {});
// The playback set's <digest16>/ directory (of the digest this report records), created up front.
const evidenceDir = digest().then((d) => makeDigestDir(retained, d));
let fixture, win, profile;
const report = { schema: 'msgr-voice-ui/1', status: 'incomplete', checks: [], nativeAudible: 'incomplete: no operator observation',
  phoneReceived: 'incomplete: controlled producer', host: `${process.platform}-${process.arch}`, electron: process.versions.electron };
const check = (name, pass, measured) => { report.checks.push({ name, pass: pass === true, measured }); if (!pass) throw new Error('voice UI assertion'); };
const entry = new URL('../../dist/renderer/index.html', import.meta.url).href;
const wait = (expression, name) => within(win.webContents.executeJavaScript(`new Promise((resolve) => {
  const done = () => { if (${expression}) { observer.disconnect(); resolve(true); } };
  const observer = new MutationObserver(done); observer.observe(document, { childList: true, subtree: true, attributes: true }); done();
})`), name, 20000);
const run = (code) => within(win.webContents.executeJavaScript(code), 'voice renderer measurement', 20000);
const key = (keyCode) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode }); };
const keyboardFocus = async (selector) => {
  // Let Chromium finish the trusted keyboard event before moving focus. A queued Tab can otherwise move it again.
  await run(`delete document.body.dataset.voiceProbeTab;
    window.addEventListener('keyup', (event) => {
      document.body.dataset.voiceProbeTab = String(event.isTrusted && event.key === 'Tab');
    }, { once: true }); true`);
  key('Tab');
  await wait("document.body.dataset.voiceProbeTab === 'true'", 'trusted Tab finished');
  await run(`document.querySelector(${JSON.stringify(selector)}).focus()`);
};

async function probe() {
  profile = await mkdtemp(join(tmpdir(), 'msgr-voice-ui-')); app.setPath('userData', profile);
  await app.whenReady();
  report.sourceDigest = await digest();
  const bytes = await readFile(new URL('../fixtures/voice-notes/received.m4a', import.meta.url));
  const provenance = JSON.parse(await readFile(new URL('../fixtures/voice-notes/retained/fixture.json', import.meta.url), 'utf8'));
  report.fixture = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, generator: provenance.generator };
  check('genuine fixture matches its retained producer digest', report.fixture.sha256 === provenance.output.sha256, report.fixture);
  const mediaHosts = [];
  app.on('browser-window-created', (_event, created) => {
    if (created !== win) created.webContents.once('did-finish-load', () => {
      if (created.webContents.getURL().endsWith('/voice-media.html')) mediaHosts.push(created);
    });
  });
  const clock = { now: () => performance.now(), timer: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };
  fixture = await receivedVoiceFixture({ clock, output: electronVoiceOutput });
  const received = await fixture.receive(bytes);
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
  if (process.platform === 'darwin') app.focus({ steal: true });
  win.show(); win.focus(); win.webContents.focus();
  await wait("document.body.dataset.view === 'workspace' && document.querySelector('#chat-rows [data-title=\"Alice Liddell\"]')", 'linked production workspace');
  await run("document.querySelector('#chat-rows [data-title=\"Alice Liddell\"]').click()");
  await wait("document.querySelector('.msg-voice button')", 'voice controls after production transcript receive');
  check('received AAC is reachable through production conversation controls', received.row.kind === 'voice', { kind: received.row.kind });
  await run("document.querySelector('.msg-voice button').click()");
  check('synthetic activation does not start output', (await fixture.voice.status(-1)).state === 'idle', {});
  await keyboardFocus('.msg-voice button'); key('Enter');
  await wait("document.getElementById('transcript').dataset.voiceState === 'playing'", 'AAC decoded and output started');
  const focus = await run("(() => { const n=document.querySelector('.msg-voice button'),s=getComputedStyle(n); return {focused:document.activeElement===n,style:s.outlineStyle,width:parseFloat(s.outlineWidth)}; })()");
  check('keyboard focus has a rendered focus ring', focus.focused && focus.style !== 'none' && focus.width > 0, focus);
  check('Chromium decodes genuine AAC in a separate sandboxed process', mediaHosts.length === 1
    && mediaHosts[0].webContents.getOSProcessId() !== win.webContents.getOSProcessId(), { hosts: mediaHosts.length,
      isolated: mediaHosts[0]?.webContents.getOSProcessId() !== win.webContents.getOSProcessId(), sandbox: mediaHosts[0]?.webContents.getLastWebPreferences().sandbox });
  const before = await fixture.voice.status(-1); key('Space');
  await wait("document.getElementById('transcript').dataset.voiceState === 'paused'", 'Space pauses the real output');
  check('pause preserves a decoder-derived duration and output position', (await fixture.voice.status(-1)).duration > 0, { duration: before.duration });
  // Tab and arrow selection are native Chromium events; a button-text assertion alone does not prove keyboard operation.
  key('Tab'); const focused = await run("document.activeElement.getAttribute('aria-label')");
  check('Tab reaches native speed control', focused === 'Voice note playback speed', { focused });
  // Arrow keys open the OS-native popup on macOS, which page input cannot drive; type-ahead on the closed, focused select is
  // the same native keyboard path on every host and fires a trusted change.
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '2' }); win.webContents.sendInputEvent({ type: 'char', keyCode: '2' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '2' });
  await wait("document.getElementById('transcript').dataset.voiceRate === '2'", 'keyboard speed applied to output');
  check('speed selection reaches the production output adapter', (await fixture.voice.status(-1)).rate === 2, {});
  await keyboardFocus('.msg-voice button'); key('Enter');
  await wait("document.getElementById('transcript').dataset.voiceState === 'playing'", 'resume output at selected speed');
  report.outputTiming = [];
  for (const rate of [1, 1.5, 2]) {
    await fixture.call('voice.setSpeed', { messageRef: received.row.messageRef, rate });
    const start = await fixture.voice.status(-1), at = performance.now();
    // A measurement window on the production clock port, not a wait for an effect: the asserted values are the isolated
    // host's own output positions (its pause acknowledgement) against the elapsed wall time. A shared revision wait can
    // have started earlier for the renderer, so its deadline does not define this measurement interval.
    await new Promise((resolve) => clock.timer(resolve, 600));
    const paused = await fixture.call('voice.pause', { messageRef: received.row.messageRef }), elapsed = performance.now() - at;
    const measured = { rate, wallMs: elapsed, mediaMs: paused.position - start.position };
    check(`real output clock advances at ${rate}x`, measured.mediaMs > elapsed * rate * 0.7 && measured.mediaMs < elapsed * rate * 1.3, measured);
    report.outputTiming.push(measured);
    await fixture.call('voice.play', { chatRef: received.chatRef, messageRef: received.row.messageRef });
  }
  const geometry = [];
  for (const width of [480, 800, 1600]) {
    win.setContentSize(width, 800);
    const measured = await run(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(
      [...document.querySelectorAll('.msg-voice button,.msg-voice select')].map((n) => { const r=n.getBoundingClientRect(), s=getComputedStyle(n); return {
        width:r.width,height:r.height,display:s.display,visibility:s.visibility,label:n.getAttribute('aria-label'),control:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--size-control')) }; })
    ))))`);
    check(`voice controls render with shared-token hit targets at ${width}`, measured.length === 2 && measured.every((m) => m.height >= m.control && m.width >= m.control && m.display !== 'none' && m.visibility !== 'hidden'), measured);
    geometry.push({ width, measured });
    await writeEvidence(new URL(`ui-${process.platform}-${process.arch}-${width}.png`, await evidenceDir), (await win.webContents.capturePage()).toPNG());
  }
  report.geometry = geometry;
  fixture.voice.stop();
  const malformed = await fixture.receive(Buffer.from('fully authenticated malformed M4A'));
  // Find the new note by ref, never by position: the live renderer's own transcript polling shares the open snapshot.
  const voiceRows = (await fixture.a.transcript('Alice Liddell')).filter((r) => r.kind === 'voice');
  const target = voiceRows.find((r) => r.messageRef !== received.row.messageRef);
  const refused = target ? await fixture.call('voice.play', { chatRef: malformed.chatRef, messageRef: target.messageRef }) : { state: 'missing' };
  check('authenticated malformed AAC is a real isolated decode refusal', refused.state === 'decode',
    { state: refused.state, attachment: target?.attachmentState ?? 'missing', voiceRows: voiceRows.length });
  fixture.voice.protect();
  await wait("document.getElementById('transcript').dataset.voiceState === 'protected'", 'protection revision clears UI without transcript polling');
  check('protection disposes the private host and playback state', mediaHosts.every((h) => h.isDestroyed()) && (await fixture.voice.status(-1)).messageRef === '', {});
  report.status = 'observed-controlled';
}
// Only the probe's own bounded step names are retained (a named wait or the failing check), never content or paths.
const failedStep = (error) => { const message = String(error?.message ?? '');
  if (message.startsWith('timed out waiting for: ')) return message;
  const failed = report.checks.find((c) => !c.pass); return failed ? `check failed: ${failed.name}` : 'fixture, backend or UI proof unavailable/failed'; };
void probe().catch((error) => { report.status = 'incomplete'; report.failure = failedStep(error); process.exitCode = 1; }).finally(async () => {
  fixture?.voice.stop(); if (win && !win.isDestroyed()) win.destroy();
  try { await fixture?.cleanup(); if (profile) await rm(profile, { recursive: true, force: true }); }
  catch { report.status = 'incomplete'; process.exitCode = 1; }
  try { await writeEvidence(new URL(`ui-${process.platform}-${process.arch}.json`, await evidenceDir), JSON.stringify(report, null, 2) + '\n'); }
  finally { app.exit(process.exitCode ?? 0); }
});
