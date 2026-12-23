// TEST BUILD ONLY (MSGR-15.10-DESKTOP): the attended video launcher, run as `npm run call:video` (build, then electron on this file,
// cwd the repo root). It writes the retained report test/call-media/reports/msgr-15-10-<os>-<arch>.json (rules: ./video-evidence.mjs).
// Same shape as ./launcher.mjs: the parent writes the 440 Hz test tone and runs ITSELF as a child Electron process with Chromium's fake
// capture (--use-fake-device-for-media-stream=device-count=2: two fake cameras, --use-file-for-fake-audio-capture, --use-fake-ui-for-
// media-stream), then judges the child's payload-free measurements. The child composes PRODUCTION call machines (dist/main/call.js) over
// call-video.ts bindCallMedia (the forCall binding) and the PRODUCTION media host (dist/main/call-media-electron.js, video calls as
// WebContentsViews attached over the reported area of two real windows) with a loopback TURN fixture (./turn-fixture.mjs). Only the
// device service is a stand-in (it hands the call the fake cameras' IDs exactly as forCall's selection would; the real service is
// proved by test/call-video.test.mjs). Measurements are read from the hosts' own pages: decoded-frame counters, each capture track's
// readyState and deviceId (a page-side wrapper of getUserMedia that only the launcher installs), the self view's rectangle under REAL
// pointer and key input, and the host's destruction. Every wait is on the measured signal itself, bounded and named; the only timed
// window is the observation that NO frame arrives after a lock. A host with no camera capture is INCOMPLETE evidence, never a failed
// criterion. Real cameras, the OS camera prompt, an OS screen lock, Windows and Linux are attended (docs/manual-tests.md). Logs no SDP.
import { app, BrowserWindow, MessageChannelMain, session, WebContentsView, webContents } from 'electron';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dragSelfView } from '../layout/call-video.mjs';
import { inertShare } from '../fixtures/calls/share-ports.mjs';
import { fakeDeviceFailure, toneReadable } from './evidence.mjs';
import { checksFrom, command, reportName, reportsDir, requiredChecks, ticket, verdict, windowSize } from './video-evidence.mjs';
import { startTurn } from './turn-fixture.mjs';
import { writeTone } from './tone.mjs';

const resultTag = 'CALL_VIDEO_RESULT ';
const headless = () => process.env.MSGR_CALL_MEDIA_HEADLESS === '1' || (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);
app.on('window-all-closed', () => {});

async function until(read, ok, ms, name) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw Object.assign(new Error(`timed out waiting for: ${name}`), { last: value });
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const lanAddress = () => Object.values(networkInterfaces()).flat().find((n) => n && n.family === 'IPv4' && !n.internal)?.address ?? null;
const pageUrl = fileURLToPath(new URL('../../dist/renderer/call-media.html', import.meta.url));
/** Launcher-only: the host page's getUserMedia remembers every track it hands out, with the device it was opened on. */
const patch = `(() => { const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.__tracks = [];
  navigator.mediaDevices.getUserMedia = async (c) => { const s = await real(c); for (const t of s.getTracks()) window.__tracks.push({ t, deviceId: t.getSettings().deviceId ?? '' }); return s; }; })()`;
const snapshot = `(() => { const v = document.getElementById('remote-video'), me = document.getElementById('self-view'), badge = document.getElementById('remote-badge');
  return { tracks: (window.__tracks || []).map((x) => ({ kind: x.t.kind, readyState: x.t.readyState, deviceId: x.deviceId })),
    remote: { width: v.videoWidth, height: v.videoHeight, frames: v.getVideoPlaybackQuality().totalVideoFrames, hasSrc: v.srcObject !== null, badge: badge ? !badge.hidden : false },
    self: { width: me.videoWidth, hasSrc: me.srcObject !== null, tile: !document.getElementById('self-tile').hidden } }; })()`;

async function childMain() {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream', 'device-count=2');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.MSGR_CALL_MEDIA_TONE);
  app.commandLine.appendSwitch('enable-logging');
  app.enableSandbox();
  const profile = await mkdtemp(join(tmpdir(), 'msgr-call-video-profile-'));
  app.setPath('userData', profile);
  await app.whenReady();
  app.on('web-contents-created', (_e, wc) => { wc.once('dom-ready', () => { if (wc.getURL().endsWith('/call-media.html')) void wc.executeJavaScript(patch).catch(() => undefined); }); });
  const { createCall } = await import('../../dist/main/call.js');
  const { createElectronCallMedia } = await import('../../dist/main/call-media-electron.js');
  const { bindCallMedia } = await import('../../dist/main/call-video.js');
  const result = { capture: { available: true, missing: '' }, caller: null, callee: null, frames: null, self: null, switch: null, denied: null, locked: null, unlinked: null, turn: null, failure: '' };
  let turn = null;
  try {
    const address = lanAddress();
    if (!address) throw Object.assign(new Error('no IPv4 network interface for the TURN fixture'), { incomplete: true });
    // The fake cameras' device IDs, as the device service would hold them (IDs agree across partitions of one profile).
    // Enumerated in the call host's own in-memory partition (msgr-call-media). NAMED GAP: Chromium's device IDs are salted per profile and
    // origin, and on a profile that has never held that salt (this launcher's fresh temporary profile) two in-memory partitions do not
    // agree (observed: the ID listed in msgr-call-devices was an OverconstrainedError in msgr-call-media), while on a warm profile they
    // do. MSGR-15.14 lists in msgr-call-devices and the call opens in msgr-call-media, so a real-hardware run on a profile's first
    // launch must be watched for it (docs/manual-tests.md MSGR-15.10 step 8); this launcher measures the call, not that salt race.
    const listing = session.fromPartition('msgr-call-media', { cache: false });
    listing.setPermissionRequestHandler((_c, _p, cb) => cb(true));
    const helper = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, session: listing } });
    await helper.loadFile(pageUrl);
    const cams = await helper.webContents.executeJavaScript(`(async () => { try { const s = await navigator.mediaDevices.getUserMedia({ video: true }); s.getTracks().forEach((t) => t.stop());
      return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').map((d) => d.deviceId); } catch { return []; } })()`);
    helper.destroy();
    if (cams.length === 0) throw Object.assign(new Error('host camera capture unavailable (no camera device, or getUserMedia refused)'), { incomplete: true });
    if (cams.length < 2) throw Object.assign(new Error('a second camera is unavailable on this host (the camera switch cannot be measured)'), { incomplete: true });
    const password = randomBytes(16).toString('base64');
    turn = await startTurn({ address, password });
    const credential = { username: `${Math.floor(Date.now() / 1000) + 3600}:launcher`, password, uris: [turn.url], ttl: 3600 };
    const acis = { a: '11111111-1111-4111-8111-111111111111', b: '22222222-2222-4222-8222-222222222222' }, refs = { a: 'a'.repeat(32), b: 'b'.repeat(32) };
    const runtime = { BrowserWindow, MessageChannelMain, session, WebContentsView };
    const windows = { a: new BrowserWindow({ ...windowSize, useContentSize: true, show: false }), b: new BrowserWindow({ ...windowSize, useContentSize: true, show: false }) };
    for (const w of Object.values(windows)) { await w.loadURL('about:blank'); w.showInactive(); }
    const hostFor = (side, camera = async () => true) => createElectronCallMedia(runtime, { output: 'analyser', microphone: async () => true, camera, window: () => windows[side], allowed: () => true });
    const refOf = (id) => (cams.includes(id) ? String(cams.indexOf(id) + 1).repeat(32) : '');
    const area = { x: 40, y: 300, width: 330, height: 248 };
    /** One call between two production machines; `denyCamera` refuses THIS caller's camera consent. */
    const makePair = (denyCamera = false) => {
      const wcs = { a: [], b: [] }, legs = { a: [], b: [] }, held = { a: [], b: [] }, sent = { a: 0, b: 0 }, machines = {};
      const hosts = { a: hostFor('a', denyCamera ? async () => false : async () => true), b: hostFor('b') };
      const devices = (self) => ({
        forCall: async (_events, acquire) => { const h = acquire({ microphone: '', speaker: '', camera: cams[0] }, { ready() {}, failed() {} }); held[self].push(h); return h; },
        deviceId: (kind, ref) => (kind === 'camera' ? cams[Number(ref[0]) - 1] ?? null : null),
        refOf: (kind, id) => (kind === 'camera' ? refOf(id) : ''),
      });
      const make = (self, other) => createCall({ now: Date.now, uuid: randomUUID, linked: () => true,
        timer: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
        peer: (ref) => (ref === refs[other] ? acis[other] : null), refOf: (aci) => (aci === acis[other] ? refs[other] : null),
        send: async (_aci, doc) => { sent[self]++; const copy = structuredClone(doc); setImmediate(() => machines[other].received(acis[self], copy, Date.now())); return true; },
        turn: async () => credential,
        media: bindCallMedia({ devices: devices(self), host: (events, video) => {
          const before = new Set(webContents.getAllWebContents()), leg = hosts[self](events, video);
          legs[self].push(leg); wcs[self].push(webContents.getAllWebContents().find((w) => !before.has(w))); return leg;
        }, share: inertShare() }) }); // MSGR-15.12-DESKTOP: the REQUIRED share port; this launcher shares nothing (npm run call:share does)
      machines.a = make('a', 'b'); machines.b = make('b', 'a');
      return { a: machines.a, b: machines.b, wcs, legs, held, sent };
    };
    const connect = async (p, expectCamera) => {
      if (!await p.a.place(refs.b, { video: true })) throw new Error(`the call was not placed: ${p.a.view().state} ${p.a.view().reason}`);
      await until(() => p.b.view().state, (s) => s === 'ringing', 10_000, 'the callee rings');
      if (!await p.b.accept()) throw new Error(`the callee could not answer: ${p.b.view().state}`);
      await until(() => [p.a.view().state, p.b.view().state], (s) => s.every((x) => x === 'in-call'), 30_000, 'both peers in-call (DTLS connected)');
      await until(() => p.a.view().camera, (c) => c === expectCamera, 20_000, `the caller's camera reaches ${expectCamera}`);
      if (expectCamera === 'on') await until(() => p.b.view().camera, (c) => c === 'on', 20_000, "the callee's camera reaches on");
      p.a.videoArea(area); p.b.videoArea(area);
    };
    const snap = (wc) => wc.executeJavaScript(snapshot);
    const packets = async (leg) => (await leg.stats()).packets;
    const sample = async (wc) => (await snap(wc)).remote.frames;

    // ---- call 1: frames, the self view, the switch, the lock ----
    const one = makePair();
    await connect(one, 'on');
    const [caller, callee] = await until(() => Promise.all(one.legs.a.map((l) => l.stats()).concat(one.legs.b.map((l) => l.stats()))), ([a, b]) => a.packets > 0 && b.packets > 0, 20_000, 'Opus packets at both hosts');
    result.caller = caller; result.callee = callee;
    const [wcA, wcB] = [one.wcs.a[0], one.wcs.b[0]];
    const seen = await until(() => Promise.all([snap(wcA), snap(wcB)]), ([a, b]) => a.remote.frames > 0 && b.remote.frames > 0, 30_000, 'a remote video frame at both hosts');
    const frames = { a: { width: seen[0].remote.width, height: seen[0].remote.height, frames: { before: seen[0].remote.frames, after: 0 } },
      b: { width: seen[1].remote.width, height: seen[1].remote.height, frames: { before: seen[1].remote.frames, after: 0 } } };
    frames.a.frames.after = await until(() => sample(wcA), (n) => n > frames.a.frames.before, 15_000, 'frames keep decoding at the caller');
    frames.b.frames.after = await until(() => sample(wcB), (n) => n > frames.b.frames.before, 15_000, 'frames keep decoding at the callee');
    result.frames = frames;
    // The self view, in the real view over the reported area, under real pointer and key input.
    const live = await until(() => snap(wcA), (s) => s.self.tile && s.self.hasSrc && s.self.width > 0, 20_000, 'the self view renders the camera');
    const page = await wcA.executeJavaScript('({ width: innerWidth, height: innerHeight })');
    if (process.platform === 'darwin') app.focus({ steal: true });
    windows.a.show(); windows.a.focus(); wcA.focus();
    result.self = { live: live.self.tile && live.self.hasSrc && live.self.width > 0, drag: await dragSelfView({ wc: wcA, size: page, reveal: false }) };
    // Switch to the second camera: the new one opens first, the sender takes it, only the old capture track ends.
    const beforeSwitch = await snap(wcA), oldRef = one.a.view().cameraRef;
    const oldId = beforeSwitch.tracks.find((t) => t.kind === 'video' && t.readyState === 'live')?.deviceId ?? '';
    const peerBefore = await sample(wcB);
    const switched = await one.a.switchCamera(refOf(cams[1]));
    const afterSwitch = await snap(wcA);
    const newId = afterSwitch.tracks.find((t) => t.kind === 'video' && t.readyState === 'live')?.deviceId ?? '';
    const peerAfter = await until(() => sample(wcB), (n) => n > peerBefore, 15_000, 'the callee keeps decoding frames after the switch');
    result.switch = { state: switched ? 'on' : 'failed', before: { deviceId: oldId }, after: { deviceId: newId }, expected: cams[1], tracks: afterSwitch.tracks, peerFrames: { before: peerBefore, after: peerAfter },
      refChanged: one.a.view().cameraRef === refOf(cams[1]) && one.a.view().cameraRef !== oldRef };
    // Lock (callDevices.protect() disposes the call's acquisition): the camera track ends, nothing reaches the peer, audio goes on.
    const audioBefore = await packets(one.legs.b[0]);
    one.held.a.at(-1).dispose();
    const stopped = await until(() => snap(wcA), (s) => s.tracks.filter((t) => t.kind === 'video').every((t) => t.readyState !== 'live'), 10_000, 'the camera track ends at the lock');
    // In-flight frames still arrive for a moment: wait until the callee's counter has not moved for 1 s, then observe a window.
    let last = await sample(wcB), since = Date.now();
    await until(async () => { const n = await sample(wcB); if (n !== last) { last = n; since = Date.now(); } return Date.now() - since; }, (quiet) => quiet >= 1000, 20_000, 'the callee receives no more frames after the lock');
    const peerLockBefore = last;
    await new Promise((resolve) => setTimeout(resolve, 1500)); // an observation window: the ABSENCE of frames has no signal to wait on
    const peerLockAfter = await sample(wcB);
    const audioAfter = await until(() => packets(one.legs.b[0]), (n) => n > audioBefore, 15_000, 'audio packets keep arriving after the lock');
    const afterLock = await snap(wcA);
    result.locked = { camera: one.a.view().camera, call: one.a.view().state, videoTracks: stopped.tracks.filter((t) => t.kind === 'video'), audioTracks: afterLock.tracks.filter((t) => t.kind === 'audio'),
      peerFrames: { before: peerLockBefore, after: peerLockAfter }, audioPackets: { before: audioBefore, after: audioAfter }, sinks: [afterLock.self.hasSrc, afterLock.remote.hasSrc].filter(Boolean).length };
    one.a.end();
    await until(() => one.b.view().state, (s) => s === 'ended', 10_000, 'the callee hears the hang-up');

    // ---- call 2: the caller refuses the camera: voice goes on ----
    const two = makePair(true);
    await connect(two, 'denied');
    const audio2Before = await packets(two.legs.b[0]);
    const audio2After = await until(() => packets(two.legs.b[0]), (n) => n > audio2Before, 15_000, 'audio keeps arriving with the camera denied');
    const denied = await snap(two.wcs.a[0]);
    result.denied = { camera: two.a.view().camera, call: two.a.view().state, videoTracks: denied.tracks.filter((t) => t.kind === 'video').length, audioPackets: { before: audio2Before, after: audio2After } };
    two.a.end();
    await until(() => two.b.view().state, (s) => s === 'ended', 10_000, 'the callee hears the second hang-up');

    // ---- call 3: unlink while the microphone and camera are live ----
    const three = makePair();
    await connect(three, 'on');
    const live3 = (await snap(three.wcs.a[0])).tracks.filter((t) => t.readyState === 'live').length, sentBefore = three.sent.a, host3 = three.wcs.a[0];
    three.a.unlinked();
    // The view's renderer is crashed and closed at once (a granted capture renderer is never left to wind down); the measured signal is the host going.
    const goneNow = host3.isDestroyed() || host3.isCrashed(), started = Date.now();
    const destroyed = await until(() => host3.isDestroyed() || host3.isCrashed(), (gone) => gone === true, 5_000, 'the unlinked call\'s host is gone');
    result.unlinked = { liveBefore: live3, destroyed, goneInSameTurn: goneNow, goneAfterMs: Date.now() - started, state: three.a.view().state, reason: three.a.view().reason, sent: three.sent.a - sentBefore };
    three.b.unlinked();
    result.turn = { ...turn.stats };
    for (const w of Object.values(windows)) w.destroy();
  } catch (error) {
    if (error?.incomplete) result.capture = { available: false, missing: String(error.message) };
    else result.failure = `${String(error?.message ?? 'launcher failed')}${error?.last === undefined ? '' : ` (last seen: ${JSON.stringify(error.last)})`}`.slice(0, 900);
  } finally { turn?.close(); }
  process.stdout.write(`${resultTag}${JSON.stringify(result)}\n`);
  await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  app.exit(0);
}

async function parentMain() {
  app.dock?.hide();
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  const report = { ticket, command, platform: process.platform, arch: process.arch, electron: pkg.devDependencies.electron, requiredChecks: [...requiredChecks],
    window: { ...windowSize }, status: 'incomplete', missing: '', checks: [], toneReadable: false, turn: null, failure: '', generatedAt: new Date().toISOString() };
  let code = 0;
  if (headless()) report.missing = 'headless host: no interactive desktop session, so no host camera capture';
  else {
    // macOS: the sandboxed audio service reads only inside the application bundle (see ./launcher.mjs), so the tone is written there.
    const dir = await mkdtemp(join(tmpdir(), 'msgr-call-video-'));
    const tone = join(process.platform === 'darwin' ? join(dirname(dirname(process.execPath)), 'Resources') : dir, `msgr-call-video-tone-${process.pid}.wav`);
    await writeTone(tone);
    const env = { ...process.env, MSGR_CALL_VIDEO_CHILD: '1', MSGR_CALL_MEDIA_TONE: tone };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; }); child.stderr.on('data', (d) => { stderr += d; });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    const killer = setTimeout(() => child.kill('SIGKILL'), 240_000);
    await exited; clearTimeout(killer);
    await rm(dir, { recursive: true, force: true });
    await rm(tone, { force: true });
    const line = stdout.split('\n').find((l) => l.startsWith(resultTag));
    const result = line ? JSON.parse(line.slice(resultTag.length)) : { capture: { available: true }, failure: 'the child launcher produced no result' };
    report.toneReadable = toneReadable(stderr);
    report.checks = checksFrom(result);
    report.measurements = { caller: result.caller, callee: result.callee, frames: result.frames, self: result.self, switch: result.switch, denied: result.denied, locked: result.locked, unlinked: result.unlinked };
    report.turn = result.turn; report.failure = result.failure || '';
    const judged = verdict({ capture: result.capture, checks: report.checks });
    report.status = judged.status; report.missing = judged.missing;
    if (!report.toneReadable) {
      report.failure ||= 'the sandboxed audio service could not read the test tone (fake device read failure)';
      report.toneFailureLine = (stderr.split('\n').find((l) => fakeDeviceFailure.test(l)) ?? '').replaceAll(tmpdir(), '<tmp>').slice(0, 300);
      if (report.status === 'passed') report.status = 'failed';
    }
    code = report.status === 'failed' ? 1 : 0;
  }
  // MSGR_CALL_MEDIA_REPORT (a retained red run only) writes the report elsewhere, never over the retained one.
  const target = process.env.MSGR_CALL_MEDIA_REPORT ? pathToFileURL(process.env.MSGR_CALL_MEDIA_REPORT) : new URL(reportName(process.platform, process.arch), reportsDir);
  await mkdir(new URL('./', target), { recursive: true });
  await writeFile(target, JSON.stringify(report, null, 2) + '\n');
  for (const c of report.checks) process.stdout.write(`${c.pass ? 'ok  ' : 'FAIL'} ${c.name}\n`);
  process.stdout.write(`call:video ${report.status}${report.missing ? ` (${report.missing})` : ''}${report.failure ? `: ${report.failure}` : ''}\n`);
  app.exit(code);
}

void (process.env.MSGR_CALL_VIDEO_CHILD === '1' ? childMain() : app.whenReady().then(parentMain)).catch((error) => {
  process.stderr.write(`call:video launcher crashed: ${error?.message}\n`); app.exit(1);
});
