// TEST BUILD ONLY (MSGR-15.9-DESKTOP): the attended media-leg launcher, run as `npm run call:media` (build, then electron on this
// file, cwd the repo root) from an interactive desktop session whose audio capture works. It writes the retained report
// test/call-media/reports/<os>-<arch>.json (rules: ./evidence.mjs).
// The parent (this file under Electron, no window) writes the file-backed test tone (./tone.mjs, a 440 Hz WAV), runs ITSELF as a
// child Electron process with Chromium's fake capture reading that file (--use-fake-device-for-media-stream,
// --use-file-for-fake-audio-capture) and its stderr captured, so a "Failed to read ... as input to the fake device" line from
// the sandboxed audio service is SEEN, then judges and writes the report. The child composes two PRODUCTION call machines
// (dist/main/call.js) whose call steps cross an in-memory relay (the sealed path is test/calls-signaling.test.mjs's), each over
// the PRODUCTION media host (dist/main/call-media-electron.js: two real, hidden, sandboxed Chromium renderers, RTCPeerConnection
// relay-only, DTLS-SRTP, Opus) and the host-local TURN fixture (./turn-fixture.mjs) on this host's own IPv4 address; received audio is
// measured ONLY at the receiving host's synthetic analyser sink (output 'analyser': no hardware output). It also loads the shipped
// workspace page in a window of the launcher's size (the workspace's default 1120 x 760) and MEASURES #call-place (box, computed
// style, hit test). A headless host, or one whose audio capture is unavailable (the host's getUserMedia refused), is recorded as
// INCOMPLETE evidence, never a failed criterion. Every wait is on the measured signal itself, bounded and named. Logs no SDP.
import { app, BrowserWindow, MessageChannelMain, session } from 'electron';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callPlaceVisible, checksFrom, command, energyFloor, fakeDeviceFailure, outputName, reportName, reportsDir, requiredChecks, ticket, toneReadable, verdict, windowSize } from './evidence.mjs';
import { startTurn } from './turn-fixture.mjs';
import { writeTone } from './tone.mjs';

const resultTag = 'CALL_MEDIA_RESULT ';
const headless = () => process.env.MSGR_CALL_MEDIA_HEADLESS === '1' || (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);
app.on('window-all-closed', () => {});

/** Polls `read` until `ok(value)`, at most `ms`; resolves the value or rejects naming the wait. */
async function until(read, ok, ms, name) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw Object.assign(new Error(`timed out waiting for: ${name}`), { last: value });
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
// MSGR-11.272-DESKTOP nit 4, DECLINED here: binding the TURN fixture to loopback instead of this address. The attended run that produced
// reports/darwin-arm64.json was proven on this LAN address, and Chromium's WebRTC network manager gathers on non-loopback interfaces,
// so a loopback-only server is unverified on this host and cannot be re-proven without an attended audio-capture session. The
// exposure is closed in turn-fixture.mjs instead: it answers only this host's own addresses and relays only to and from permitted peers.
const lanAddress = () => Object.values(networkInterfaces()).flat().find((n) => n && n.family === 'IPv4' && !n.internal)?.address ?? null;

/** In the shipped page at the launcher's size: a selected direct chat, then #call-place measured. Runs in the page. */
const measureCallPlace = () => new Promise((resolve) => {
  document.body.dataset.view = 'workspace';
  const rows = document.getElementById('chat-rows'), row = document.createElement('div');
  row.setAttribute('role', 'option'); row.dataset.ref = 'a'.repeat(32); row.dataset.kind = 'direct'; row.dataset.title = 'Launcher Peer'; row.dataset.initials = 'LP';
  rows.appendChild(row);
  row.click();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = document.getElementById('call-place');
    if (!el) { resolve({ present: false }); return; }
    const r = el.getBoundingClientRect(), s = getComputedStyle(el), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    resolve({ present: true, hidden: el.hidden, display: s.display, visibility: s.visibility, opacity: s.opacity, text: el.textContent,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height }, viewport: { width: innerWidth, height: innerHeight }, hit: hit === el || el.contains(hit) });
  }));
});

async function childMain() {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.MSGR_CALL_MEDIA_TONE);
  app.commandLine.appendSwitch('enable-logging');
  app.enableSandbox();
  const profile = await mkdtemp(join(tmpdir(), 'msgr-call-media-profile-'));
  app.setPath('userData', profile);
  await app.whenReady();
  const { createCall } = await import('../../dist/main/call.js');
  const { createElectronCallMedia } = await import('../../dist/main/call-media-electron.js');
  const { windowPreferences } = await import('../../dist/main/security.js');
  const result = { capture: { available: true, missing: '' }, caller: null, callee: null, ended: null, callPlace: null, turn: null, failure: '' };
  let turn = null;
  try {
    const address = lanAddress();
    if (!address) throw Object.assign(new Error('no IPv4 network interface for the TURN fixture'), { incomplete: true });
    const password = randomBytes(16).toString('base64');
    turn = await startTurn({ address, password });
    const credential = { username: `${Math.floor(Date.now() / 1000) + 3600}:launcher`, password, uris: [turn.url], ttl: 3600 };
    const host = createElectronCallMedia({ BrowserWindow, MessageChannelMain, session }, { output: 'analyser', microphone: async () => true });
    const acis = { a: '11111111-1111-4111-8111-111111111111', b: '22222222-2222-4222-8222-222222222222' }, refs = { a: 'a'.repeat(32), b: 'b'.repeat(32) };
    const machines = {}, legs = { a: [], b: [] };
    const make = (self, other) => createCall({ now: Date.now, uuid: randomUUID, linked: () => true,
      timer: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
      peer: (ref) => (ref === refs[other] ? acis[other] : null), refOf: (aci) => (aci === acis[other] ? refs[other] : null),
      send: async (_aci, doc) => { const copy = structuredClone(doc); setImmediate(() => machines[other].received(acis[self], copy, Date.now())); return true; },
      turn: async () => credential, media: (events) => { const leg = host(events); legs[self].push(leg); return leg; } });
    machines.a = make('a', 'b'); machines.b = make('b', 'a');
    const placed = await machines.a.place(refs.b);
    if (!placed && machines.a.view().state === 'mic-denied') throw Object.assign(new Error('host audio capture unavailable (getUserMedia refused)'), { incomplete: true });
    if (!placed) throw new Error(`the call was not placed: ${machines.a.view().state} ${machines.a.view().reason}`);
    await until(() => machines.b.view().state, (s) => s === 'ringing', 10_000, 'the callee rings');
    if (!await machines.b.accept() && machines.b.view().state === 'mic-denied') throw Object.assign(new Error('host audio capture unavailable on the callee'), { incomplete: true });
    await until(() => [machines.a.view().state, machines.b.view().state], (s) => s.every((x) => x === 'in-call'), 30_000, 'both peers in-call (DTLS connected)');
    const stats = () => Promise.all([legs.a[0].stats(), legs.b[0].stats()]);
    const [caller, callee] = await until(stats, ([a, b]) => a.packets > 0 && b.packets > 0 && b.energy > energyFloor, 20_000, 'Opus packets with energy at the analyser sink');
    result.caller = caller; result.callee = callee;
    const win = new BrowserWindow({ ...windowSize, useContentSize: true, show: false, webPreferences: { ...windowPreferences(), backgroundThrottling: false } });
    await win.loadFile(fileURLToPath(new URL('../../dist/renderer/index.html', import.meta.url)));
    win.showInactive();
    result.callPlace = await win.webContents.executeJavaScript(`(${measureCallPlace.toString()})()`);
    win.destroy();
    machines.a.end();
    await until(() => machines.b.view().state, (s) => s === 'ended', 10_000, 'the callee hears the hang-up');
    result.ended = { caller: machines.a.view().reason, callee: machines.b.view().reason };
    result.turn = { ...turn.stats };
  } catch (error) {
    if (error?.incomplete) result.capture = { available: false, missing: String(error.message) };
    else result.failure = String(error?.message ?? 'launcher failed').slice(0, 200);
    // The last measured stats of a timed-out wait stay in the report (payload-free), so a failed check shows what was seen.
    if (Array.isArray(error?.last) && error.last.length === 2 && typeof error.last[0] === 'object') [result.caller, result.callee] = error.last;
  } finally { turn?.close(); }
  process.stdout.write(`${resultTag}${JSON.stringify(result)}\n`);
  await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  app.exit(0);
}

async function parentMain() {
  app.dock?.hide();
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  const report = { ticket, command, platform: process.platform, arch: process.arch, electron: pkg.devDependencies.electron, output: outputName, requiredChecks: [...requiredChecks],
    window: { ...windowSize }, status: 'incomplete', missing: '', checks: [], toneReadable: false, callPlaceVisible: false, callPlace: null, turn: null, failure: '', generatedAt: new Date().toISOString() };
  let code = 0;
  if (headless()) report.missing = 'headless host: no interactive desktop session, so no host audio capture';
  else {
    // macOS: the sandboxed audio service may read only inside the application bundle (Chromium's common sandbox profile admits
    // the bundle path), not the temp directory ("Failed to read ... as input to the fake device. Try disabling the sandbox"), so
    // the tone is written into the pinned runtime's own Resources directory and removed after the run; elsewhere a temp dir.
    // MSGR_CALL_MEDIA_TONE_DIR (the retained R1 red run only) puts the tone somewhere else, e.g. the temp directory.
    const dir = await mkdtemp(join(tmpdir(), 'msgr-call-media-'));
    const tone = join(process.env.MSGR_CALL_MEDIA_TONE_DIR || (process.platform === 'darwin' ? join(dirname(dirname(process.execPath)), 'Resources') : dir),
      `msgr-call-media-tone-${process.pid}.wav`);
    await writeTone(tone);
    const env = { ...process.env, MSGR_CALL_MEDIA_CHILD: '1', MSGR_CALL_MEDIA_TONE: tone };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; }); child.stderr.on('data', (d) => { stderr += d; });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    const killer = setTimeout(() => child.kill('SIGKILL'), 120_000);
    await exited; clearTimeout(killer);
    await rm(dir, { recursive: true, force: true });
    await rm(tone, { force: true });
    const line = stdout.split('\n').find((l) => l.startsWith(resultTag));
    const result = line ? JSON.parse(line.slice(resultTag.length)) : { capture: { available: true }, failure: 'the child launcher produced no result' };
    report.toneReadable = toneReadable(stderr);
    report.checks = checksFrom(result);
    report.callPlace = result.callPlace; report.callPlaceVisible = callPlaceVisible(result.callPlace);
    report.turn = result.turn; report.failure = result.failure || '';
    const judged = verdict({ capture: result.capture, checks: report.checks, tone: report.toneReadable, callPlace: report.callPlaceVisible });
    report.status = judged.status; report.missing = judged.missing;
    if (!report.toneReadable) {
      report.failure ||= 'the sandboxed audio service could not read the test tone (fake device read failure)';
      report.toneFailureLine = (stderr.split('\n').find((l) => fakeDeviceFailure.test(l)) ?? '').replaceAll(tmpdir(), '<tmp>').slice(0, 300);
    }
    code = report.status === 'failed' ? 1 : 0;
  }
  // MSGR_CALL_MEDIA_REPORT (a retained red run only) writes the report elsewhere, never over the retained one.
  const target = process.env.MSGR_CALL_MEDIA_REPORT ? pathToFileURL(process.env.MSGR_CALL_MEDIA_REPORT) : new URL(reportName(process.platform, process.arch), reportsDir);
  await mkdir(new URL('./', target), { recursive: true });
  await writeFile(target, JSON.stringify(report, null, 2) + '\n');
  for (const c of report.checks) process.stdout.write(`${c.pass ? 'ok  ' : 'FAIL'} ${c.name}\n`);
  process.stdout.write(`call:media ${report.status}${report.missing ? ` (${report.missing})` : ''}${report.failure ? `: ${report.failure}` : ''}\n`);
  app.exit(code);
}

void (process.env.MSGR_CALL_MEDIA_CHILD === '1' ? childMain() : app.whenReady().then(parentMain)).catch((error) => {
  process.stderr.write(`call:media launcher crashed: ${error?.message}\n`); app.exit(1);
});
