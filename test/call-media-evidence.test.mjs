// MSGR-15.9-DESKTOP AC1 (attended half): the media-leg launcher's evidence rules (test/call-media/evidence.mjs), the retained
// report it wrote (test/call-media/reports/<os>-<arch>.json, re-derived here, never trusted), the AC-named package.json wrapper and
// the docs/manual-tests.md step. No Electron runs here: the launcher itself is `npm run call:media`. MSGR_CALLS_BREAK names a
// broken candidate of the rules (fixtures/calls/broken-candidate.mjs; R1-R3 red runs retained).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { evidenceModule } from './fixtures/calls/broken-candidate.mjs';

const { callPlaceVisible, checksFrom, command, outputName, reportPath, reportsDir, requiredChecks, ticket, toneReadable, verdict, windowSize } = await evidenceModule();
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const stats = (over = {}) => ({ pair: 'relay-relay', dtls: 'connected', cipher: 'SRTP_AES128_CM_HMAC_SHA1_80', codec: 'audio/opus', packets: 40, energy: 0.2, peakHz: 441, output: outputName, ...over });
const visible = { present: true, hidden: false, display: 'flex', visibility: 'visible', opacity: '1', rect: { x: 416, y: 68, width: 59, height: 44 }, viewport: { width: 1120, height: 760 }, hit: true };
const ended = { caller: 'hangup', callee: 'peer-hangup' };

test('MSGR-15.9 R1 a tone the sandboxed audio service could not read (the fake-device failure line) fails the tone check', () => {
  assert.equal(toneReadable('[1:2:ERROR:media/audio/simple_sources.cc:35] Failed to read /tmp/x/tone.wav as input to the fake device. Try disabling the sandbox with --no-sandbox.\n'), false);
  assert.equal(toneReadable('[1:2:INFO:other] audio service started\n'), true, 'the positive control');
});

test('MSGR-15.9 R2 a run whose host audio capture is unavailable is INCOMPLETE evidence, never a failed criterion', () => {
  const failing = checksFrom({ caller: null, callee: null, ended: null });
  assert.deepEqual(verdict({ capture: { available: false, missing: 'headless host' }, checks: failing, tone: false, callPlace: false }), { status: 'incomplete', missing: 'headless host' });
  assert.deepEqual(verdict({ capture: undefined, checks: failing, tone: true, callPlace: true }).status, 'incomplete');
  assert.deepEqual(verdict({ capture: { available: true }, checks: failing, tone: true, callPlace: true }).status, 'failed', 'with capture, a failed check fails');
  assert.deepEqual(verdict({ capture: { available: true }, checks: checksFrom({ caller: stats(), callee: stats(), ended }), tone: true, callPlace: true }).status, 'passed');
});

test('MSGR-15.9 R3 the Call control (call-place) counts as visible only by measurement: hidden, zero-sized, off-screen or covered is not visible', () => {
  assert.equal(callPlaceVisible(visible), true);
  for (const [name, m] of [['hidden', { ...visible, hidden: true }], ['display none', { ...visible, display: 'none' }], ['visibility hidden', { ...visible, visibility: 'hidden' }],
    ['transparent', { ...visible, opacity: '0' }], ['zero-sized', { ...visible, rect: { x: 0, y: 0, width: 0, height: 0 } }],
    ['off-screen', { ...visible, rect: { x: 1100, y: 68, width: 59, height: 44 } }], ['covered', { ...visible, hit: false }], ['absent', { present: false }]]) {
    assert.equal(callPlaceVisible(m), false, name);
  }
});

test('MSGR-15.9 the required checks, in the AC\'s order: relay-to-relay, DTLS + SRTP cipher, Opus energy, tone heard at the analyser sink, clean end', () => {
  assert.deepEqual(requiredChecks, ['relay-to-relay pair', 'DTLS connected with an SRTP cipher', 'Opus packets with non-zero energy', 'tone heard', 'clean end']);
  assert.deepEqual(checksFrom({ caller: stats(), callee: stats(), ended }).map((c) => c.pass), [true, true, true, true, true]);
  const broken = [[{ caller: stats({ pair: 'relay-host' }) }, 0], [{ callee: stats({ cipher: 'none' }) }, 1], [{ callee: stats({ codec: 'audio/PCMU' }) }, 2],
    [{ callee: stats({ energy: 0 }) }, 2], [{ callee: stats({ peakHz: 880 }) }, 3], [{ callee: stats({ output: 'speaker' }) }, 3], [{ ended: { caller: 'timeout', callee: 'timeout' } }, 4]];
  for (const [over, index] of broken) {
    const checks = checksFrom({ caller: stats(), callee: stats(), ended, ...over });
    assert.equal(checks[index].pass, false, JSON.stringify(over));
  }
});

test('MSGR-15.9 the retained launcher report is this ticket\'s, names the synthetic analyser sink and is consistent with its own measurements', async () => {
  const pkg = JSON.parse(await read('package.json'));
  const names = (await readdir(reportsDir)).filter((n) => /^[a-z0-9]+-[a-z0-9]+\.json$/.test(n));
  assert.ok(names.length >= 1, 'at least one retained launcher report');
  for (const name of names) {
    const r = JSON.parse(await readFile(new URL(name, reportsDir), 'utf8'));
    assert.equal(`test/call-media/reports/${name}`, reportPath(r.platform, r.arch));
    assert.deepEqual([r.ticket, r.command, r.output, r.electron], [ticket, command, outputName, pkg.devDependencies.electron], name);
    assert.deepEqual(r.requiredChecks, requiredChecks);
    assert.ok(['passed', 'failed', 'incomplete'].includes(r.status), name);
    if (r.status === 'incomplete') { assert.ok(r.missing, `${name}: an incomplete run names what was missing`); continue; }
    assert.deepEqual(r.checks.map((c) => c.name), requiredChecks);
    assert.deepEqual(r.window, windowSize);
    assert.equal(r.callPlaceVisible, callPlaceVisible(r.callPlace), `${name}: #call-place visibility re-derived from its measurement`);
    assert.equal(r.status, verdict({ capture: { available: true }, checks: r.checks, tone: r.toneReadable, callPlace: callPlaceVisible(r.callPlace) }).status, `${name}: status re-derived`);
  }
});

test('MSGR-15.9 AC1 the launcher wrapper and the docs/manual-tests.md step: exact heading, actions, expected observations and report path', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.scripts['call:media'], 'npm run build && electron test/call-media/launcher.mjs');
  const doc = await read('docs/manual-tests.md');
  const step = doc.slice(doc.indexOf('## MSGR-15.9-DESKTOP — Encrypted voice media leg'));
  assert.ok(doc.includes('\n## MSGR-15.9-DESKTOP — Encrypted voice media leg\n'), 'the exact heading (em dash)');
  assert.match(step, /Status: \*\*PENDING/);
  assert.ok(step.includes('`npm run call:media`') && step.includes('interactive desktop session whose audio capture works'));
  for (const check of requiredChecks) assert.ok(step.includes(check), check);
  assert.ok(step.includes('test/call-media/reports/<os>-<arch>.json'));
  assert.ok(step.includes('incomplete'), 'a headless run is incomplete evidence');
});
