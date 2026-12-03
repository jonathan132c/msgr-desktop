// Controlled two-peer media proof (MSGR-15.9-DESKTOP AC1): `npm run call:media` runs `electron test/call-media/launcher.mjs`.
// Two linked desktops (Alice, Bob), both phones registered but offline, each with:
//   PRODUCTION: a renderer window loading the bundled index.html (call.js, the sandboxed preload, windowPreferences(), the
//     navigation/window-open/request policies), every IPC request through dispatchCapability() into callBoundary(), the
//     permission handlers through callMediaPermission() over the call's own micWanted signal, and the main-process call
//     path the harness composes (call.ts, call-native.ts libsignal sealing, call-ports.ts, call-media.ts, delivery.ts);
//   REAL: Chromium WebRTC in each renderer (relay-only RTCPeerConnection, DTLS-SRTP, Opus), the capture device being
//     Chromium's file-backed fake microphone playing a 1000 Hz tone (an unattended run cannot use a physical mic) from a
//     file the SANDBOXED audio service can read (evidence.mjs toneDirectory), and each received track playing through the
//     region's <audio> sink in a window whose audio output is muted: received audio is measured at a synthetic analyser
//     sink (an AudioContext with no output device), never a hardware output;
//   FAKES: msgr-server (fixtures/call/harness.mjs fakeRelay: keys, sealed PUT /v1/messages, the socket, GET
//     /v1/calling/turn) and coturn (fixtures/call/turn-server.mjs, a local RFC 8656 UDP relay with long-term credentials).
// The call is placed, answered and ended by clicking the production call UI. Test-only observation (never shipped): a
// main-world wrapper records each RTCPeerConnection call.js builds so getStats() can be read, and an AnalyserNode reads the
// sink's stream. Every wait is bounded and named on the effect's own signal. Writes the retained report
// test/call-media/reports/<platform>-<arch>.json (no address, credential, SDP or path); exit 1 on any failure. A run whose
// host cannot capture audio at all (the preflight) is retained under attempts/ with result `incomplete`: incomplete device
// evidence, never a failed criterion. The Call control's visibility at the window size is checked before that preflight,
// so every run, complete or not, records it.
import { app, BrowserWindow, ipcMain, session, systemPreferences } from 'electron';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callBoundary } from '../../dist/main/call-boundary.js';
import { callMediaCheck, callMediaPermission, capabilities, dispatchCapability, mayNavigate, mayRequest, windowOpenAction, windowPreferences } from '../../dist/main/security.js';
import { aliceAci, bobAci, callPeer, fakeRelay, sends } from '../fixtures/call/harness.mjs';
import { startTurnServer } from '../fixtures/call/turn-server.mjs';
import { analyserSink, attemptsDir, hostSpecific, mediaDigest, minPackets, reportName, reportsDir, requiredChecks, ticket, toneDirectory, toneHz, windowSize } from './evidence.mjs';

app.enableSandbox();
/** The opaque chat-list row ref the proof selects in Alice's window (call.place's one field). */
const callRef = 'c4'.repeat(16);
// The capture device: Chromium's fake device fed from a generated 48 kHz mono WAV of a steady tone (looped), written where
// the sandboxed audio service may read it (inside the running app bundle on macOS; see toneDirectory).
const scratch = mkdtempSync(join(tmpdir(), 'msgr-call-media-'));
const toneDir = mkdtempSync(join(toneDirectory(process.platform, process.execPath, scratch), 'msgr-call-media-tone-'));
function toneWav(hz, rate = 48000, seconds = 4) {
  const n = rate * seconds, data = Buffer.alloc(n * 2), head = Buffer.alloc(44);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 12000), i * 2);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
const tone = join(toneDir, 'tone.wav');
writeFileSync(tone, toneWav(toneHz));
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', tone);app.setPath('userData', join(scratch, 'user-data'));
// The relay listens on loopback, which Chromium's ICE ignores unless told otherwise. Not this host's LAN address: macOS
// Local Network privacy silently drops the network service's UDP to a LAN address (an Electron run from a terminal
// gathered no candidate and the relay saw no request at all), so a LAN-bound relay proves the host's privacy setting,
// not the call path.
app.commandLine.appendSwitch('allow-loopback-in-peer-connection');

const entrypoint = pathToFileURL(fileURLToPath(new URL('../../dist/renderer/index.html', import.meta.url))).href;
const rendererRoot = new URL('./', entrypoint).href;
const preload = fileURLToPath(new URL('../../dist/preload/preload.cjs', import.meta.url));
const report = { ticket, platform: process.platform, arch: process.arch, osVersion: process.getSystemVersion(), electron: process.versions.electron,
  capture: 'chromium fake audio capture device (file-backed tone)', output: analyserSink, relay: 'local TURN relay fixture (RFC 8656, UDP)',
  signaling: 'fake msgr-server, phones offline', sourceDigest: null, hostCapture: null, result: 'fail', checks: [] };
const check = (name, pass, observed) => { report.checks.push({ name, pass: pass === true, observed }); };
const within = (promise, ms, name) => Promise.race([promise,
  new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms).unref())]);
/** Re-reads `probe` until it yields a truthy value: the effect's own signal, bounded and named; never a fixed sleep. */
/** On timeout the error names `where` (call states and request routes only: no SDP, credential, address or path). */
let where = () => '';
async function until(name, probe, ms = 30000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${name} (${await where()})`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// Test-only observation in the page's main world (where call.js runs): records every peer call.js constructs, the
// config it passed and every candidate it applied. Adds one global the production page never has.
const instrument = `(() => {
  const Native = window.RTCPeerConnection, seen = { peers: [], added: [], tracks: [] };
  function Observed(config) {
    const pc = new Native(config), add = pc.addIceCandidate.bind(pc);
    pc.addIceCandidate = (c) => { seen.added.push(String(c && c.candidate)); return add(c); };
    seen.peers.push({ pc, config: JSON.parse(JSON.stringify(config)) });
    return pc;
  }
  Observed.prototype = Native.prototype;
  window.RTCPeerConnection = Observed;
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  seen.capture = [];
  navigator.mediaDevices.getUserMedia = (c) => { const i = seen.capture.push('asked') - 1;
    return gum(c).then((s) => { seen.capture[i] = 'granted'; return s; }, (e) => { seen.capture[i] = 'refused:' + (e && e.name); throw e; }); };
  window.__msgrMediaEvidence = seen;
  return true;
})()`;
const facts = `(async () => {
  const e = window.__msgrMediaEvidence, entry = e.peers[e.peers.length - 1];
  if (!entry) return null;
  const pc = entry.pc, stats = [...(await pc.getStats()).values()], byId = new Map(stats.map((s) => [s.id, s]));
  const transport = stats.find((s) => s.type === 'transport'), pair = transport && byId.get(transport.selectedCandidatePairId);
  const local = pair && byId.get(pair.localCandidateId), remote = pair && byId.get(pair.remoteCandidateId);
  const inbound = stats.find((s) => s.type === 'inbound-rtp' && s.kind === 'audio'), outbound = stats.find((s) => s.type === 'outbound-rtp' && s.kind === 'audio');
  const codec = inbound && byId.get(inbound.codecId), sink = document.getElementById('call-audio');
  const typ = (line) => (/ typ (\\w+)/.exec(line) || [])[1] || 'none';
  e.tracks = pc.getSenders().map((s) => s.track).filter(Boolean);
  const local0 = pc.localDescription ? pc.localDescription.sdp : '';
  return {
    peers: e.peers.length, policy: entry.config.iceTransportPolicy, urls: entry.config.iceServers.flatMap((s) => s.urls),
    connectionState: pc.connectionState, dtlsState: transport ? transport.dtlsState : null,
    srtpCipher: transport && transport.srtpCipher || null, dtlsCipher: transport && transport.dtlsCipher || null,
    localType: local ? local.candidateType : null, relayProtocol: local ? local.relayProtocol || null : null, remoteType: remote ? remote.candidateType : null,
    gathered: [...new Set(stats.filter((s) => s.type === 'local-candidate').map((s) => s.candidateType))],
    remoteSeen: [...new Set(stats.filter((s) => s.type === 'remote-candidate').map((s) => s.candidateType))],
    remoteSdp: (pc.remoteDescription ? pc.remoteDescription.sdp : '').split(/\\r?\\n/).filter((l) => l.startsWith('a=candidate:')).map(typ),
    applied: e.added.map(typ),
    packetsReceived: inbound ? inbound.packetsReceived : 0, totalAudioEnergy: inbound ? inbound.totalAudioEnergy || 0 : 0,
    packetsSent: outbound ? outbound.packetsSent : 0, codec: codec ? codec.mimeType : null,
    senders: pc.getSenders().map((s) => s.track ? s.track.kind : null), receivers: pc.getReceivers().map((r) => r.track.kind),
    sinkLive: !!sink.srcObject && sink.srcObject.getAudioTracks().some((t) => t.readyState === 'live') && sink.srcObject.getVideoTracks().length === 0,
    sinkPlaying: !!sink.srcObject && !sink.paused && sink.currentTime > 0,
    secrets: { fingerprint: (/a=fingerprint:\\S+ (\\S+)/.exec(local0) || [])[1] || null, icePwd: (/a=ice-pwd:(\\S+)/.exec(local0) || [])[1] || null },
  };
})()`;
// A stream through an AnalyserNode in a context with NO output device (sinkId { type: 'none' }: the synthetic sink the
// report's `output` names): the strongest bin over ~2 s (the sampling interval is the analyser's frame cadence, not an
// assertion clock; the verdict is the measured spectrum).
const spectrum = (stream) => `(async (stream) => {
  if (!stream) return null;
  const ctx = new AudioContext({ sinkId: { type: 'none' } }); await ctx.resume();
  const an = ctx.createAnalyser(); an.fftSize = 8192; ctx.createMediaStreamSource(stream).connect(an);
  const bins = new Float32Array(an.frequencyBinCount), width = ctx.sampleRate / an.fftSize;
  let best = { hz: 0, db: -Infinity };
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 100));
    an.getFloatFrequencyData(bins);
    let k = 1; for (let j = 2; j < bins.length; j++) if (bins[j] > bins[k]) k = j;
    if (bins[k] > best.db) best = { hz: k * width, db: bins[k] };
  }
  const synthetic = ctx.sinkId !== '' && typeof ctx.sinkId === 'object' && ctx.sinkId.type === 'none';
  await ctx.close();
  return { hz: Math.round(best.hz), db: Number.isFinite(best.db) ? Math.round(best.db) : -999, binHz: width, synthetic };
})(${stream})`;
const hear = spectrum("document.getElementById('call-audio').srcObject");
const heardTone = (h) => !!h && h.synthetic === true && Math.abs(h.hz - toneHz) <= 3 * h.binHz && h.db > -70;
const diag = `(async () => {
  const e = window.__msgrMediaEvidence, entry = e && e.peers[e.peers.length - 1];
  if (!entry) return { peers: 0 };
  const pc = entry.pc, stats = [...(await pc.getStats()).values()], typ = (line) => (/ typ (\\w+)/.exec(line) || [])[1] || 'none';
  return { peers: e.peers.length, signaling: pc.signalingState, ice: pc.iceConnectionState, gathering: pc.iceGatheringState, connection: pc.connectionState,
    local: !!pc.localDescription, remote: !!pc.remoteDescription, applied: e.added.map(typ),
    gathered: stats.filter((s) => s.type === 'local-candidate').map((s) => s.candidateType),
    remoteSeen: stats.filter((s) => s.type === 'remote-candidate').map((s) => s.candidateType),
    pairs: stats.filter((s) => s.type === 'candidate-pair').map((s) => s.state) };
})()`;
const after = `(() => {
  const e = window.__msgrMediaEvidence, entry = e.peers[e.peers.length - 1], sink = document.getElementById('call-audio');
  return { closed: !!entry && entry.pc.signalingState === 'closed', tracksStopped: e.tracks.length > 0 && e.tracks.every((t) => t.readyState === 'ended'),
    sinkCleared: sink.srcObject === null };
})()`;
const region = `(() => { const r = document.getElementById('call'); return { state: r.dataset.state || '', reason: r.dataset.reason || '' }; })()`;

// Host capture preflight (test-only, never the product path): one bare audio-only getUserMedia in a hidden window on its
// OWN session partition (its handlers grant only an audio media request; the production session's handlers are untouched)
// over a blank local page, with the same fake capture device. It separates "this host cannot capture at all" (incomplete
// evidence) from a product failure, and its stream is measured at the synthetic analyser sink: hearing the tone proves the
// sandboxed audio service read the tone file (an unreadable file leaves the fake device silent).
async function hostCapture() {
  const partition = session.fromPartition('msgr-call-media-preflight');
  partition.setPermissionRequestHandler((_c, permission, callback, details) => callback(permission === 'media' && JSON.stringify(details.mediaTypes ?? null) === '["audio"]'));
  partition.setPermissionCheckHandler((_c, permission, _o, details) => permission === 'media' && (details?.mediaType ?? 'audio') === 'audio');
  const page = join(scratch, 'preflight.html');
  writeFileSync(page, '<!doctype html><meta charset="utf-8"><title>capture preflight</title>');
  const win = new BrowserWindow({ show: false, webPreferences: { ...windowPreferences(), session: partition } });
  try {
    await within(win.loadURL(pathToFileURL(page).href), 20000, 'preflight window loaded');
    win.webContents.setAudioMuted(true);
    const capture = await within(win.webContents.executeJavaScript(`new Promise((resolve) => {
      const bound = setTimeout(() => resolve('timeout'), 10000);
      navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then((s) => { clearTimeout(bound); window.__msgrPreflight = s; resolve('granted'); },
        (e) => { clearTimeout(bound); resolve('refused:' + (e && e.name)); });
    })`), 15000, 'preflight capture settled');
    if (capture !== 'granted') return { capture, tone: null };
    const tone = await within(win.webContents.executeJavaScript(spectrum('window.__msgrPreflight')), 15000, 'preflight tone measured');
    await win.webContents.executeJavaScript('window.__msgrPreflight.getTracks().forEach((t) => t.stop()); true').catch(() => false);
    return { capture, tone };
  } finally { win.destroy(); }
}

async function run() {
  report.sourceDigest = await mediaDigest();
  const host = '127.0.0.1';
  const credential = { username: '1761703600:msgr-call-media', password: randomBytes(18).toString('base64url') };
  const turn = await startTurnServer({ host, ...credential });
  const relay = fakeRelay();
  const uris = [`turn:${host}:${turn.port}?transport=udp`, `turns:${host}:${turn.port}?transport=tcp`];
  relay.state.credential = { ...credential, uris, ttl: 3600 };
  const peers = [await callPeer(relay, aliceAci, { label: 'alice', renderer: () => null }), await callPeer(relay, bobAci, { label: 'bob', renderer: () => null })];
  const [alice, bob] = peers;
  const byContents = new Map(), permissions = [], probes = [];
  try {
    for (const channel of Object.keys(capabilities)) {
      ipcMain.handle(channel, (event, payload) => dispatchCapability(byContents.get(event.sender.id)?.handlers ?? {},
        { senderUrl: event.senderFrame?.url ?? '', entrypoint, channel, payload }));
    }
    const peerOf = (contents) => (contents ? byContents.get(contents.id) : undefined);
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const peer = peerOf(contents), wanted = peer ? peer.bridge.port.active() : false;
      const granted = callMediaPermission(permission, details, entrypoint, wanted);
      permissions.push({ peer: peer?.label ?? 'none', permission, mediaTypes: details.mediaTypes ?? null, wanted, granted });
      callback(granted);
    });
    session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
      const peer = peerOf(contents);
      const granted = callMediaCheck(permission, details, entrypoint, peer ? peer.bridge.port.active() : false);
      probes.push({ peer: peer?.label ?? 'none', permission, mediaType: details?.mediaType ?? null,
        entrypointUrl: details?.requestingUrl === entrypoint, granted });
      return granted;
    });
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayRequest(details.url, rendererRoot) }));
    const windows = [];
    for (const [i, peer] of peers.entries()) {
      const label = i === 0 ? 'alice' : 'bob';
      // windowSize: the details column (and its Call control) is laid out at this width; each window's audio is muted.
      const win = new BrowserWindow({ ...windowSize, x: 40 + i * 80, y: 40 + i * 40, useContentSize: true, title: `MSGR call media proof: ${label}`,
        webPreferences: { ...windowPreferences(), preload } });
      win.webContents.setAudioMuted(true);
      win.webContents.setWindowOpenHandler(() => windowOpenAction());
      win.webContents.on('will-navigate', (event, target) => { if (!mayNavigate(target, entrypoint)) event.preventDefault(); });
      // The production call boundary; who the selected chat row names is a stub of call-peer.ts here (its production resolver
      // and display fallback are test/call-peer.test.mjs): the one direct row the page is given calls the other peer.
      const other = i === 0 ? bobAci : aliceAci;
      const peerView = { resolve: (ref) => (ref === callRef ? other : null), identity: (aci) => (aci === other ? { name: i === 0 ? 'Bob' : 'Alice', avatar: null } : null),
        revision: (aci) => (aci ? 1 : 0), revealAllowed: () => true };
      byContents.set(win.webContents.id, { label, bridge: peer.bridge, handlers: callBoundary(() => peer.session, () => peer.bridge, () => peerView) });
      await within(win.loadURL(entrypoint), 20000, `${label} window loaded the entrypoint`);
      windows.push(win);
    }
    const js = (win, code, name, ms = 15000) => within(win.webContents.executeJavaScript(code), ms, name);
    // Where a control is, as laid out at the window size (no scrolling): its box, whether it lies wholly inside the viewport,
    // and whether a click at its centre would land on it (nothing covers it).
    const locate = (id) => `(() => { const e = document.getElementById(${JSON.stringify(id)}); if (!e) return null;
      const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, at = document.elementFromPoint(x, y);
      return { x: Math.round(x), y: Math.round(y), width: Math.round(r.width), height: Math.round(r.height),
        inViewport: r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
        hit: at !== null && (at === e || e.contains(at)), viewport: { width: innerWidth, height: innerHeight } }; })()`;
    // call.js acts on TRUSTED clicks only, so the proof clicks like a user: real input events at the control's centre.
    const press = async (win, id, name) => {
      const box = await js(win, locate(id), name);
      if (!box || !box.inViewport || !box.hit) throw new Error(`${name}: #${id} is not visible at the window size`);
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    };
    const [aw, bw] = windows;
    where = async () => JSON.stringify({ alice: alice.session.status(), bob: bob.session.status(),
      tasks: { alice: alice.bridge.task().task, bob: bob.bridge.task().task },
      regions: { alice: await js(aw, region, 'alice region').catch(() => null), bob: await js(bw, region, 'bob region').catch(() => null) },
      capture: { alice: await js(aw, 'window.__msgrMediaEvidence.capture', 'alice capture').catch(() => null),
        bob: await js(bw, 'window.__msgrMediaEvidence.capture', 'bob capture').catch(() => null) },
      // Diagnostic only, read after a failure: how many audio inputs the page sees (its own permission checks, made after
      // the call stopped asking, are refused and show in `probes`).
      // Diagnostic only: each media peer's ICE / DTLS progress (states, candidate types and counts; no SDP or credential).
      media: { alice: await js(aw, diag, 'alice media').catch(() => null), bob: await js(bw, diag, 'bob media').catch(() => null) },
      relayStats: turn.stats(),
      inputs: await js(aw,"navigator.mediaDevices.enumerateDevices().then((d) => d.filter((x) => x.kind === 'audioinput').length)", 'alice inputs', 5000).catch(() => null),
      probes: probes.slice(-6), tcc: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('microphone') : null,
      permissions: permissions.map(({ peer, permission, mediaTypes, wanted, granted }) => ({ peer, permission, mediaTypes, wanted, granted })),
      routes: relay.requests.items.map((r) => `${r.method} ${r.path.replace(/[0-9a-f-]{36}/, ':aci')}`) });
    const bridged = await Promise.all(windows.map((w) => js(w, "typeof window.msgr === 'object' && typeof window.msgr.invoke === 'function' && typeof require === 'undefined'", 'bridge surface')));
    check('canary: two production renderer windows loaded the bundled entrypoint with the production preload',
      windows.every((w) => w.webContents.getURL() === entrypoint) && bridged.every((b) => b === true), { windows: windows.length, bridged });
    for (const w of windows) await js(w, instrument, 'instrument the page');
    await until('both call regions render idle', async () => (await js(aw, region, 'alice region')).state === 'idle' && (await js(bw, region, 'bob region')).state === 'idle');

    // Place through the production UI (Alice's selected direct chat, Call in the details column); Bob answers with Answer.
    // No chat list is composed here, so the one direct row (an opaque ref, as chats.js renders it: role option) is given to
    // the page and clicked, so ui.js selects it (the workspace's data-selected shows the details column) as a user's click would.
    await js(aw, `(() => { document.body.dataset.view = 'workspace'; const rows = document.getElementById('chat-rows'); const row = document.createElement('div');
      row.setAttribute('role', 'option'); row.dataset.kind = 'direct'; row.dataset.ref = ${JSON.stringify(callRef)}; row.dataset.title = 'Bob';
      row.setAttribute('aria-selected', 'false'); rows.append(row); row.click(); return true; })()`, 'select the direct chat');
    await until('Call offered', async () => js(aw, "!document.getElementById('call-start').hidden", 'call start'));
    // Driven UI check, before the capture preflight so every run records it: the Call control is laid out inside the
    // viewport at the launcher's window size and a click at its centre lands on it.
    const placeBox = await js(aw, locate('call-place'), 'locate Call');
    check('the Call control (#call-place) is visible and hit-testable at the launcher window size',
      !!placeBox && placeBox.inViewport && placeBox.hit && placeBox.width >= 44 && placeBox.height >= 44
        && placeBox.viewport.width === windowSize.width && placeBox.viewport.height === windowSize.height,
      placeBox && { width: placeBox.width, height: placeBox.height, inViewport: placeBox.inViewport, hit: placeBox.hit, viewport: placeBox.viewport });
    // Host capture preflight (outside the product path): a host that cannot capture at all ends the run INCOMPLETE.
    const preflight = await hostCapture();
    report.hostCapture = preflight.capture;
    if (preflight.capture !== 'granted') {
      throw new Error(`host audio capture unavailable: a bare audio-only getUserMedia outside the product path ended '${preflight.capture}'; `
        + 'run on a desktop host whose audio capture works');
    }
    check('capture: the sandboxed audio service read the file-backed test tone (the preflight stream carries it)', heardTone(preflight.tone),
      { toneHz, heard: preflight.tone && { hz: preflight.tone.hz, db: preflight.tone.db, synthetic: preflight.tone.synthetic } });
    await press(aw, 'call-place', 'click Call');
    await until('bob rings', async () => (await js(bw, region, 'bob region')).state === 'ringing');
    await press(bw, 'call-accept', 'click Answer');
    await until('both in-call', async () => alice.session.status().state === 'in-call' && bob.session.status().state === 'in-call'
      && (await js(aw, region, 'alice region')).state === 'in-call' && (await js(bw, region, 'bob region')).state === 'in-call');
    check('both phones are offline: neither phone device ever connected',
      [aliceAci, bobAci].every((aci) => relay.accounts.get(aci).devices.get(1).socket === null && relay.accounts.get(aci).devices.get(1).mailbox.size > 0),
      { phoneMailboxes: [aliceAci, bobAci].map((aci) => relay.accounts.get(aci).devices.get(1).mailbox.size) });
    check('caller places and callee answers through the production call UI, both reach in-call', true,
      { alice: alice.session.status().state, bob: bob.session.status().state });

    // Voice: wait until each receiver has decoded enough Opus with energy and is playing it.
    const flowing = async (w, name) => until(name, async () => {
      const f = await js(w, facts, name);
      return f && f.packetsReceived >= minPackets && f.totalAudioEnergy > 0 && f.sinkPlaying ? f : null;
    }, 30000);
    const [af, bf] = [await flowing(aw, 'alice receives voice'), await flowing(bw, 'bob receives voice')];
    const sides = { alice: af, bob: bf };
    const each = (fn) => Object.values(sides).every(fn);
    const pick = (fn) => Object.fromEntries(Object.entries(sides).map(([k, f]) => [k, fn(f)]));
    const media = permissions.filter((p) => p.permission === 'media');
    check('microphone: only audio-only media permission was requested, granted only while each call asked',
      permissions.length >= 2 && permissions.every((p) => p.permission === 'media' && p.wanted && p.granted && JSON.stringify(p.mediaTypes) === '["audio"]')
        && ['alice', 'bob'].every((l) => media.some((p) => p.peer === l)),
      permissions.map(({ peer, permission, mediaTypes, granted }) => ({ peer, permission, mediaTypes, granted })));
    check('audio only: each peer sends and receives exactly one audio track and no video',
      each((f) => JSON.stringify(f.senders) === '["audio"]' && JSON.stringify(f.receivers) === '["audio"]'), pick((f) => ({ senders: f.senders, receivers: f.receivers })));
    check('each media peer is built relay-only from exactly the TURN URIs the server returned',
      each((f) => f.peers === 1 && f.policy === 'relay' && JSON.stringify(f.urls) === JSON.stringify(uris)), pick((f) => ({ peers: f.peers, policy: f.policy, uris: f.urls.length })));
    const relayOnlyList = (list) => list.length > 0 && list.every((t) => t === 'relay');
    check('only relay candidates were gathered, signaled and applied on both sides',
      each((f) => relayOnlyList(f.gathered) && relayOnlyList(f.remoteSeen) && relayOnlyList([...f.remoteSdp, ...f.applied])),
      pick((f) => ({ gathered: f.gathered, remote: f.remoteSeen, remoteSdp: f.remoteSdp, applied: f.applied })));
    check('the selected ICE pair is relay to relay over UDP TURN on both sides',
      each((f) => f.localType === 'relay' && f.remoteType === 'relay' && f.relayProtocol === 'udp'), pick((f) => ({ local: f.localType, remote: f.remoteType, via: f.relayProtocol })));
    check('media is encrypted: DTLS connected with an SRTP cipher on both sides',
      each((f) => f.connectionState === 'connected' && f.dtlsState === 'connected' && typeof f.srtpCipher === 'string' && f.srtpCipher.length > 0),
      pick((f) => ({ connection: f.connectionState, dtls: f.dtlsState, srtpCipher: f.srtpCipher, dtlsCipher: f.dtlsCipher })));
    const allocs = turn.allocations(), carrying = allocs.filter((a) => a.out.srtp > 0 && a.in.srtp > 0);
    const stats = turn.stats();
    check('the relay authenticated every allocation with the long-term credential after an unauthenticated challenge',
      stats.challenged >= 2 && stats.refused === 0 && stats.allocated >= 2, { challenged: stats.challenged, refused: stats.refused, allocated: stats.allocated });
    // `denied` counts early ICE checks that arrived before the receiving side's CreatePermission landed (normal TURN
    // behavior, dropped by the relay); permitted-only relaying itself is pinned by test/call-relay.test.mjs.
    check('the relay carried DTLS and SRTP in both directions, and nothing it relayed was unclassified',
      carrying.length >= 2 && carrying.every((a) => a.out.dtls > 0 && a.in.dtls > 0 && a.out.srtp >= minPackets && a.in.srtp >= minPackets && a.out.other === 0 && a.in.other === 0),
      { allocations: allocs.length, carrying: carrying.map((a) => ({ out: a.out, in: a.in })), denied: stats.denied });
    check('voice flows both ways: each receiver decodes Opus packets with non-zero audio energy',
      each((f) => f.codec === 'audio/opus' && f.packetsReceived >= minPackets && f.packetsSent >= minPackets && f.totalAudioEnergy > 0),
      pick((f) => ({ codec: f.codec, received: f.packetsReceived, sent: f.packetsSent, energy: Number(f.totalAudioEnergy.toFixed(4)) })));
    const heard = { alice: await js(aw, hear, 'alice hears', 20000), bob: await js(bw, hear, 'bob hears', 20000) };
    check('tone heard: each receiver\'s <audio> sink is playing and the sender\'s tone is measured at the synthetic analyser sink',
      each((f) => f.sinkLive && f.sinkPlaying) && Object.values(heard).every(heardTone),
      { toneHz, output: analyserSink, heard: Object.fromEntries(Object.entries(heard).map(([k, h]) => [k, h && { hz: h.hz, db: h.db, synthetic: h.synthetic }])),
        sinks: pick((f) => ({ live: f.sinkLive, playing: f.sinkPlaying })) });
    const transcript = relay.transcript.join('\n');
    const needles = [credential.password, credential.username, 'a=fingerprint', 'ice-pwd', 'candidate:', 'typ relay', ...Object.values(sides).flatMap((f) => [f.secrets.fingerprint, f.secrets.icePwd])];
    const envelopes = sends(relay).flatMap((b) => b.messages);
    check('signaling was sealed: every signal was a call envelope and the message relay saw no SDP, fingerprint, ICE password or TURN credential',
      envelopes.length >= 4 && envelopes.every((m) => m.type === 'call') && needles.every((n) => typeof n === 'string' && n.length > 0 && !transcript.includes(n)),
      { envelopes: envelopes.length, scanned: needles.length, leaked: needles.filter((n) => !n || transcript.includes(n)).length });

    // End through the production UI (Alice clicks End call).
    await press(aw, 'call-end', 'click End call');
    await until('both ended', async () => alice.session.status().state === 'ended' && bob.session.status().state === 'ended');
    const ended = { alice: alice.session.status().reason, bob: bob.session.status().reason };
    const regions = await until('both regions render ended', async () => {
      const r = { alice: await js(aw, region, 'alice region'), bob: await js(bw, region, 'bob region') };
      return r.alice.state === 'ended' && r.bob.state === 'ended' ? r : null;
    });
    check('End call ends both sides cleanly: hangup for the caller, peer-hangup for the callee',
      ended.alice === 'hangup' && ended.bob === 'peer-hangup' && regions.alice.reason === 'hangup' && regions.bob.reason === 'peer-hangup', { ended, regions });
    const closed = await until('both media peers stopped', async () => {
      const r = { alice: await js(aw, after, 'alice after'), bob: await js(bw, after, 'bob after') };
      return r.alice.closed && r.bob.closed && r.alice.tracksStopped && r.bob.tracksStopped && r.alice.sinkCleared && r.bob.sinkCleared ? r : null;
    });
    const withdrawn = peers.every((p) => !p.bridge.port.active()
      && !callMediaPermission('media', { mediaTypes: ['audio'], requestingUrl: entrypoint }, entrypoint, p.bridge.port.active()));
    check('after the end: both peers closed, every microphone track stopped, both sinks cleared, the mic permission withdrawn', withdrawn, { ...closed, withdrawn });
    const released = await until('relay allocations released', async () => (turn.allocations().filter((a) => a.out.srtp > 0).every((a) => a.released) ? turn.stats() : null), 15000)
      .catch(() => null);
    check('after the end: both relay allocations were released', released !== null, { live: turn.stats().live, released: turn.stats().released });
    for (const w of windows) w.destroy();
  } finally {
    for (const channel of Object.keys(capabilities)) ipcMain.removeHandler(channel);
    for (const p of peers) await p.cleanup();
    await turn.close();
  }
}

async function main() {
  let error = null;
  try { await within(run(), 180000, 'the whole media proof'); } catch (e) { error = e; }
  const names = report.checks.map((c) => c.name);
  const complete = error === null && JSON.stringify(names) === JSON.stringify(requiredChecks) && report.checks.every((c) => c.pass);
  // A host that cannot capture at all leaves the evidence INCOMPLETE (never a failed criterion); anything else is pass/fail.
  const hostless = report.hostCapture !== null && report.hostCapture !== 'granted' && report.checks.every((c) => c.pass);
  report.result = complete ? 'pass' : hostless ? 'incomplete' : 'fail';
  if (error) report.error = String(error.message ?? error);
  const text = JSON.stringify(report, null, 2) + '\n';
  if (hostSpecific.test(text)) { process.stderr.write('call media proof: the report named a host-specific value; not written\n'); app.exit(1); return; }
  // Only a passing run is a retained report the gate reads; a failing run is retained under attempts/ (ungated) so the
  // evidence stays named INCOMPLETE rather than being overwritten or mistaken for proof.
  const dir = report.result === 'pass' ? reportsDir : attemptsDir;
  await mkdir(dir, { recursive: true });
  await writeFile(new URL(reportName(report.platform, report.arch), dir), text);
  if (report.result === 'pass') await rm(new URL(reportName(report.platform, report.arch), attemptsDir), { force: true });
  for (const c of report.checks) process.stdout.write(`${c.pass ? 'PASS' : 'FAIL'} ${c.name}\n`);
  if (error) process.stdout.write(`ERROR ${report.error}\n`);
  process.stdout.write(`call media proof: ${report.result}\n`);
  rmSync(toneDir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
  app.exit(report.result === 'pass' ? 0 : 1);
}
app.on('window-all-closed', () => {});
void app.whenReady().then(main);
