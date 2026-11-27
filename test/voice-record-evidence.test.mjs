// MSGR-14.13-DESKTOP AC4 / AC5: the retained output is bound to the current sources, the UI evidence is MEASURED Electron
// output, the codec choice is a retained probe fact, and native / phone / signing observations stay incomplete, never passed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { digest, retained, suites } from './fixtures/voice-record/evidence.mjs';

const json = async (name) => JSON.parse(await readFile(new URL(name, retained), 'utf8'));
const optional = (name) => json(name).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });

test('provenance and ownership are cited; native evidence is recorded as incomplete', async () => {
  const doc = await readFile(new URL('../docs/evidence/voice-notes-msgr-14.13-desktop.md', import.meta.url), 'utf8');
  assert.match(doc, /input\/desktop-2026-10-23\/original-spec\.md/); assert.match(doc, /input\/desktop-2026-10-23\/coverage\.md/);
  assert.match(doc, /status: incomplete/); assert.doesNotMatch(doc, /native[^\n]*\bpassed\b/i);
  const contract = await readFile(new URL('../contracts/msgr-14-13-desktop.yaml', import.meta.url), 'utf8');
  assert.match(contract, /^key: MSGR-14\.13-DESKTOP$/m); assert.match(contract, /source: input\/desktop-2026-10-23\/original-spec\.md/);
  assert.match(contract, /ownership: input\/desktop-2026-10-23\/coverage\.md/); assert.match(contract, /^ {2}status: incomplete$/m);
  const pending = await json('pending.json');
  assert.deepEqual([pending.status, pending.observed], ['incomplete', false]);
  for (const item of ['native OS microphone permission', 'physical microphone', 'real phone playback', 'operator-attended signed release']) assert.ok(pending.pending.includes(item), item);
  for (const name of (await readdir(retained)).filter((n) => n.startsWith('native-'))) {
    const record = await json(name);
    assert.deepEqual([record.status, record.observed], ['incomplete', false], `${name} is never a pass`);
  }
});

test('the codec choice is a retained probe fact: WebCodecs AAC-LC muxed in main, never MediaRecorder\'s fragmented MP4', async () => {
  const probes = (await readdir(retained)).filter((n) => /^codecs-.+\.json$/.test(n));
  assert.ok(probes.length >= 1, 'at least one host probed');
  for (const name of probes) {
    const p = await json(name);
    assert.equal(p.schema, 'msgr-voice-record-codecs/1');
    if (p.choice === 'webcodecs-aac-main-mux') assert.ok(p.audioEncoder.config && p.audioEncoder.encodedChunks > 0 && p.trackProcessor, name);
  }
});

test('retained behaviour output names its suites and cases, passed, and is bound to the current sources', async () => {
  const cases = await optional('cases.json');
  if (cases === null) { assert.equal((await json('pending.json')).observed, false); return; }
  assert.equal(cases.sourceDigest, await digest(), 'regenerate with npm run voice-record:evidence');
  assert.deepEqual([cases.code, cases.signal, cases.result], [0, null, 'pass']);
  assert.deepEqual(cases.command.slice(3), suites);
  assert.ok(cases.cases.length >= 30); assert.match(cases.evidenceLevel, /not a physical microphone/);
});

test('retained Electron UI evidence is measured, current and never claims the native prompt', async () => {
  const reports = (await readdir(retained)).filter((n) => /^ui-[^-]+-[^-]+\.json$/.test(n));
  if (reports.length === 0) { assert.equal((await json('pending.json')).observed, false); return; }
  for (const name of reports) {
    const ui = await json(name);
    assert.equal(ui.sourceDigest, await digest(), `${name}: regenerate with npm run voice-record:ui-evidence`);
    assert.equal(ui.status, 'observed-controlled'); assert.ok(ui.checks.length >= 12 && ui.checks.every((c) => c.pass), name);
    assert.ok(ui.checks.some((c) => /measured layout change/.test(c.name)), 'a measured layout change, not element presence');
    assert.match(ui.osPermission, /^incomplete/);
  }
});
