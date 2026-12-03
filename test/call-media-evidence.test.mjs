// Gate side of the MSGR-15.9-DESKTOP AC1 media evidence: `npm run check` cannot boot Electron, so it verifies the RETAINED
// per-OS reports `npm run call:media` wrote (test/call-media/launcher.mjs: two production renderer windows with real
// Chromium WebRTC between them through a local TURN relay, sealed signaling, phones offline). A report counts only if every
// required check ran and passed AND its source digest matches the media-path code being gated: change call.js, the call
// main-process path, the harness or the relay fixture without re-running the proof and this suite goes red. It also pins
// the launcher's readiness for an attended run: the tone file the sandboxed audio service can read, the window size at
// which the Call control is laid out (its driven check retained from a real run), the synthetic analyser sink the report
// names as its output, and the docs/manual-tests.md step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { analyserSink, attemptsDir, hostSpecific, mediaDigest, minPackets, reportName, reportsDir, repoRoot, requiredChecks, ticket, toneDirectory,
  toneHz, windowSize } from './call-media/evidence.mjs';

const pkg = JSON.parse(await readFile(new URL('package.json', repoRoot), 'utf8'));
const retained = async (dir) => Promise.all((await readdir(dir).catch(() => [])).filter((name) => name.endsWith('.json')).sort()
  .map(async (name) => ({ name, text: await readFile(new URL(name, dir), 'utf8') })));
const reports = await retained(reportsDir);
const attempts = await retained(attemptsDir);
const digest = await mediaDigest();
const launcher = await readFile(new URL('test/call-media/launcher.mjs', repoRoot), 'utf8');
const observed = (report, name) => report.checks.find((c) => c.name === name)?.observed;
const named = (prefix) => { const name = requiredChecks.find((c) => c.startsWith(prefix)); assert.ok(name, prefix); return name; };
const placeCheck = named('the Call control (#call-place) is visible');
const toneCheck = named('capture: the sandboxed audio service read');

// Device evidence that could not be produced stays INCOMPLETE, never passed and never silently absent: with no retained
// report this row is a named node:test TODO (reported as incomplete in the TAP output, not as a pass). A report that IS
// retained is verified in full below, so a stale, failing or leaky report still fails the gate.
test('at least one retained two-peer media report exists', reports.length > 0 ? {} : {
  todo: 'INCOMPLETE device evidence (MSGR-15.9-DESKTOP AC1 mic/speakers): no report under test/call-media/reports/; run `npm run call:media` on a desktop host whose audio capture works' }, () => {
  assert.ok(reports.length > 0, 'no report under test/call-media/reports/: run `npm run call:media` on a desktop host');
});
test('a failing or incomplete media run is retained under attempts/, which the gate never reads as proof', () => {
  assert.notEqual(attemptsDir.href, reportsDir.href);
  assert.match(launcher, /const dir = report\.result === 'pass' \? reportsDir : attemptsDir;/);
  for (const { name, text } of attempts) assert.notEqual(JSON.parse(text).result, 'pass', `${name}: a passing run belongs under reports/`);
});
test('a host that cannot capture audio at all is recorded as incomplete evidence, not a failed criterion', () => {
  assert.match(launcher, /session\.fromPartition\('msgr-call-media-preflight'\)/);
  assert.match(launcher, /report\.result = complete \? 'pass' : hostless \? 'incomplete' : 'fail';/);
  assert.match(launcher, /const hostless = report\.hostCapture !== null && report\.hostCapture !== 'granted' && report\.checks\.every\(\(c\) => c\.pass\);/);
});
test('npm run call:media runs the launcher in the pinned Electron after a build', () => {
  assert.equal(pkg.scripts['call:media'], 'npm run build && electron test/call-media/launcher.mjs');
});

// The fake capture device's file is read by Chromium's SANDBOXED audio service. Its macOS seatbelt profile reads the
// outer app bundle but not $TMPDIR (a tone in os.tmpdir() logged "Failed to read ... as input to the fake device").
test('the test tone is written where the sandboxed audio service can read it (macOS: inside the running app bundle)', () => {
  const exec = '/opt/x/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron';
  assert.equal(toneDirectory('darwin', exec, '/var/folders/zz/T/msgr-call-media-1'), '/opt/x/node_modules/electron/dist/Electron.app/Contents/Resources');
  assert.equal(toneDirectory('linux', '/opt/electron/electron', '/tmp/msgr-call-media-1'), '/tmp/msgr-call-media-1');
  assert.throws(() => toneDirectory('darwin', '/usr/local/bin/electron', '/tmp/s'), /not inside an app bundle/);
  assert.match(launcher, /const toneDir = mkdtempSync\(join\(toneDirectory\(process\.platform, process\.execPath, scratch\), 'msgr-call-media-tone-'\)\);/);
  assert.match(launcher, /const tone = join\(toneDir, 'tone\.wav'\);/);
  assert.match(launcher, /app\.commandLine\.appendSwitch\('use-file-for-fake-audio-capture', tone\)/);
  assert.match(launcher, /rmSync\(toneDir, \{ recursive: true, force: true \}\);/);
  assert.doesNotMatch(launcher, /no-sandbox|disable-features=AudioServiceSandbox|AudioServiceSandbox/, 'the audio service stays sandboxed');
});
test('the launcher window is wide enough for the details column, so the Call control is laid out at its size', async () => {
  const css = await readFile(new URL('src/renderer/workspace.css', repoRoot), 'utf8');
  const ui = await readFile(new URL('src/renderer/ui.js', repoRoot), 'utf8');
  assert.match(css, /@media \(max-width: 899\.98px\) \{\n\s*\.details \{ position: absolute;/, 'below 900 px the details column is a slide-over');
  assert.match(ui, /window\.matchMedia\('\(min-width: 900px\)'\)/, 'ui.js opens the details column by default only at >= 900 px');
  assert.ok(windowSize.width >= 900 && windowSize.height >= 600, JSON.stringify(windowSize));
  assert.match(launcher, /new BrowserWindow\(\{ \.\.\.windowSize, /);
  assert.match(launcher, /row\.setAttribute\('role', 'option'\)/, 'the row is one ui.js selects (data-selected shows the details column)');
});
test('received audio is measured at a synthetic analyser sink, never a hardware output, and the report names it', () => {
  assert.match(analyserSink, /synthetic AnalyserNode sink/);
  assert.match(launcher, /output: analyserSink,/);
  assert.match(launcher, /new AudioContext\(\{ sinkId: \{ type: 'none' \} \}\)/);
  assert.equal((launcher.match(/webContents\.setAudioMuted\(true\)/g) ?? []).length, 2, 'the product windows and the preflight window are muted');
  assert.doesNotMatch(launcher, /default audio output device/);
});
// The driven UI assertion itself runs in Electron (launcher.mjs, before the capture preflight, so even an incomplete run
// records it). The gate reads it from the newest retained run of the CURRENT sources, report or attempt.
test('a retained run of the current sources records the Call control visible and hit-testable at the launcher window size', () => {
  const runs = [...reports, ...attempts].map(({ name, text }) => ({ name, report: JSON.parse(text) })).filter(({ report }) => report.sourceDigest === digest);
  assert.ok(runs.length > 0, 'no retained run of the current media sources: run `npm run call:media` (an incomplete run still records this check)');
  for (const { name, report } of runs) {
    const row = report.checks.find((c) => c.name === placeCheck);
    assert.ok(row, `${name}: the Call control check ran`);
    assert.equal(row.pass, true, `${name}: ${JSON.stringify(row.observed)}`);
    assert.deepEqual(row.observed.viewport, { ...windowSize });
    assert.equal(row.observed.inViewport, true); assert.equal(row.observed.hit, true);
    assert.equal(report.output, analyserSink, `${name}: the report names the synthetic sink as its output`);
    if (report.hostCapture === 'granted') assert.equal(report.checks.find((c) => c.name === toneCheck)?.pass, true, `${name}: the tone was read`);
  }
});
test('docs/manual-tests.md carries the attended media-leg step with its action, observations and report path', async () => {
  const doc = await readFile(new URL('docs/manual-tests.md', repoRoot), 'utf8');
  const start = doc.indexOf('## MSGR-15.9-DESKTOP — Encrypted voice media leg');
  assert.ok(start >= 0, 'the step heading');
  const step = doc.slice(start, doc.indexOf('\n## ', start + 1) === -1 ? undefined : doc.indexOf('\n## ', start + 1));
  assert.match(step, /npm run call:media/);
  assert.match(step, /interactive desktop session whose audio capture works/);
  assert.match(step, /test\/call-media\/reports\/<os>-<arch>\.json/);
  assert.match(step, /incomplete/i);
  for (const phrase of ['relay to relay', 'DTLS connected with an SRTP cipher', 'Opus packets with non-zero audio energy', 'tone', 'ends both sides cleanly']) {
    assert.ok(step.includes(phrase), `observation: ${phrase}`);
  }
  for (const name of requiredChecks) assert.ok(step.includes(name), `requiredChecks entry listed: ${name}`);
});

for (const { name, text } of reports) {
  const report = JSON.parse(text);
  test(`${name}: a passing run of the pinned Electron for this ticket on the named host`, () => {
    assert.equal(report.ticket, ticket); assert.equal(name, reportName(report.platform, report.arch));
    assert.equal(report.electron, pkg.devDependencies.electron); assert.equal(typeof report.osVersion, 'string');
    assert.equal(report.result, 'pass'); assert.equal(report.error, undefined);
    assert.equal(report.hostCapture, 'granted', 'the host capture preflight must have produced a stream');
    assert.equal(report.output, analyserSink);
  });
  test(`${name}: every required media check ran, in order, and passed`, () => {
    assert.deepEqual(report.checks.map((c) => c.name), [...requiredChecks]);
    assert.deepEqual(report.checks.filter((c) => c.pass !== true).map((c) => c.name), []);
  });
  test(`${name}: the selected path is relay to relay with DTLS-SRTP, and voice crossed the relay both ways`, () => {
    for (const side of ['alice', 'bob']) {
      assert.deepEqual(observed(report, named('the selected ICE pair'))[side], { local: 'relay', remote: 'relay', via: 'udp' });
      const enc = observed(report, named('media is encrypted'))[side];
      assert.equal(enc.dtls, 'connected'); assert.match(enc.srtpCipher, /^(SRTP_)?(AES|AEAD)[_0-9]/); // Chromium names the profile, e.g. SRTP_AES128_CM_HMAC_SHA1_80
      const voice = observed(report, named('voice flows both ways'))[side];
      assert.equal(voice.codec, 'audio/opus'); assert.ok(voice.received >= minPackets && voice.sent >= minPackets && voice.energy > 0);
      const heard = observed(report, named('tone heard'));
      assert.equal(heard.output, analyserSink);
      assert.ok(Math.abs(heard.heard[side].hz - toneHz) <= 30 && heard.heard[side].synthetic === true, `${side} heard ${heard.heard[side].hz} Hz`);
    }
    const carried = observed(report, named('the relay carried DTLS and SRTP'));
    assert.ok(carried.carrying.length >= 2);
    for (const a of carried.carrying) assert.ok(a.out.srtp >= minPackets && a.in.srtp >= minPackets && a.out.dtls > 0 && a.in.dtls > 0);
  });
  test(`${name}: the call ended cleanly and released the microphone`, () => {
    assert.deepEqual(observed(report, named('End call ends both sides cleanly')).ended, { alice: 'hangup', bob: 'peer-hangup' });
    assert.equal(observed(report, named('after the end: both peers closed')).withdrawn, true);
  });
  test(`${name}: the report proves the current media sources (re-run \`npm run call:media\` after changing them)`, () => {
    assert.equal(report.sourceDigest, digest);
  });
  test(`${name}: the report names no path, address, credential or SDP`, () => {
    assert.doesNotMatch(text, hostSpecific);
    assert.doesNotMatch(text, /a=fingerprint|ice-pwd|candidate:|"password"|"credential"|turns?:/);
  });
}
