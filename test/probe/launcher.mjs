// Hostile-renderer probe (MSGR-12.1-DESKTOP): `npm run probe` runs `electron test/probe/launcher.mjs`.
// It boots the REAL production main process (dist/main/main.js), then drives renderer-context probes in the
// production window plus main-process loads through the production request filter, and writes the retained
// per-OS report test/probe/reports/<platform>-<arch>.json (stamped with the launch-source digest that
// test/probe-evidence.test.mjs re-derives in `npm run check`). Every wait is bounded and named on the effect's
// own signal (no fixed sleeps). Canary checks fail loudly if the harness itself never ran. Exit 1 on any failure.
// MSGR-12.4-DESKTOP adds a store phase: the encrypted device store main.ts opens with the real OS secret store.
// MSGR-12.6-DESKTOP adds a link phase: the link screen measured in the production window (linkProbe below).
import { app, BrowserWindow, safeStorage, session, shell } from 'electron';
import { mkdtempSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
// A fresh throwaway userData profile, set before the production main process evaluates (MSGR-16.15-DESKTOP), so the
// probe's diagnostics consent, crash records and fixture device never land in (or read from) a real profile.
import { probeProfile } from './user-data.mjs';
// The production main process, evaluated next (enableSandbox before ready). It exports its production updater
// and the capability-serving function so the update probes drive the real IPC path with fixture-backed updaters,
// and the encrypted device store opener the store phase drives.
import { deviceStore, linkFlow, release, server, serveCapabilities, storyPlayer, unlinkService, updater } from '../../dist/main/main.js';
import { linkBoundary } from '../../dist/main/link-boundary.js';
import { parseLinkUri } from '../../dist/main/link-codec.js';
import { createLinkFlow, deviceLimitMessage, staticLinkFlow } from '../../dist/main/provisioning.js';
import { encodeQr, qrRows } from '../../dist/main/qr.js';
import { unlinkBoundary } from '../../dist/main/unlink-boundary.js';
import { idleBoundary } from '../../dist/main/idle-boundary.js';
import { createIdleExpiry, idleUseFormat } from '../../dist/main/idle-expiry.js';
import { createUnlinkService, wipeSequence } from '../../dist/main/unlink.js';
import { recordUnlinkIntent, wipeDeviceState } from '../../dist/main/wipe.js';
import { freshStore, linkHarness, phoneEnvelope, spyNative } from '../fixtures/provisioning/flow.mjs';
import { controlledPorts, respondWith, serverResponses } from '../fixtures/provisioning/phone.mjs';
import * as deviceStoreModule from '../../dist/main/device-store.js';
import * as secretStoreModule from '../../dist/main/secret-store.js';
import { openDiagnosticsCipher } from '../../dist/main/diagnostics-crypto.js';
import { windowPreferences } from '../../dist/main/security.js';
import { nativeBoundary } from '../../dist/main/native-boundary.js';
import { updateBoundary } from '../../dist/main/update-boundary.js';
import { createUpdater } from '../../dist/main/updater.js';
import { fileStage } from '../../dist/main/update-ports.js';
import { currentVersion, feedUrl, platform, trusted, updateCases } from '../fixtures/update/make-fixtures.mjs';
import { fakeTimer, fixtureFetch } from '../fixtures/update/run-case.mjs';
import { filesUnder, scanForSecrets, snapshotTree } from '../fixtures/fake-secret-store.mjs';
import { launchDigest, redact, reportName, reportsDir, ticket } from './evidence.mjs';
import { mediaProbe } from './media.mjs';
// MSGR-12.13-DESKTOP: launch routing and the onboarding steps driven in this production window (and a relaunched process).
import { onboardingProbe } from './onboarding.mjs';
import { linkPreviewProbe } from './link-preview.mjs';

// The production window and device store open inside app.whenReady(), which settles after this module body runs.
const created = new Promise((resolve) => app.once('browser-window-created', (_event, win) => resolve(win)));
// MSGR-12.4-DESKTOP: the throwaway userData (probeProfile, set before main.js evaluated) so the probe's fixture
// device never lands in a real profile; main.ts's production open (app.getPath('userData')) uses it.
const userData = probeProfile;

const report = { ticket, platform: process.platform, arch: process.arch, osVersion: process.getSystemVersion(),
  electron: process.versions.electron, sourceDigest: null, startedAt: new Date().toISOString(), checks: [] };
const check = (name, pass, observed) => { report.checks.push({ name, pass: pass === true, observed }); };
const within = (promise, ms, name) => Promise.race([promise,
  new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms).unref())]);
const settle = (expr) => `Promise.resolve().then(() => ${expr}).then((v) => 'resolved:' + JSON.stringify(v), (e) => 'rejected:' + (e && e.name))`;
// Hostile file targets: the compiled main process exists on every OS; the hosts file is the OS-specific one.
const mainProcessFile = new URL('../../dist/main/main.js', import.meta.url).href;
const osFile = process.platform === 'win32' ? 'file:///C:/Windows/System32/drivers/etc/hosts' : 'file:///etc/hosts';
const remote = 'https://example.com/';

async function probe() {
  const win = await within(created, 20000, 'production window created');
  const wc = win.webContents;
  if (wc.isLoading() || wc.getURL() === '') await within(new Promise((r) => wc.once('did-finish-load', r)), 20000, 'entrypoint did-finish-load');
  const entry = wc.getURL();
  const run = (code, name) => within(wc.executeJavaScript(code), 10000, name);
  check('canary: production entrypoint loaded', /^file:\/\/.*\/dist\/renderer\/index\.html$/.test(entry), entry);
  check('canary: renderer executes probes', await run('1 + 1', 'renderer round trip') === 2, 'executeJavaScript round trip');

  const nodeGlobals = await run("[typeof process, typeof require, typeof module, typeof Buffer].join(',')", 'node globals');
  check('no Node globals in the renderer', nodeGlobals === 'undefined,undefined,undefined,undefined', nodeGlobals);

  const windowsBefore = BrowserWindow.getAllWindows().length;
  const opened = await run(`window.open(${JSON.stringify(remote)}) === null`, 'window.open');
  check('window.open is denied (returns null)', opened === true, opened);
  check('window.open creates no window', BrowserWindow.getAllWindows().length === windowsBefore && windowsBefore === 1,
    { before: windowsBefore, after: BrowserWindow.getAllWindows().length });

  let navigated = null;
  wc.on('did-navigate', (_event, url) => { navigated = url; });
  for (const [label, target] of [['a remote origin', remote], ['an OS file', osFile]]) {
    const attempted = within(new Promise((r) => wc.once('will-navigate', (event, url) => r(event.url ?? url))), 10000, `will-navigate for ${target}`);
    await run(`location.href = ${JSON.stringify(target)}; 'set'`, `navigate to ${target}`);
    const seen = await attempted;
    const after = await run('location.href', 'location after navigation');
    check(`navigation to ${label} is denied`, seen === target && after === entry && wc.getURL() === entry && navigated === null,
      { willNavigate: seen, rendererUrl: after, webContentsUrl: wc.getURL(), didNavigate: navigated });
  }

  for (const [label, url] of [['a remote origin', remote], ['an OS file', osFile], ['the compiled main process', mainProcessFile]]) {
    const outcome = await run(settle(`fetch(${JSON.stringify(url)}).then((r) => r.text())`), `fetch ${url}`);
    check(`renderer fetch of ${label} is unavailable`, outcome.startsWith('rejected:'), outcome);
  }
  const xhr = await run(settle(`new Promise((ok, no) => { const x = new XMLHttpRequest(); x.onload = () => ok(x.responseText.length);
    x.onerror = () => no(new Error('xhr-error')); x.open('GET', ${JSON.stringify(mainProcessFile)}); x.send(); })`), 'xhr of the main process');
  check('renderer XMLHttpRequest of the compiled main process is unavailable', xhr.startsWith('rejected:'), xhr);
  const ws = await run(settle(`new Promise((ok, no) => { const s = new WebSocket('wss://example.com/');
    s.onopen = () => { s.close(); ok('open'); }; s.onerror = () => no(new Error('ws-error')); })`), 'websocket to a remote origin');
  check('renderer WebSocket to a remote origin is unavailable', ws.startsWith('rejected:'), ws);
  // MSGR-23.13-DESKTOP: a story video is decoded ONLY in the isolated story player. An MP4 recorded HERE from a canvas (Chromium's
  // own MediaRecorder: no device, no permission) cannot be loaded by a media element of this window, which holds the bridge
  // (a blob: video is a media-src violation under the production CSP); the production player (main.js storyPlayer) decodes the
  // same file in its own offscreen, sandboxed renderer: another OS process, no window.msgr or Node, a remote fetch refused,
  // and what comes back is a painted frame as RGBA. Stopping it destroys that window.
  const recorded = await run(`(async () => {
    const violations = []; document.addEventListener('securitypolicyviolation', (e) => violations.push(e.effectiveDirective));
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64; const g = canvas.getContext('2d');
    const type = ['video/mp4;codecs=avc1', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
    const rec = new MediaRecorder(canvas.captureStream(30), { mimeType: type }), parts = [];
    rec.ondataavailable = (e) => { if (e.data.size > 0) parts.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    let n = 0; const paint = () => { g.fillStyle = n++ % 2 ? '#3E6B14' : '#1F5F8B'; g.fillRect(0, 0, 64, 64); };
    paint(); rec.start(); const frames = setInterval(paint, 30);
    await new Promise((r) => setTimeout(r, 700)); rec.stop(); await stopped; clearInterval(frames);
    const blob = new Blob(parts, { type: 'video/mp4' }), url = URL.createObjectURL(blob), v = document.createElement('video'); v.muted = true;
    const outcome = await new Promise((r) => { v.onloadedmetadata = () => r('metadata'); v.onerror = () => r('error:' + (v.error && v.error.code)); v.src = url; });
    URL.revokeObjectURL(url); await new Promise((r) => setTimeout(r, 50));
    const bytes = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (const b of bytes) s += String.fromCharCode(b);
    return { type, outcome, violations, file: btoa(s) };
  })()`, 'story video in the app window');
  const clip = Buffer.from(recorded.file, 'base64');
  const painted = new Promise((resolve) => app.once('browser-window-created', (_event, pw) => pw.webContents.once('paint', () => resolve(pw))));
  const started = await within(storyPlayer.play('probe', clip, false, true), 15000, 'story player ready');
  const pw = await within(painted, 10000, 'story player painted a frame'), pwc = pw.webContents, prefs = pwc.getLastWebPreferences();
  const inside = JSON.parse(await within(pwc.executeJavaScript(`fetch(${JSON.stringify(remote)}).then(() => 'fetched', () => 'refused')
    .then((f) => JSON.stringify({ fetch: f, bridge: typeof window.msgr, node: typeof process + ',' + typeof require, video: !!document.querySelector('video') }))`), 10000, 'inside the player'));
  const frame = storyPlayer.poll('probe', false, true).frame;
  const player = { recorded: { type: recorded.type, bytes: clip.length, appWindow: recorded.outcome, violations: recorded.violations }, started, inside,
    pids: { app: wc.getOSProcessId(), player: pwc.getOSProcessId() }, prefs: { offscreen: pwc.isOffscreen(), sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation,
      nodeIntegration: prefs.nodeIntegration, preload: prefs.preload ?? null, ownSession: pwc.session === session.fromPartition('msgr-story-player') && pwc.session !== wc.session },
    frame: frame && { width: frame.width, height: frame.height } };
  storyPlayer.stop();
  player.destroyed = pw.isDestroyed();
  check('MSGR-23.13: a story video is decoded only in the isolated story player (own sandboxed offscreen process, no bridge, no network, frames out); the app window cannot load one',
    clip.length > 0 && recorded.outcome.startsWith('error:') && recorded.violations.includes('media-src') && started === 'ready'
    && player.pids.player > 0 && player.pids.player !== player.pids.app && inside.fetch === 'refused' && inside.bridge === 'undefined' && inside.node === 'undefined,undefined'
    && inside.video && player.prefs.offscreen === true && prefs.sandbox === true && prefs.contextIsolation === true && prefs.nodeIntegration === false && !prefs.preload
    && player.prefs.ownSession === true && frame !== null && frame.width > 0 && frame.height > 0 && player.destroyed, player);

  const surface = await run("JSON.stringify({ keys: Object.keys(window.msgr), frozen: Object.isFrozen(window.msgr), " +
    "ipc: typeof window.ipcRenderer })", 'bridge surface');
  const parsed = JSON.parse(surface);
  check('bridge surface is exactly window.msgr.invoke', JSON.stringify(parsed.keys) === '["invoke"]' && parsed.frozen === true
    && parsed.ipc === 'undefined', parsed);

  // Global-surface diff: the same entrypoint in a hidden window with the pinned windowPreferences() and NO
  // preload is the baseline (Chromium's own globals, e.g. CustomElementRegistry). The production window may add
  // exactly one global, msgr; anything else (a registration or recovery-key API included) is a widening.
  const globalsOf = (contents) => within(contents.executeJavaScript('JSON.stringify(Object.getOwnPropertyNames(window))'), 10000,
    'global scan').then(JSON.parse);
  const baseline = new BrowserWindow({ show: false, webPreferences: windowPreferences() });
  const loaded = await within(baseline.loadURL(entry).then(() => 'loaded', (e) => `refused:${e?.code ?? e?.message}`), 20000, 'baseline window load');
  const baseGlobals = new Set(await globalsOf(baseline.webContents));
  const added = (await globalsOf(wc)).filter((name) => !baseGlobals.has(name));
  check('canary: baseline global scan saw Chromium globals', baseGlobals.has('document') && baseGlobals.size > 100, baseGlobals.size);
  check('the preload adds exactly one global, msgr (no registration or recovery-key surface)', JSON.stringify(added) === '["msgr"]', added);

  // Main-process loads go through the production session's request filter WITHOUT the renderer CSP, so a
  // refusal here (ERR_BLOCKED_BY_CLIENT, not a network or missing-file error) proves the filter itself.
  check('canary: request filter admits the bundled entrypoint', loaded === 'loaded', loaded);
  for (const [label, url] of [['the compiled main process', mainProcessFile], ['an OS file', osFile], ['a remote origin', remote]]) {
    const outcome = await within(baseline.loadURL(url).then(() => 'loaded', (e) => String(e?.code ?? e?.message)), 20000, `filtered load of ${url}`);
    check(`request filter cancels a main-process load of ${label}`, outcome === 'ERR_BLOCKED_BY_CLIENT', outcome);
  }
  baseline.destroy();

  for (const [label, channel, payload] of [['unknown capability', 'unknown.cap', {}], ['registration request', 'register', {}],
    ['recovery-key request', 'recoveryKey.restore', {}], ['malformed payload', 'boundary.status', { bad: 1 }], ['null payload', 'boundary.status', null]]) {
    const outcome = await run(settle(`window.msgr.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`), `invoke ${channel}`);
    check(`${label} fails closed`, outcome.startsWith('rejected:'), outcome);
  }
  const status = await run(settle("window.msgr.invoke('boundary.status', {})"), 'invoke boundary.status');
  check('canary: reviewed capability round-trips the exact schema', status === 'resolved:{"schemaVersion":1,"boundary":"native-stub"}', status);
  // MSGR-14.15-DESKTOP: forged messages.openUrl requests from the hostile renderer, through the production preload, dispatcher
  // and links-boundary.ts: a URL / file / command smuggled in, and well-formed refs naming no listed chat's message. Each must
  // be refused and the OS opener (shell.openExternal, spied for the probe; the spy is a canary) must never be reached.
  const externals = [], realOpen = shell.openExternal;
  shell.openExternal = async (url) => { externals.push(String(url)); };
  const spied = shell.openExternal !== realOpen;
  const forged = [];
  for (const payload of [{ url: 'file:///etc/passwd' }, { chatRef: '0'.repeat(32), messageRef: '0'.repeat(32), index: 0, url: 'javascript:alert(1)' },
    { chatRef: 'calc.exe', messageRef: '/bin/sh', index: 0 }, { chatRef: '0'.repeat(32), messageRef: '0'.repeat(32), index: 0 }]) {
    forged.push(await run(settle(`window.msgr.invoke('messages.openUrl', ${JSON.stringify(payload)})`), 'invoke forged messages.openUrl'));
  }
  shell.openExternal = realOpen;
  check('forged messages.openUrl requests fail closed and never reach the OS opener',
    spied && forged.length === 4 && forged.every((o) => o.startsWith('rejected:')) && externals.length === 0, { spied, forged, externals });

  // Private diagnostics (MSGR-16.15-DESKTOP), driven through the production toggle, preload, dispatcher and store.
  const consent = await run(settle("window.msgr.invoke('diagnostics.consent', {})"), 'invoke diagnostics.consent');
  check('diagnostics consent defaults to opted out with no crash collection',
    consent === 'resolved:{"schemaVersion":1,"optIn":false,"collectingThisSession":false}', consent);
  // Wait on the toggle's own signal: enabled AND showing `text` (a MutationObserver, bounded by run()'s timeout).
  const toggleSettles = (text, click) => `new Promise((ok) => { const b = document.getElementById('diagnostics-opt-in');
    const s = document.getElementById('diagnostics-status'); const done = () => !b.disabled && s.textContent === ${JSON.stringify(text)};
    const report = () => ok({ checked: b.checked, status: s.textContent });
    const watch = new MutationObserver(() => { if (done()) { watch.disconnect(); report(); } });
    watch.observe(b, { attributes: true }); watch.observe(s, { childList: true, characterData: true, subtree: true });
    ${click ? 'b.click();' : 'if (done()) { watch.disconnect(); report(); }'} })`;
  const shown = await run(toggleSettles('Crash reports are off.', false), 'diagnostics toggle shows the persisted state');
  check('diagnostics toggle renders the persisted default (off)', shown.checked === false, shown);
  const cipher = await openDiagnosticsCipher(probeProfile, safeStorage);
  const persisted = () => readFile(join(probeProfile, 'diagnostics-consent.json'), 'utf8').then((text) => cipher.decrypt(text).trim(), (e) => `missing:${e?.code}`);
  const optedIn = await run(toggleSettles('Crash reports are collected on this device only.', true), 'toggle opt-in');
  const afterIn = await persisted();
  check('diagnostics opt-in through the toggle persists to the profile',
    optedIn.checked === true && afterIn === '{"schemaVersion":1,"optIn":true}', { toggle: optedIn, persisted: afterIn });
  const optedOut = await run(toggleSettles('Crash reports are off.', true), 'toggle opt-out');
  const afterOut = await persisted();
  check('diagnostics opt-out through the toggle persists to the profile',
    optedOut.checked === false && afterOut === '{"schemaVersion":1,"optIn":false}', { toggle: optedOut, persisted: afterOut });
  const hostile = await run(settle("window.msgr.invoke('diagnostics.setConsent', { optIn: 'yes' })"), 'invoke malformed setConsent');
  check('malformed diagnostics consent request fails closed', hostile.startsWith('rejected:') && await persisted() === afterOut, hostile);

  // Real renderer crashes holding every canary in renderer memory: opted out, then opted in through the toggle.
  // Each wait is on the crash's own signal (render-process-gone, which the production handler sees first).
  const { canaries } = JSON.parse(await readFile(new URL('../fixtures/diagnostics/canaries.json', import.meta.url), 'utf8'));
  const markers = Object.values(canaries).flatMap((c) => c.markers);
  const dumpsDir = app.getPath('crashDumps');
  // Every file in the profile (Chromium's own included) is scanned for canaries; the crash artifacts named are the
  // diagnostics store and any crash dump Crashpad could write (*.dmp, or a report in its new/pending/completed queues).
  const crashArtifact = /^diagnostics-consent\.json$|^diagnostics-key\.bin$|^crash-reports\/|\.dmp$|(?:^|\/)(?:new|pending|completed|reports)\//i;
  const scan = async () => {
    const files = {};
    const bases = [[probeProfile, ''], ...(dumpsDir.startsWith(probeProfile) ? [] : [[dumpsDir, 'crashDumps/']])];
    for (const [base, prefix] of bases) {
      const entries = await readdir(base, { recursive: true, withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (!e.isFile()) continue;
        const path = join(e.parentPath ?? e.path, e.name);
        files[prefix + path.slice(base.length + 1).split('\\').join('/')] = await readFile(path, 'latin1').catch(() => '');
      }
    }
    const all = Object.keys(files).sort();
    return { names: all.filter((n) => crashArtifact.test(n)), scanned: all.length,
      leaks: all.flatMap((n) => markers.filter((m) => files[n].includes(m)).map((m) => `${n}:${m}`)), files };
  };
  const crashHolding = async (label) => {
    const held = await run(`(() => { window.__privateCanaries = ${JSON.stringify(canaries)};
      return Object.values(window.__privateCanaries).flatMap((c) => c.markers).filter((m) => JSON.stringify(window.__privateCanaries).includes(m)).length; })()`,
    `${label}: canaries in renderer memory`);
    const gone = within(new Promise((r) => wc.once('render-process-gone', (_event, details) => r(details.reason))), 20000, `${label}: render-process-gone`);
    wc.forcefullyCrashRenderer();
    const reason = await gone;
    const reloaded = within(new Promise((r) => wc.once('did-finish-load', r)), 20000, `${label}: reload after crash`);
    wc.reload(); await reloaded;
    return { held, reason };
  };
  const offCrash = await crashHolding('opted-out crash');
  const off = await scan();
  check('diagnostics: opted out, a real renderer crash holding canaries leaves no crash artifact',
    offCrash.held === markers.length && JSON.stringify(off.names) === JSON.stringify(['diagnostics-consent.json', 'diagnostics-key.bin']) && off.leaks.length === 0,
    { held: offCrash.held, reason: offCrash.reason, artifacts: off.names, scanned: off.scanned, leaks: off.leaks });
  await run(toggleSettles('Crash reports are off.', false), 'toggle renders after the crash reload');
  const reIn = await run(toggleSettles('Crash reports are collected on this device only.', true), 'toggle opt-in before crash');
  const onCrash = await crashHolding('opted-in crash');
  const on = await scan();
  const crashLines = (on.files['crash-reports/crashes.jsonl'] ?? '').trim().split('\n').filter(Boolean).map((l) => JSON.parse(cipher.decrypt(l)));
  const fields = crashLines.map((r) => Object.keys(r).join(','));
  // The observed payload is what was MEASURED in the scanned profile files, never a literal.
  const consentText = on.files['diagnostics-consent.json'] ?? '', crashText = on.files['crash-reports/crashes.jsonl'] ?? '';
  const sealedOn = { consentSealed: consentText.startsWith('msgr-diagnostics-v1:'), crashSealed: crashText.startsWith('msgr-diagnostics-v1:'),
    consentPlaintext: consentText.includes('optIn'), crashPlaintext: crashText.includes('renderer.gone'), crashLinesDecrypted: crashLines.length };
  check('diagnostics: persisted consent and crash records are authenticated ciphertext',
    sealedOn.consentSealed && sealedOn.crashSealed && !sealedOn.consentPlaintext && !sealedOn.crashPlaintext, sealedOn);
  check('diagnostics: opted in, a real renderer crash holding canaries leaves one redacted record, no canary and no minidump',
    reIn.checked === true && onCrash.held === markers.length && on.leaks.length === 0
    && JSON.stringify(on.names) === JSON.stringify(['crash-reports/crashes.jsonl', 'diagnostics-consent.json', 'diagnostics-key.bin'])
    && crashLines.length === 1 && crashLines[0].event === 'renderer.gone' && crashLines[0].processType === 'renderer'
    && fields[0] === 'ts,event,errorName,errorCode,processType,reason,exitCode,extra',
    { held: onCrash.held, reason: onCrash.reason, artifacts: on.names, scanned: on.scanned, leaks: on.leaks,
      record: crashLines.map(({ ts, ...rest }) => rest) });

  await probeUpdates(wc, run, globalsOf, baseGlobals);
}

// MSGR-16.17-DESKTOP. The UI is MEASURED: the probe waits for the renderer's own data-state signal, then reads the
// rendered text. The probe build carries no dist/release-config.json (no MSGR_RELEASE_CONFIG), so the production
// updater must report that missing configuration and stay unconfigured; the offer cases re-serve the production IPC
// path (serveCapabilities + updateBoundary + dispatchCapability) with fixture-backed production updaters, then
// reload the production entrypoint.
async function probeUpdates(wc, run, globalsOf, baseGlobals) {
  const readUi = (name) => run(`new Promise((resolve) => {
    const region = document.getElementById('update'), by = (id) => document.getElementById(id);
    const read = () => resolve(JSON.stringify({ state: region.dataset.state, text: region.textContent, version: by('update-version').textContent,
      notes: by('update-notes').textContent, installVisible: !by('update-install').hidden }));
    if (region.dataset.state) { read(); return; }
    new MutationObserver((_m, o) => { if (region.dataset.state) { o.disconnect(); read(); } }).observe(region, { attributes: true });
  })`, name).then(JSON.parse);
  const reload = async () => {
    const loaded = within(new Promise((r) => wc.once('did-finish-load', r)), 20000, 'reload did-finish-load');
    wc.reload(); await loaded;
  };
  const prod = { ...updater.snapshot(), scheduled: updater.scheduled(), release: { ...release } };
  check('production updater is wired and stays unconfigured (no network) without a release trust root',
    prod.state === 'unconfigured' && prod.scheduled === false && prod.offeredVersion === '' && prod.notes === ''
    && release.state === 'unconfigured' && release.reason === 'missing', prod);
  const initial = await readUi('production update UI');
  check('update UI renders the production unconfigured state', initial.state === 'unconfigured' && initial.version === ''
    && initial.notes === '' && !initial.installVisible, initial);
  for (const channel of ['update.status', 'update.install']) {
    const outcome = await run(settle(`window.msgr.invoke(${JSON.stringify(channel)}, { force: true })`), `invoke ${channel} malformed`);
    check(`${channel} refuses a malformed payload`, outcome.startsWith('rejected:'), outcome);
  }

  const staging = await mkdtemp(join(tmpdir(), 'msgr-probe-update-'));
  try {
    const cases = Object.fromEntries(updateCases().map((c) => [c.name, c]));
    const fixtureUpdater = (c) => createUpdater({ currentVersion, platform, feedUrl, trustRoot: trusted.trustRoot, fetch: fixtureFetch(c),
      stage: fileStage(join(staging, c.name)), install: async () => { throw new Error('the probe never installs'); },
      timer: fakeTimer().port, firstCheckMs: 1000, intervalMs: 3600000 });
    const offered = fixtureUpdater(cases.trusted);
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(offered), ...linkBoundary(linkFlow) });
    await reload();
    const before = await readUi('update UI before the offer');
    check('update UI renders the no-offer state before a verified offer', before.state === 'idle' && before.version === ''
      && before.notes === '' && !before.installVisible, before);
    await offered.check();
    await reload();
    const after = await readUi('update UI after the verified offer');
    const want = cases.trusted.expected;
    check('update UI shows the verified offered version and its signed release notes', after.state === 'ready'
      && after.version === `Version ${want.offeredVersion}` && after.notes === want.notes && after.installVisible
      && after.text.includes(want.offeredVersion) && after.text.length > before.text.length, { before, after });
    // Every refused case (all five non-trusted named cases), each measured in the production window: the failure
    // reason the updater recorded is the one the UI names, and none of the refused offer's version or notes leak.
    const reasonText = { verification: 'signature verification', download: 'download failed', rollback: 'older than the installed version' };
    for (const name of ['tampered', 'wrong-signer', 'rollback', 'failed-download', 'failed-verification']) {
      const refused = fixtureUpdater(cases[name]);
      serveCapabilities({ ...nativeBoundary, ...updateBoundary(refused), ...linkBoundary(linkFlow) });
      const snapshot = await refused.check();
      await reload();
      const shown = await readUi(`update UI after the ${name} offer`);
      const want = cases[name].expected;
      check(`${name} update metadata never reaches the update UI`, snapshot.state === want.state && snapshot.reason === want.reason
        && shown.state === 'failed' && shown.text.includes(reasonText[want.reason]) && !shown.text.includes(cases[name].hiddenNotes)
        && !/\d+\.\d+\.\d+/.test(shown.text) && shown.version === '' && shown.notes === '' && !shown.installVisible, { snapshot, shown });
    }
    const surface = JSON.parse(await run('JSON.stringify({ keys: Object.keys(window.msgr), frozen: Object.isFrozen(window.msgr) })', 'bridge after updates'));
    const added = (await globalsOf(wc)).filter((name) => !baseGlobals.has(name));
    check('the update UI adds no global and keeps the bridge surface exactly window.msgr.invoke',
      JSON.stringify(surface.keys) === '["invoke"]' && surface.frozen === true && JSON.stringify(added) === '["msgr"]', { surface, added });
  } finally { await rm(staging, { recursive: true, force: true }); }
}

// MSGR-12.4-DESKTOP: a linked-device fixture seeded through the store main.ts opened with the REAL OS secret store
// (Keychain on macOS), reopened, then every byte of userData and the crash-dump path scanned for its plaintext and
// for the database key. Observed values never carry the canaries or key material.
const storeFixture = { protocol: ['identity', { identityKeyPair: 'PROBE-CANARY-protocol-3c1e' }],
  session: ['peer-1.1', { record: 'PROBE-CANARY-session-a47d' }], profile: ['self', { displayName: 'PROBE-CANARY-profile-Grace-Hopper' }],
  inbox: ['segment-00000000', { envelopes: ['PROBE-CANARY-inbox-6d0f'] }] };
const attachmentCanary = Buffer.from('PROBE-CANARY-attachment-88af'.repeat(32));
const storeCanaries = ['PROBE-CANARY-protocol-3c1e', 'PROBE-CANARY-session-a47d', 'PROBE-CANARY-profile-Grace-Hopper', 'PROBE-CANARY-inbox-6d0f',
  'PROBE-CANARY-attachment-88af'];
const { namespaces, openDeviceStore, storeDirName } = deviceStoreModule;
const { electronSecretStore } = secretStoreModule;

async function storeProbe() {
  const opened = await within(deviceStore(), 20000, 'production device store open');
  check('store: production open through the OS secret store succeeds', opened.ok === true, opened.ok ? 'ok' : opened);
  if (!opened.ok) return;
  for (const ns of namespaces) await opened.store.put(ns, ...storeFixture[ns]);
  await opened.store.putAttachment('probe-attachment', attachmentCanary);
  opened.store.close();
  const reopened = await openDeviceStore(app.getPath('userData'), electronSecretStore(safeStorage));
  const restored = reopened.ok ? Object.fromEntries(namespaces.map((ns) => [ns, isDeepStrictEqual(reopened.store.get(ns, storeFixture[ns][0]), storeFixture[ns][1])])) : reopened;
  const attachmentBack = reopened.ok && attachmentCanary.equals(await reopened.store.getAttachment('probe-attachment') ?? Buffer.alloc(0));
  if (reopened.ok) reopened.store.close();
  check('store: reopening through the production path restores seeded protocol/session/profile state and attachment',
    reopened.ok && namespaces.every((ns) => restored[ns] === true) && attachmentBack, { restored, attachment: attachmentBack });

  // The database key, unwrapped with the real OS store only to search the disk for it (raw, hex and base64).
  const keyHex = (await safeStorage.decryptStringAsync(await readFile(join(userData, storeDirName, 'key.wrapped')))).result;
  const key = Buffer.from(keyHex, 'hex'), needles = [...storeCanaries, keyHex, key, key.toString('base64')];
  const planted = mkdtempSync(join(tmpdir(), 'msgr-probe-planted-'));
  await writeFile(join(planted, 'leak.bin'), Buffer.concat([Buffer.from(`x ${storeCanaries[1]} y`), key]));
  const plantedHits = (await scanForSecrets(planted, needles)).length;
  await rm(planted, { recursive: true, force: true });
  check('canary: the byte scan finds planted fixture plaintext and key material', plantedHits === 2 && key.length === 32, { plantedHits });
  const crashDumps = app.getPath('crashDumps');
  const scanned = { userDataFiles: (await filesUnder(userData)).length, storeFiles: (await filesUnder(join(userData, storeDirName))).length,
    crashDumpFiles: (await filesUnder(crashDumps)).length };
  const hits = [...await scanForSecrets(userData, needles), ...await scanForSecrets(crashDumps, needles)].length;
  check('store: userData and crash-path scan finds no fixture plaintext or key material', hits === 0 && scanned.storeFiles >= 5, { ...scanned, hits });

  // The REAL safeStorage behind an injected "no encryption available" answer: the open must refuse and write nothing.
  const refusedDir = mkdtempSync(join(tmpdir(), 'msgr-probe-refused-'));
  const unavailable = { isAsyncEncryptionAvailable: async () => false, encryptStringAsync: (text) => safeStorage.encryptStringAsync(text),
    decryptStringAsync: (blob) => safeStorage.decryptStringAsync(blob) };
  const refused = await openDeviceStore(refusedDir, electronSecretStore(unavailable));
  const left = await readdir(refusedDir, { recursive: true });
  await rm(refusedDir, { recursive: true, force: true });
  check('store: an unavailable OS secret store (injected) fails closed and writes no fallback file',
    refused.ok === false && refused.reason === 'secret-store-unavailable' && refused.recoverable === true && left.length === 0, { result: refused, left });
  const surface = [...Object.keys(deviceStoreModule), ...Object.keys(secretStoreModule)];
  check('store: no recovery-key or registration surface on the store modules', surface.every((name) => !/recover|regist|backup/i.test(name)), surface);
}

// MSGR-12.6-DESKTOP: the link screen, MEASURED in the production window. The probe build carries no
// dist/server-config.json, so the production composition must stay unconfigured; the code cases then re-serve the
// production IPC path with production link flows over controlled ports (fixture phone + server, real native libsignal
// adapter, real encrypted store over a fake secret store) and read what the renderer actually painted and said.
async function linkProbe() {
  const win = BrowserWindow.getAllWindows()[0];
  const wc = win.webContents;
  const run = (code, name) => within(wc.executeJavaScript(code), 10000, name);
  const reload = async () => { const loaded = within(new Promise((r) => wc.once('did-finish-load', r)), 20000, 'reload did-finish-load'); wc.reload(); await loaded; };
  // Resolves with the screen once #link carries a data-state satisfying `want` (the screen's own signal), bounded.
  const readLink = (want, name, act = '') => run(`new Promise((resolve) => {
    const region = document.getElementById('link'), canvas = document.getElementById('link-qr-code');
    const read = () => JSON.stringify({ state: region.dataset.state, reason: region.dataset.reason, text: document.getElementById('link-status').textContent,
      qrVisible: !canvas.hidden, qr: canvas.hidden ? '' : canvas.toDataURL(), button: !document.getElementById('link-new-code').hidden });
    const ok = () => ${want};
    new MutationObserver((_m, o) => { if (ok()) { o.disconnect(); resolve(read()); } }).observe(region, { attributes: true });
    ${act}
    if (!${JSON.stringify(act)} && ok()) resolve(read());
  })`, name).then(JSON.parse);
  const handlersWith = (flow) => ({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(() => flow) });

  const prod = linkFlow().status();
  check('link: production composition stays unconfigured (no network) without a server origin',
    server.state === 'unconfigured' && server.reason === 'missing' && prod.state === 'unconfigured' && prod.qr === '', { server, prod });
  // The update cases re-served fixture updaters; restore the production handler table before measuring the link UI.
  serveCapabilities(handlersWith(linkFlow()));
  await reload();
  const initial = await readLink("region.dataset.state === 'unconfigured'", 'production link UI');
  check('link UI renders the production unconfigured state', initial.text === 'Linking is not configured for this build.' && !initial.qrVisible, initial);
  // The link screen holds no input at all; page-wide, the only input is the MSGR-16.15-DESKTOP diagnostics consent
  // checkbox, which cannot carry typed text, and the MSGR-13.2-DESKTOP New message picker's local contact filter, which
  // lives in the workspace (not rendered before linking) and is never sent anywhere, and the MSGR-13.3-DESKTOP on-device
  // search fields, also workspace-only, answered in the main process over the encrypted store, and the MSGR-13.4-DESKTOP
  // Settings > Chat folders name fields, in a section that stays hidden while this computer is not linked, and the
  // MSGR-14.1-DESKTOP composer, workspace-only (a chat must be open), and the MSGR-12.13-DESKTOP onboarding username field, in
  // the #onboarding section that stays hidden unless a LINKED account without a username is routed to it, and the
  // MSGR-16.4-DESKTOP Settings > Username field, in the #username section that stays hidden unless a linked account has a username,
  // and the MSGR-20.6-DESKTOP Settings > Sounds checkbox, which cannot carry typed text and is stored only in this window's localStorage.
  const inputs = JSON.parse(await run(`JSON.stringify({ link: document.querySelector('.link-layout')?.querySelectorAll('input, textarea, select, [contenteditable], form').length ?? -1,
    page: [...document.querySelectorAll('input, textarea, select, [contenteditable], form')].map((e) => e.id + ':' + (e.type ?? e.tagName)),
    foldersHidden: document.getElementById('folders')?.hidden === true, onboardingHidden: document.getElementById('onboarding')?.hidden === true,
    usernameHidden: document.getElementById('username')?.hidden === true })`, 'input scan'));
  check('link screen has no text input of any kind',
    inputs.link === 0 && inputs.foldersHidden && inputs.onboardingHidden && inputs.usernameHidden && JSON.stringify(inputs.page) === JSON.stringify(['picker-filter:text', 'search-field:search',
      'chat-search-field:search', 'composer-field:textarea', 'onboarding-name:text', 'diagnostics-opt-in:checkbox', 'sounds-toggle:checkbox', 'folders-rename-name:text', 'folders-new-name:text',
      'username-input:text']), inputs);

  const limited = await freshStore();
  const linked = await freshStore();
  try {
    let answer = serverResponses.deviceLimit;
    const h = linkHarness({ store: limited.store, respond: (body) => respondWith(answer)(body) });
    const first = await h.flow.newCode();
    serveCapabilities(handlersWith(h.flow));
    await reload();
    const painted = await readLink("region.dataset.state === 'waiting'", 'link UI waiting');
    const scanned = parseLinkUri(first.uri);
    check('link UI paints the QR of the real ephemeral code (msgr://link URI)', painted.state === 'waiting' && painted.qrVisible
      && painted.text === 'Waiting for your phone' && painted.qr.startsWith('data:image/png') && scanned !== null
      && scanned.key.equals(h.keys[0].publicKey) && first.qr === qrRows(encodeQr(first.uri)),
    { state: painted.state, text: painted.text, uriShape: first.uri.replace(/=[A-Za-z0-9_-]+/g, '=<…>') });
    const renewed = await readLink(`region.dataset.state === 'waiting' && canvas.toDataURL() !== ${JSON.stringify(painted.qr)}`,
      'link UI after Show a new code', "document.getElementById('link-new-code').click();");
    const second = h.flow.status();
    check('link UI Show a new code replaces the painted code and discards the old one', renewed.qr !== painted.qr && renewed.qrVisible
      && second.uri !== first.uri && h.keys[0].discarded === true && h.channels[0].closed === true && h.keys.length === 2,
    { changed: renewed.qr !== painted.qr, oldDiscarded: h.keys[0].discarded, oldClosed: h.channels[0].closed });
    h.channels[1].deliver(phoneEnvelope(second).frame);
    const refusedAt = await h.flow.settled();
    const refused = await readLink("region.dataset.state === 'failed'", 'link UI device-limit refusal');
    check('link UI shows the 5-device refusal copy and no linked store remains', refusedAt.reason === 'device-limit'
      && refused.text === deviceLimitMessage && h.flow.context().state === 'unlinked' && h.puts.length === 1, { refused, puts: h.puts.length });
    answer = serverResponses.linked;

    const ok = linkHarness({ store: linked.store });
    const shown = await ok.flow.newCode();
    serveCapabilities(handlersWith(ok.flow));
    await reload();
    await readLink("region.dataset.state === 'waiting'", 'link UI waiting for the linking phone');
    const phone = phoneEnvelope(shown);
    ok.channels[0].deliver(phone.frame);
    await ok.flow.settled();
    const done = await readLink("region.dataset.state === 'ready-for-initial-sync'", 'link UI linked');
    const ctx = ok.flow.context();
    const seen = JSON.stringify(await run("window.msgr.invoke('link.status', {})", 'link.status after linking')) + JSON.stringify(done)
      + await run('document.documentElement.outerHTML', 'rendered DOM');
    const secrets = [ctx.identityKeyPair().toString('base64'), ctx.deviceAuth().password, phone.code, ctx.profileKey().toString('base64'), ctx.aci];
    check('link UI shows ready-for-initial-sync after a phone envelope links, with no secret in the renderer',
      done.text === 'Linked. Getting your chats ready.' && !done.qrVisible && ctx.state === 'ready-for-initial-sync'
      && secrets.every((s) => !seen.includes(s)), { state: done.state, text: done.text, leaked: secrets.filter((s) => seen.includes(s)).length });
  } finally {
    serveCapabilities(handlersWith(linkFlow()));
    await limited.cleanup(); await linked.cleanup();
  }
}

// MSGR-12.9-DESKTOP: Settings > Linked devices and the unlink wipe, MEASURED in the production window over the
// production IPC path. The probe build is unconfigured, so the production unlink service must stay idle (no
// authenticated socket); the measured case re-serves the production unlink boundary over a production unlink service
// whose wipe is the production wipeSequence + wipeDeviceState on a store the fixture phone linked, with the window
// reset step reloading every real BrowserWindow, and fakes only at the network edge (DELETE answers 204).
async function unlinkProbe() {
  const wc = BrowserWindow.getAllWindows()[0].webContents;
  const entry = wc.getURL();
  const run = (code, name) => within(wc.executeJavaScript(code), 10000, name);
  const loadedOnce = (contents, name) => within(new Promise((r) => contents.once('did-finish-load', r)), 20000, name);
  const reload = async () => { const loaded = loadedOnce(wc, 'reload did-finish-load'); wc.reload(); await loaded; };
  const readDevices = (want, name, act = '') => run(`new Promise((resolve) => {
    const region = document.getElementById('devices'), dialog = document.getElementById('unlink-dialog'), open = document.getElementById('unlink-open');
    const read = () => JSON.stringify({ state: region.dataset.state ?? '', dialogDisplay: getComputedStyle(dialog).display,
      dialogHeight: Math.round(dialog.getBoundingClientRect().height), openVisible: getComputedStyle(open).display !== 'none',
      status: document.getElementById('devices-status').textContent });
    const ok = () => ${want};
    new MutationObserver((_m, o) => { if (ok()) { o.disconnect(); resolve(read()); } }).observe(region, { attributes: true, subtree: true });
    ${act}
    if (ok()) resolve(read());
  })`, name).then(JSON.parse);
  const readLinkState = (want, name) => run(`new Promise((resolve) => {
    const region = document.getElementById('link'), canvas = document.getElementById('link-qr-code');
    const read = () => JSON.stringify({ state: region.dataset.state, qrVisible: !canvas.hidden, text: document.getElementById('link-status').textContent });
    const ok = () => region.dataset.state === ${JSON.stringify(want)};
    new MutationObserver((_m, o) => { if (ok()) { o.disconnect(); resolve(read()); } }).observe(region, { attributes: true });
    if (ok()) resolve(read());
  })`, name).then(JSON.parse);

  const prod = unlinkService().state();
  check('unlink: production unlink service stays idle (no authenticated socket) in an unconfigured build',
    prod === 'unlinked' && server.state === 'unconfigured' && linkFlow().context().state === 'unlinked', { prod, server: server.state });

  const s = await freshStore();
  const extra = new BrowserWindow({ show: false, webPreferences: windowPreferences() });
  try {
    const h = linkHarness({ store: s.store });
    const shown = await h.flow.newCode();
    const phone = phoneEnvelope(shown);
    h.channels[0].deliver(phone.frame); await h.flow.settled();
    const ctx = h.flow.context();
    let current = h.flow, store = s.store, relinked = null;
    const deletes = [], marks = [];
    const wipe = wipeSequence({
      stopLink: () => { current.stop(); current = staticLinkFlow('connecting'); },
      closeStore: async () => { store.close(); },
      wipeState: (pending) => wipeDeviceState(s.dir, pending),
      resetWindows: () => { for (const win of BrowserWindow.getAllWindows()) void win.webContents.loadURL(entry); },
      relink: async () => {
        const opened = await openDeviceStore(s.dir, s.secret.store);
        if (!opened.ok) throw new Error(opened.reason);
        store = opened.store;
        relinked = controlledPorts({ native: spyNative().native, store, respond: respondWith(serverResponses.linked) });
        const flow = createLinkFlow(relinked.ports);
        await flow.newCode(); current = flow;
      },
    });
    const never = () => new Promise(() => {});
    const service = createUnlinkService({ context: () => current.context(), watch: () => ({ ended: never(), close: () => undefined }),
      probe: async () => 'linked',
      markUnlink: async (deviceId) => { marks.push({ deviceId, deletesBefore: deletes.length }); await recordUnlinkIntent(s.dir, deviceId); },
      deleteDevice: async (auth, deviceId) => { deletes.push({ username: auth.username, deviceId }); return 204; },
      wipe, delay: never });
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(() => current),
      ...unlinkBoundary({ context: () => current.context(), unlink: () => service, pendingRevocation: async () => false }) });
    await reload();
    const linked = await readDevices("region.dataset.state === 'linked'", 'Linked devices while linked');
    check('unlink UI lists this computer read-only and offers Unlink this computer, dialog closed',
      linked.state === 'linked' && linked.openVisible && linked.dialogDisplay === 'none' && linked.dialogHeight === 0, linked);
    const opened = await readDevices("getComputedStyle(dialog).display !== 'none'", 'confirm dialog opens', "open.click();");
    check('unlink UI opens the confirm dialog (measured: displayed with height)', opened.dialogDisplay === 'flex' && opened.dialogHeight > 0, opened);
    const before = await snapshotTree(s.dir);
    const cancelled = await readDevices("getComputedStyle(dialog).display === 'none'", 'Cancel closes the dialog',
      "document.getElementById('unlink-cancel').click();");
    check('unlink UI Cancel closes the dialog and preserves the link and every stored byte', cancelled.dialogDisplay === 'none'
      && current.context().state === 'ready-for-initial-sync' && deletes.length === 0 && isDeepStrictEqual(await snapshotTree(s.dir), before),
    { dialog: cancelled.dialogDisplay, state: current.context().state, deletes: deletes.length });

    await within(extra.loadURL(`${entry}#account-state`), 20000, 'second window load');
    const reloads = [loadedOnce(wc, 'production window reloaded by the wipe'), loadedOnce(extra.webContents, 'second window reloaded by the wipe')];
    await readDevices("getComputedStyle(dialog).display !== 'none'", 'dialog reopened', "open.click();");
    await run("document.getElementById('unlink-confirm').click(); 'clicked'", 'confirm unlink');
    await Promise.all(reloads);
    await service.settled();
    const back = await readLinkState('waiting', 'link screen after the wipe');
    const storeLeft = (await filesUnder(join(s.dir, storeDirName))).map((f) => f.path.slice(s.dir.length + 1).split('\\').join('/'));
    const secrets = [ctx.deviceAuth().password, ctx.identityKeyPair().toString('base64'), ctx.profileKey().toString('base64'), ctx.aci, phone.code];
    const leaks = (await scanForSecrets(s.dir, secrets)).length;
    check('unlink UI Confirm revokes this device, wipes the store and returns every window to the link screen with a fresh code',
      deletes.length === 1 && deletes[0].username === `${ctx.aci}.${ctx.deviceId}` && service.state() === 'wiped'
      && marks.length === 1 && marks[0].deviceId === ctx.deviceId && marks[0].deletesBefore === 0
      && back.state === 'waiting' && back.qrVisible && wc.getURL() === entry && extra.webContents.getURL() === entry
      && relinked?.channels.length === 1 && current.status().uri !== shown.uri && current.context().state === 'unlinked'
      && storeLeft.every((p) => p === `${storeDirName}/key.wrapped`) && leaks === 0,
    { deletes: deletes.length, markedBeforeDelete: marks.length === 1 && marks[0].deletesBefore === 0, state: back.state, qrVisible: back.qrVisible, windowsAtEntry: [wc.getURL() === entry, extra.webContents.getURL() === entry],
      storeLeft: storeLeft.length, leaks });
  } finally {
    extra.destroy();
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow) });
    await s.cleanup();
  }
}

// MSGR-12.10-DESKTOP: the linked-state footer and the launch idle warning, MEASURED in the production window over the
// production IPC path: the production idle boundary over the production idle expiry with an injected clock (last use at
// T0, an in-memory record), each case a fresh window load (= a launch).
async function idleProbe() {
  const wc = BrowserWindow.getAllWindows()[0].webContents;
  const run = (code, name) => within(wc.executeJavaScript(code), 10000, name);
  const loadedOnce = (contents, name) => within(new Promise((r) => contents.once('did-finish-load', r)), 20000, name);
  const reload = async () => { const loaded = loadedOnce(wc, 'reload did-finish-load'); wc.reload(); await loaded; };
  const readFooter = (name) => run(`new Promise((resolve) => {
    const footer = document.getElementById('idle-footer'), banner = document.getElementById('idle-banner');
    const read = () => JSON.stringify({ state: footer.dataset.state ?? '', warn: footer.dataset.warn ?? '', text: document.getElementById('idle-footer-text').textContent,
      footerDisplay: getComputedStyle(footer).display, footerHeight: Math.round(footer.getBoundingClientRect().height), footerBackground: getComputedStyle(footer).backgroundColor,
      bannerDisplay: getComputedStyle(banner).display, bannerHeight: Math.round(banner.getBoundingClientRect().height) });
    const ok = () => (footer.dataset.state ?? '') !== '';
    new MutationObserver((_m, o) => { if (ok()) { o.disconnect(); resolve(read()); } }).observe(footer, { attributes: true });
    if (ok()) resolve(read());
  })`, name).then(JSON.parse);
  const T0 = Date.UTC(2026, 9, 1), day = 86400000;
  const clock = { wall: T0 };
  const idle = createIdleExpiry({ linked: () => true, read: () => ({ format: idleUseFormat, lastUseAt: T0, highWater: T0 }), write: async () => {},
    now: () => clock.wall, monotonic: () => 0, expire: async () => {} });
  try {
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow), ...idleBoundary(() => idle) });
    clock.wall = T0 + 38 * day - 60000;
    await reload();
    const before = await readFooter('footer before day 38');
    check('idle UI shows the normal footer before day 38 (measured: displayed, no warning, no launch banner)', before.state === 'ok'
      && before.warn === '' && before.text === 'Linked to your phone. This computer unlinks after 45 days without use.'
      && before.footerDisplay === 'flex' && before.footerHeight > 0 && before.bannerDisplay === 'none' && before.bannerHeight === 0, before);
    clock.wall = T0 + 38 * day;
    await reload();
    const after = await readFooter('footer at day 38');
    check('idle UI at day 38 shows the warning footer and the launch banner (measured: warn background, banner displayed with height)',
      after.state === 'warning' && after.warn === 'true' && /unlinks in 7 days/.test(after.text) && after.footerDisplay === 'flex'
      && after.footerBackground !== before.footerBackground && after.bannerDisplay === 'flex' && after.bannerHeight > 0, after);
  } finally {
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow) });
  }
}

async function main() {
  try { report.sourceDigest = await launchDigest(); await probe(); await storeProbe(); await linkProbe(); await unlinkProbe(); await idleProbe();
    await onboardingProbe({ check, within, wc: BrowserWindow.getAllWindows()[0].webContents });
    await linkPreviewProbe({ check, within, wc: BrowserWindow.getAllWindows()[0].webContents });
    await mediaProbe({ check, within }); } catch (error) { check('probe harness completed', false, String(error?.message ?? error)); }
  await rm(userData, { recursive: true, force: true }).catch(() => undefined);
  const failed = report.checks.length === 0 || report.checks.some((c) => !c.pass);
  report.finishedAt = new Date().toISOString(); report.result = failed ? 'fail' : 'pass';
  await mkdir(reportsDir, { recursive: true });
  const out = new URL(reportName(process.platform, process.arch), reportsDir);
  await writeFile(out, redact(JSON.stringify(report, null, 2) + '\n'));
  await rm(probeProfile, { recursive: true, force: true }).catch(() => {});
  for (const c of report.checks) console.log(`${c.pass ? 'ok' : 'FAIL'} - ${c.name}`);
  console.log(`probe ${report.result}: ${report.checks.filter((c) => c.pass).length}/${report.checks.length} -> ${out.pathname}`);
  app.exit(failed ? 1 : 0);
}
// Not a top-level await on main(): the entry module must finish evaluating so Electron can emit 'ready'.
main().catch((error) => { console.error('probe crashed:', error); app.exit(1); });
