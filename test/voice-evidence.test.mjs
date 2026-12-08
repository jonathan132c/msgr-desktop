import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { digest, recordingSources, retained } from './fixtures/voice-notes/evidence.mjs';
import { digestDir, readEvidence } from './evidence-dir.mjs';

// Each produced set lives in the <digest16>/ directory of the CURRENT sources; static inputs (pending.json, baseline logs) stay in retained/.
const playback = digestDir(retained, await digest()), recording = digestDir(retained, await digest(recordingSources));

test('voice provenance separates pending native observations from controlled fixture procedures', async () => {
  const doc = await readFile(new URL('../docs/evidence/voice-notes-msgr-14.24-desktop.md', import.meta.url), 'utf8');
  assert.match(doc, /input\/desktop-2026-10-23\/original-spec\.md/); assert.match(doc, /input\/desktop-2026-10-23\/coverage\.md/);
  assert.match(doc, /MSGR-14\.13-DESKTOP owns recording/); assert.match(doc, /unverified/);
  const pending = JSON.parse(await readFile(new URL('pending.json', retained), 'utf8'));
  assert.equal(pending.status, 'incomplete'); assert.equal(pending.observed, false);
  assert.ok(pending.pending.includes('real phone send')); assert.ok(pending.pending.includes('physical OS lock'));
});
// The gate setup HEALS a stale set by running its producers (scripts/source-evidence.mjs, pinned in evidence-prune.test.mjs);
// it never runs a freshness test itself, so a failing producer is recorded in the evidence and turns the test phase red.
test('the gate setup heals through producers and never runs or swallows a freshness test', async () => {
  const script = await readFile(new URL('../scripts/source-evidence.mjs', import.meta.url), 'utf8');
  assert.ok(!script.includes("'--test'"), 'the setup phase never runs a freshness test and swallows its failure');
  assert.match(script, /'voice:ui-evidence'/); assert.match(script, /'voice:record-ui-evidence'/);
});
// UI evidence is part of the current set: a branch that re-ran only `voice:evidence` must not pass without it.
test('the current playback and recording sets each carry their UI report', async () => {
  const ui = (await readdir(playback).catch(() => [])).filter((n) => /^ui-.+\.json$/.test(n));
  const recordUi = (await readdir(recording).catch(() => [])).filter((n) => /^record-ui-.+\.json$/.test(n));
  assert.ok(ui.length > 0, 'no ui-<host>.json in the current playback set: run `npm run voice:ui-evidence`');
  assert.ok(recordUi.length > 0, 'no record-ui-<host>.json in the current recording set: run `npm run voice:record-ui-evidence`');
});
test('retained controlled output names its cases, terminal status and current sources (re-run `npm run voice:evidence` after changing them)', async () => {
  // A missing set fails: with digest-keyed directories, absence is what stale evidence looks like.
  const record = JSON.parse(await readEvidence(playback, 'cases.json', 'npm run voice:evidence'));
  assert.equal(record.sourceDigest, await digest()); assert.equal(record.code, 0); assert.equal(record.signal, null);
  assert.ok(record.cases.length >= 20); assert.match(record.evidenceLevel, /not AAC\/native/);
});

test('retained recording evidence names the controlled start, retry and protection paths', async () => {
  const cases = JSON.parse(await readEvidence(recording, 'recording-cases.json', 'npm run voice:evidence'));
  const tap = await readFile(new URL('recording.tap', recording), 'utf8');
  assert.equal(cases.sourceDigest, await digest(recordingSources));
  assert.equal(cases.code, 0); assert.equal(cases.signal, null);
  for (const name of ['600000 ms deadline is exclusive with explicit Stop and stale deadline is inert',
    'Cancel during capture clears the timer and rejects late frames without uploading',
    'Stop cannot flush while an already-started device check can report selected input loss',
    'devicechange immediately retires a live default track whose concrete input disappeared',
    'Stop checks a live System default track against concrete devices: removed',
    'installed capture session checks and requests follow listing, native authorization and disposal',
    'Stop zeroes the worklet partial PCM after handing it to the encoder',
    'confirmed unlink retires active recording and playback before DELETE and wipes the store',
    'private ready and frames received before native authorization fail closed',
    'the ten-minute deadline uploads every AAC frame and the isolated player accepts the resulting M4A',
    'ticket refusal leaves an unsent note and Send again requests a fresh ticket for its sealed stage',
    'a rejected outbox write after PUT keeps the sealed retry and delivers only its second envelope',
    'reopening during a cancelled history write cannot deliver the recording',
    'Cancel before durable promotion discards even a fully prepared recording',
    'reopening after promotion recovers one original envelope, history row and managed attachment',
    'Cancel denies playback and hides the recording while the conversation write is still held',
    'the shipped IPC handler waits for native Record and refuses native Cancel',
    'recording drop retries sealed bytes, persists duration, and plays its sent row offline',
    'protection aborts the real signed PUT and discards its sealed retry before a late reply']) {
    assert.ok(cases.cases.includes(name));
    assert.ok(tap.includes('# Subtest: ' + name));
  }
});

test('the recording baseline retains independent entrypoint, sent-row, offline playback and duration failures', async () => {
  const tap = await readFile(new URL('msgr-14-13-prefix-red.log', retained), 'utf8');
  assert.match(tap, /^# Baseline 25200b1e7ee10fa49248c56da94713220e273f04/m);
  assert.match(tap, /^# pass 0$/m);
  assert.match(tap, /^# fail 5$/m);
  for (const failure of ['missing bundled Record control', 'missing recording capability',
    'eligible outgoing attachment must project as a voice row', 'eligible outgoing attachment must play from managed ciphertext',
    'outgoing voice attachment must preserve duration']) {
    assert.ok(tap.includes(failure));
  }
});

test('retained Electron recording evidence measures visible controls and decodes the sent note', async () => {
  const report = JSON.parse(await readEvidence(recording, 'record-ui-darwin-arm64.json', 'npm run voice:record-ui-evidence'));
  assert.equal(report.status, 'observed-controlled');
  assert.equal(report.sourceDigest, await digest(recordingSources));
  assert.ok(report.checks.some(({ name, pass }) => pass && name === 'sent M4A decodes locally and plays without a GET'));
  assert.ok(report.checks.some(({ name, pass }) => pass && name === 'native Cancel prevents a trusted Record click from acquiring'));
  assert.ok(report.checks.some(({ name, pass }) => pass && name === 'lock terminates the stalled capture renderer in the same call'));
  for (const selector of ['#voice-record-start', '#voice-record-stop', '#voice-record-cancel',
    '#voice-record-send', '.msg-own .msg-voice button']) {
    assert.ok(report.checks.some(({ name, pass }) => pass && name === `${selector} received trusted Enter`), selector);
  }
  for (const state of ['picker', 'recording', 'retry', 'sent']) for (const width of [480, 800, 1600]) {
    const geometry = report.checks.find(({ name }) => name.startsWith(`${state} controls at ${width} px`));
    assert.ok(geometry?.pass && geometry.values.length > 0, `${state} at ${width} px`);
    if (state === 'sent') {
      assert.ok(geometry.values.some(({ id }) => id === 'sent-speed'), `sent speed at ${width} px`);
    }
    for (const rect of geometry.values) {
      assert.ok(rect.visible && rect.minimum > 0 && rect.width >= rect.minimum && rect.height >= rect.minimum, rect.id);
    }
  }
});
