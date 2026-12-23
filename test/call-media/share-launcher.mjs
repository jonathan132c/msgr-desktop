// TEST BUILD ONLY (MSGR-15.12-DESKTOP): the unregistered native share probe, run as `npm run call:share` (build, then electron on this file, cwd the repo root). It is NEVER a
// gate input and never marked passed: it settles, on the pinned Electron, the three things the fake-runtime chain (test/call-share-chain.test.mjs) cannot know, and records
// what it could not measure as INCOMPLETE with the reason:
//   (a) can a private, GESTURE-LESS host page (the production call-media.html's situation: a sandboxed window in its own in-memory partition) call
//       navigator.mediaDevices.getDisplayMedia({video: true, audio: false}) when session.setDisplayMediaRequestHandler answers one chosen source (callback(null) = a denial)?
//       Which permission request / check calls does Chromium send to that partition's handlers ('display-capture' or 'media' with mediaTypes ['video'])?
//   (b) does the display track's getSettings() expose displaySurface (monitor | window) and deviceId, and does deviceId equal the chosen source id? (production call-media.js
//       REQUIRES displaySurface and checks deviceId when present; if this probe finds the surface absent, that rule must change before a real share can work)
//   (c) does the shared window closing end the track (the `gone` path), and does stopping it end capture?
// If (a) fails on transient activation the report says `needsGesture`, and the fallback to record is getUserMedia({video: {mandatory: {chromeMediaSource: 'desktop',
// chromeMediaSourceId}}}) in the same private host: the raw source id still never enters the call window renderer. macOS needs Screen Recording granted to the Electron binary
// beforehand (and possibly an app restart); without it, or without a display, the report is written INCOMPLETE. Encrypted media (the relay pair, DTLS, SRTP, outbound
// packets of a real share to a peer) and real-process release after forcefullyCrashRenderer are NOT measured here (attended, docs/manual-tests.md MSGR-15.12-DESKTOP).
// Writes test/call-media/reports/msgr-15-12-<platform>-<arch>.json. Logs no title, no id of another application's window and no pixels.
import { app, BrowserWindow, desktopCapturer, session, systemPreferences } from 'electron';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { arch, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ticket = 'MSGR-15.12-DESKTOP', command = 'npm run call:share', fixtureTitle = 'msgr-share-fixture';
const reportsDir = new URL('./reports/', import.meta.url), reportFile = `msgr-15-12-${platform()}-${arch()}.json`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Waits on the signal itself (bounded and named); the timeout is only the bound. */
async function until(read, name, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) { const v = await read(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for: ${name}`); await wait(50); }
}
const report = { ticket, command, host: `${platform()}-${arch()}`, electron: process.versions.electron, node: process.versions.node, incomplete: [], findings: {} };
app.on('window-all-closed', () => {});

async function finish() {
  report.status = report.incomplete.length === 0 && report.findings.track?.deviceIdMatchesSource === true && report.findings.track?.displaySurface ? 'measured' : 'incomplete';
  await mkdir(reportsDir, { recursive: true });
  await writeFile(new URL(reportFile, reportsDir), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`share probe ${report.status}; wrote test/call-media/reports/${reportFile}\n`);
  app.exit(0);
}

app.whenReady().then(async () => {
  try {
    if (platform() === 'darwin') {
      const status = systemPreferences.getMediaAccessStatus('screen');
      report.findings.screenRecording = status;
      if (status !== 'granted') { report.incomplete.push(`macOS Screen Recording is ${status} for this Electron binary: grant it (attended), restart and run again`); await finish(); return; }
    }
    const dir = await mkdtemp(join(tmpdir(), 'msgr-share-'));
    try {
      const fixture = new BrowserWindow({ show: true, width: 480, height: 320, title: fixtureTitle, webPreferences: { sandbox: true } });
      await fixture.loadURL('data:text/html,<title>msgr-share-fixture</title><h1>shared fixture</h1>');
      await writeFile(join(dir, 'probe.html'), '<!doctype html><meta charset="utf-8"><title>probe</title>');
      const partition = session.fromPartition('msgr-share-probe', { cache: false });
      const permissionCalls = [];
      partition.setPermissionRequestHandler((_contents, permission, callback, details) => { permissionCalls.push({ kind: 'request', permission, mediaTypes: details?.mediaTypes ?? null }); callback(false); });
      partition.setPermissionCheckHandler((_contents, permission, _origin, details) => { permissionCalls.push({ kind: 'check', permission, mediaType: details?.mediaType ?? null }); return false; });
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
      const own = fixture.getMediaSourceId();
      const chosen = { window: sources.find((s) => s.id === own), screen: sources.find((s) => s.id.startsWith('screen:')) };
      report.findings.sources = { listed: sources.length, ownWindowFound: Boolean(chosen.window), screenFound: Boolean(chosen.screen), pixelsRequested: false };
      let answer = null; const handlerCalls = [];
      partition.setDisplayMediaRequestHandler((request, callback) => {
        handlerCalls.push({ videoRequested: request.videoRequested, audioRequested: request.audioRequested, userGesture: request.userGesture, hasFrame: request.frame !== null });
        callback(answer ? { video: answer } : null);
      });
      const host = new BrowserWindow({ show: false, webPreferences: { session: partition, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
      await host.loadURL(pathToFileURL(join(dir, 'probe.html')).href);
      const open = (gesture) => host.webContents.executeJavaScript(`(async () => { try { const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); const t = s.getVideoTracks()[0];
        const settings = t.getSettings(); window.__share = t; return { ok: true, displaySurface: settings.displaySurface ?? null, deviceId: settings.deviceId ?? null, readyState: t.readyState }; } catch (e) { return { ok: false, name: e.name }; } })()`, gesture);
      // (denial) a null answer is a NotAllowedError in the page.
      report.findings.denial = await open(false);
      // (a) / (b) the chosen window, from a gesture-less page.
      answer = chosen.window ?? chosen.screen;
      if (!answer) { report.incomplete.push('the OS listed no window or screen to share (no display?)'); await finish(); return; }
      let result = await open(false);
      if (!result.ok) { report.findings.needsGesture = { without: result }; result = await open(true); report.findings.needsGesture.withGesture = result; }
      report.findings.track = { ok: result.ok, displaySurface: result.displaySurface ?? null, deviceId: result.deviceId ?? null, deviceIdMatchesSource: result.deviceId === answer.id,
        surfaceMatchesKind: result.displaySurface === (answer.id.startsWith('screen:') ? 'monitor' : 'window') };
      report.findings.handlerCalls = handlerCalls; report.findings.permissionCalls = permissionCalls;
      // (c) the shared window closing ends the track (`gone`); stopping it ends it too.
      if (result.ok && answer === chosen.window) {
        fixture.close();
        report.findings.goneObserved = await until(() => host.webContents.executeJavaScript('window.__share.readyState === "ended"'), 'the shared window\'s track ends').catch(() => false);
      } else if (result.ok) {
        report.incomplete.push('the source-disappears (gone) path was not measured: the fixture window was not the listed source');
      }
      if (result.ok) report.findings.stopEnds = await host.webContents.executeJavaScript('window.__share.stop(), window.__share.readyState === "ended"');
    } finally { await rm(dir, { recursive: true, force: true }); }
    report.incomplete.push('encrypted media of a real share (relay pair, DTLS, SRTP cipher, outbound video packets to a peer) is not measured here: attended');
    report.incomplete.push('real-process release after forcefullyCrashRenderer (end / unlink) is not measured here: attended');
    await finish();
  } catch (error) {
    report.incomplete.push(`the probe stopped: ${error instanceof Error ? error.message : 'unknown'}`);
    await finish();
  }
});
