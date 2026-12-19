// MSGR-15.10-DESKTOP (attended half): the video launcher's evidence rules (test/call-media/video-evidence.mjs), the retained report it
// wrote (test/call-media/reports/msgr-15-10-<os>-<arch>.json, re-derived here, never trusted), the AC-named package.json wrapper and the
// docs/manual-tests.md step. No Electron runs here: the launcher itself is `npm run call:video`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { checksFrom, command, reportPath, reportsDir, requiredChecks, ticket, verdict } from './call-media/video-evidence.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const stats = (over = {}) => ({ pair: 'relay-relay', dtls: 'connected', cipher: 'SRTP_AES128_CM_HMAC_SHA1_80', codec: 'audio/opus', packets: 40, ...over });
const rect = (x, y) => ({ x, y, width: 104, height: 139, right: x + 104, bottom: y + 139 });
const drag = () => ({ page: { width: 330, height: 248 }, start: rect(226, 109),
  stops: [['top-left', 0, 0], ['top-right', 226, 0], ['bottom-right', 226, 109], ['bottom-left', 0, 109], ['past-top-left', 0, 0], ['past-bottom-right', 226, 109]]
    .map(([name, x, y]) => ({ name, rect: rect(x, y) })),
  keys: { before: rect(226, 109), after: rect(210, 93), nudge: 16 } });
const good = () => {
  const m = {
    caller: stats(), callee: stats(),
    frames: { a: { width: 640, height: 480, frames: { before: 10, after: 40 } }, b: { width: 640, height: 480, frames: { before: 12, after: 50 } } },
    self: { live: true, drag: drag() },
    switch: { state: 'on', before: { deviceId: 'cam-1' }, after: { deviceId: 'cam-2' }, expected: 'cam-2', refChanged: true, peerFrames: { before: 5, after: 30 },
      tracks: [{ kind: 'audio', readyState: 'live', deviceId: 'default' }, { kind: 'video', readyState: 'ended', deviceId: 'cam-1' }, { kind: 'video', readyState: 'live', deviceId: 'cam-2' }] },
    denied: { camera: 'denied', call: 'in-call', videoTracks: 0, audioPackets: { before: 3, after: 30 } },
    locked: { camera: 'protected', call: 'in-call', videoTracks: [{ kind: 'video', readyState: 'ended', deviceId: 'cam-2' }], audioTracks: [{ kind: 'audio', readyState: 'live', deviceId: 'default' }],
      peerFrames: { before: 50, after: 50 }, audioPackets: { before: 10, after: 90 }, sinks: 0 },
    unlinked: { liveBefore: 2, destroyed: true, state: 'ended', reason: 'unlinked', sent: 0 },
  };
  return m;
};

test('MSGR-15.10 the required checks, in the ACs\' order, all pass on a good measurement', () => {
  assert.equal(requiredChecks.length, 7);
  assert.deepEqual(checksFrom(good()).map((c) => [c.name, c.pass]), requiredChecks.map((n) => [n, true]));
});

test('MSGR-15.10 each check fails on its own broken measurement (none is vacuous)', () => {
  const broken = [
    [0, (m) => { m.callee.pair = 'relay-host'; }], [0, (m) => { m.caller.cipher = 'none'; }], [0, (m) => { m.callee.codec = 'audio/PCMU'; }],
    [1, (m) => { m.frames.b.frames.after = 12; }], [1, (m) => { m.frames.a.width = 0; }], [1, (m) => { m.frames = null; }],
    [2, (m) => { m.self.live = false; }], [2, (m) => { m.self.drag.stops[1].rect = rect(300, 0); }], [2, (m) => { m.self.drag.stops[2].rect = rect(0, 0); m.self.drag.stops[1].rect = rect(0, 0); }],
    [2, (m) => { m.self.drag.keys.after = rect(226, 109); }],
    [3, (m) => { m.switch.tracks[1].readyState = 'live'; }], [3, (m) => { m.switch.tracks[0].readyState = 'ended'; }], [3, (m) => { m.switch.after.deviceId = 'cam-1'; }],
    [3, (m) => { m.switch.peerFrames.after = 5; }], [3, (m) => { m.switch.refChanged = false; }],
    [4, (m) => { m.denied.camera = 'unavailable'; }], [4, (m) => { m.denied.call = 'ended'; }], [4, (m) => { m.denied.audioPackets.after = 3; }],
    [5, (m) => { m.locked.videoTracks[0].readyState = 'live'; }], [5, (m) => { m.locked.peerFrames.after = 60; }], [5, (m) => { m.locked.audioPackets.after = 10; }],
    [5, (m) => { m.locked.sinks = 1; }], [5, (m) => { m.locked.audioTracks[0].readyState = 'ended'; }], [5, (m) => { m.locked.camera = 'off'; }],
    [6, (m) => { m.unlinked.destroyed = false; }], [6, (m) => { m.unlinked.sent = 1; }], [6, (m) => { m.unlinked.reason = 'hangup'; }], [6, (m) => { m.unlinked.liveBefore = 0; }],
  ];
  for (const [index, mutate] of broken) {
    const m = good(); mutate(m);
    assert.equal(checksFrom(m)[index].pass, false, `${index}: ${mutate}`);
  }
  assert.deepEqual(checksFrom({}).map((c) => c.pass), requiredChecks.map(() => false), 'no measurement is no pass');
});

test('MSGR-15.10 a run with no camera capture is INCOMPLETE evidence, never a failed criterion', () => {
  const failing = checksFrom({});
  assert.deepEqual(verdict({ capture: { available: false, missing: 'headless host' }, checks: failing }), { status: 'incomplete', missing: 'headless host' });
  assert.equal(verdict({ capture: undefined, checks: failing }).status, 'incomplete');
  assert.equal(verdict({ capture: { available: true }, checks: failing }).status, 'failed', 'with capture, a failed check fails');
  assert.equal(verdict({ capture: { available: true }, checks: checksFrom(good()) }).status, 'passed');
});

test('MSGR-15.10 the retained launcher report is this ticket\'s and is consistent with its own measurements', async () => {
  const pkg = JSON.parse(await read('package.json'));
  const names = (await readdir(reportsDir)).filter((n) => /^msgr-15-10-[a-z0-9]+-[a-z0-9]+\.json$/.test(n));
  assert.ok(names.length >= 1, 'at least one retained video launcher report');
  for (const name of names) {
    const r = JSON.parse(await readFile(new URL(name, reportsDir), 'utf8'));
    assert.equal(`test/call-media/reports/${name}`, reportPath(r.platform, r.arch));
    assert.deepEqual([r.ticket, r.command, r.electron], [ticket, command, pkg.devDependencies.electron], name);
    assert.deepEqual(r.requiredChecks, requiredChecks);
    assert.ok(['passed', 'failed', 'incomplete'].includes(r.status), name);
    if (r.status === 'incomplete') { assert.ok(r.missing, `${name}: an incomplete run names what was missing`); continue; }
    assert.deepEqual(r.checks.map((c) => c.name), requiredChecks);
    assert.deepEqual(r.checks.map((c) => c.pass), checksFrom(r.measurements).map((c) => c.pass), `${name}: every check re-derived from its measurements`);
    const judged = verdict({ capture: { available: true }, checks: checksFrom(r.measurements) }).status;
    assert.equal(r.status, judged === 'passed' && r.toneReadable === true ? 'passed' : 'failed', `${name}: status re-derived`);
  }
});

test('MSGR-15.10 the launcher wrapper and the docs/manual-tests.md step name the command, the report and what stays attended', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.scripts['call:video'], 'npm run build && electron test/call-media/video-launcher.mjs');
  const doc = await read('docs/manual-tests.md');
  const step = doc.slice(doc.indexOf('## MSGR-15.10-DESKTOP'));
  assert.match(step, /Status: \*\*PENDING/);
  assert.ok(step.includes('`npm run call:video`') && step.includes('test/call-media/reports/msgr-15-10-<os>-<arch>.json'));
  assert.ok(/incomplete/i.test(step), 'a headless or camera-less run is incomplete evidence');
});
