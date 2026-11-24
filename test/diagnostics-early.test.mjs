// MSGR-11.57-DESKTOP: the main-process uncaughtException / unhandledRejection handlers are in place BEFORE the
// diagnostics composition (the OS keychain unwrap) settles, so a crash in the first-window / IPC window still goes
// only through the redacting logger; once composed, what was seen meanwhile is recorded (consent-gated) exactly once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import * as diagnostics from '../dist/main/diagnostics.js';

const root = new URL('../', import.meta.url);
const { canaries } = JSON.parse(await readFile(new URL('test/fixtures/diagnostics/canaries.json', root), 'utf8'));
const markers = Object.values(canaries).flatMap((c) => c.markers);
const leaks = (text) => markers.filter((marker) => text.includes(marker));
const build = { appVersion: '0.1.0', platform: process.platform, arch: process.arch };
const clock = () => new Date('2026-10-25T12:00:00.000Z');
const secretError = () => Object.assign(new TypeError(`token ${canaries.credential.value} for ${canaries.content.value}`), { code: 'ENOENT' });

/** The production order main.ts runs: the guard first, then a composition held pending (the keychain prompt). */
function launch() {
  const proc = new EventEmitter(), lines = [], exits = [], appended = [];
  const guard = diagnostics.guardProcessEarly({ proc, sink: (line) => lines.push(line), exit: (code) => exits.push(code), clock });
  let release;
  const composed = new Promise((resolve) => { release = resolve; }).then((optIn) => diagnostics.startPrivateDiagnostics({ early: guard,
    consent: { optIn }, extra: build, available: true, save: () => {}, sink: (line) => lines.push(line),
    appendCrash: (line) => appended.push(line), exit: (code) => exits.push(code), clock }));
  return { proc, lines, exits, appended, composed, release };
}

test('MSGR-11.57 pre-composition: both process handlers are registered and a crash is logged redacted and exits(1)', () => {
  const t = launch();
  assert.equal(t.proc.listenerCount('uncaughtException'), 1, 'uncaughtException handled before the cipher settles');
  assert.equal(t.proc.listenerCount('unhandledRejection'), 1, 'unhandledRejection handled before the cipher settles');
  t.proc.emit('unhandledRejection', secretError());
  t.proc.emit('uncaughtException', secretError());
  assert.deepEqual(t.lines.map((line) => JSON.parse(line)), [
    { ts: '2026-10-25T12:00:00.000Z', event: 'main.unhandled-rejection', errorName: 'TypeError', errorCode: 'ENOENT' },
    { ts: '2026-10-25T12:00:00.000Z', event: 'main.uncaught-exception', errorName: 'TypeError', errorCode: 'ENOENT' }]);
  assert.deepEqual(leaks(t.lines.join('\n')), [], 'no canary in any pre-composition line');
  assert.deepEqual(t.exits, [1], 'an uncaught exception exits(1) even before composition');
  assert.deepEqual(t.appended, [], 'consent is unknown before composition: nothing is recorded yet');
});

test('MSGR-11.57 composition: what was seen before it is recorded once (opted in), handlers stay single, later crashes delegate', async () => {
  const t = launch();
  t.proc.emit('unhandledRejection', secretError());
  t.release(true); await t.composed;
  assert.equal(t.proc.listenerCount('uncaughtException'), 1, 'composition registers no second handler');
  assert.equal(t.proc.listenerCount('unhandledRejection'), 1, 'composition registers no second handler');
  assert.equal(t.appended.length, 1, 'the buffered rejection is recorded exactly once');
  assert.deepEqual(leaks(t.appended.join('\n')), []);
  assert.deepEqual({ ...JSON.parse(t.appended[0]), extra: undefined }, { ts: '2026-10-25T12:00:00.000Z', event: 'main.unhandled-rejection',
    errorName: 'TypeError', errorCode: 'ENOENT', processType: 'main', reason: null, exitCode: null, extra: undefined });
  t.proc.emit('uncaughtException', secretError());
  assert.equal(t.appended.length, 2, 'a later crash goes through the composed recorder');
  assert.equal(JSON.parse(t.appended[1]).event, 'main.uncaught-exception');
  assert.equal(t.lines.length, 2, 'one redacted log line per event, never a duplicate');
  assert.deepEqual(t.exits, [1]);
});

test('MSGR-11.57 composition control: opted out, nothing seen before or after is recorded', async () => {
  const t = launch();
  t.proc.emit('unhandledRejection', secretError());
  t.release(false); await t.composed;
  t.proc.emit('unhandledRejection', secretError());
  assert.deepEqual(t.appended, []);
  assert.equal(t.lines.length, 2, 'still logged redacted');
});

test('MSGR-11.57 pre-composition buffer is bounded', async () => {
  const t = launch();
  for (let i = 0; i < 50; i += 1) t.proc.emit('unhandledRejection', secretError());
  t.release(true); await t.composed;
  assert.equal(t.appended.length, diagnostics.maxEarlyCrashes);
});

test('MSGR-11.57 main.ts: the guard is installed before the startup wipe, capability serving and the first window', async () => {
  const source = await readFile(new URL('src/main/main.ts', root), 'utf8');
  const at = (needle) => { const i = source.indexOf(needle); assert.notEqual(i, -1, needle); return i; };
  const guard = at('guardProcessEarly({ proc: process');
  for (const later of ['await completeWipeAtStartup(', 'serveCapabilities(Object.freeze(', 'void openWindow(firstScale);', 'composeDiagnostics(profileDir);']) {
    assert.ok(guard < at(later), `the guard precedes ${later}`);
  }
  assert.match(source, /startPrivateDiagnostics\(\{ early: earlyGuard,/, 'the composition attaches to the guard');
  assert.doesNotMatch(source, /startPrivateDiagnostics\(\{ proc:/, 'the composition registers no process handler of its own');
});
