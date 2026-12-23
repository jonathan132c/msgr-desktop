// MSGR-11.286-DESKTOP (review nits of MSGR-12.2-DESKTOP). Nit 1: buildCapabilityReport let a later observation of an already
// observed row overwrite the earlier verdict (last writer wins, so `protected` could replace `unprotected`). Nit 2: the registered
// gate producer `protection:report` ran its own `npm run build`, so the setup phase built twice. Production code with controlled
// inputs; nothing here is a native observation. The modules are reached through guarded imports, so a base tree fails on the
// assertion, not on a load error. N1a-N1d and N2 are RED on the base; R1-R6 are GREEN controls (nothing else changed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build, probe, macHost, nativeObservation, loadModule } from './fixtures/protection/hosts.mjs';

const cap = await loadModule('protection-capability');
const need = () => { assert.ok(cap, 'src/main/protection-capability.ts is built'); return cap; };
const baseline = () => need().baselineMatrix(build, probe);
const rowOf = (report, target, capability) => report.targets.find((t) => t.id === target).rows.find((r) => r.capability === capability);
const mac = 'macos-13-plus', shot = 'screenshot-exclusion';
const first = 'test/fixtures/protection/retained/0123456789abcdef/native-first.json', second = 'test/fixtures/protection/retained/0123456789abcdef/native-second.json';
const obs = (result, evidence, over = {}) => nativeObservation(macHost(), shot, result, { evidence, ...over });
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

test('MSGR-11.286 N1a an unprotected verdict is never replaced by a later protected one on the same row', () => {
  const report = need().buildCapabilityReport(baseline(), [obs('unprotected', first), obs('protected', second)]);
  const row = rowOf(report, mac, shot);
  assert.equal(row.status, 'observed'); assert.equal(row.result, 'unprotected'); assert.equal(row.evidence, first, 'the first observation stays');
  assert.deepEqual(report.refused.map((r) => [r.target, r.capability, r.reason]), [[mac, shot, 'conflict']]);
  assert.deepEqual({ ...cap.protectedDisplayDecision(report, macHost(), [shot]) }, { allow: false, reason: 'unprotected' });
});

test('MSGR-11.286 N1b protected then unprotected ends unprotected too: the outcome does not depend on the order', () => {
  const report = need().buildCapabilityReport(baseline(), [obs('protected', first), obs('unprotected', second)]);
  const row = rowOf(report, mac, shot);
  assert.equal(row.status, 'observed'); assert.equal(row.result, 'unprotected'); assert.equal(row.evidence, second, 'the unprotected observation is the one kept');
  assert.deepEqual(report.refused.map((r) => [r.target, r.capability, r.reason]), [[mac, shot, 'conflict']]);
  assert.deepEqual({ ...cap.protectedDisplayDecision(report, macHost(), [shot]) }, { allow: false, reason: 'unprotected' });
});

test('MSGR-11.286 N1c a repeated verdict, or an executed observation with no verdict, never rewrites an observed row', () => {
  const twice = need().buildCapabilityReport(baseline(), [obs('protected', first), obs('protected', second)]);
  assert.equal(rowOf(twice, mac, shot).result, 'protected'); assert.equal(rowOf(twice, mac, shot).evidence, first);
  assert.deepEqual(twice.refused.map((r) => r.reason), ['conflict']);
  const erased = cap.buildCapabilityReport(baseline(), [obs('unprotected', first), obs(null, second, { reason: 'screen-permission-denied' })]);
  const row = rowOf(erased, mac, shot);
  assert.equal(row.status, 'observed'); assert.equal(row.result, 'unprotected'); assert.equal(row.evidence, first, 'an executed probe without a verdict never erases one');
  assert.deepEqual(erased.refused.map((r) => r.reason), ['conflict']);
});

test('MSGR-11.286 N1d a report carrying a conflict refusal round-trips through the strict parser; an older report still parses', () => {
  const conflicted = need().buildCapabilityReport(baseline(), [obs('unprotected', first), obs('protected', second)]);
  assert.deepEqual(conflicted.refused.map((r) => r.reason), ['conflict'], 'the report carries the new closed word');
  assert.deepEqual(cap.parseCapabilityReport(JSON.stringify(conflicted)), conflicted);
  const single = cap.buildCapabilityReport(baseline(), [obs('protected', first)]);
  assert.deepEqual(cap.parseCapabilityReport(JSON.stringify(single)), single);
});

test('MSGR-11.286 N2 the setup phase builds exactly once for the protection set', async () => {
  const { heal } = await import('../scripts/source-evidence.mjs');
  const sets = [['protection capability', new URL('file:///x/'), 'd', [['protection:report', 'capability-report.json']]]];
  const ran = [];
  let builds = 0, done = false;
  const run = async (script) => {
    ran.push(script);
    if (script === 'build' || /npm run build/.test(pkg.scripts[script] ?? '')) builds++;
    if (script === 'protection:report') done = true;
    return true;
  };
  const result = await heal(sets, { run, stale: async () => (done ? [] : ['protection:report']), drop: () => {}, log: () => {} });
  assert.deepEqual(result, { ok: true, healed: ['protection:report'] });
  assert.deepEqual(ran, ['build', 'protection:report']);
  assert.equal(builds, 1, 'heal() builds once before every producer; the producer must not build again');
  assert.doesNotMatch(pkg.scripts['protection:report'], /npm run build/);
  assert.match(pkg.scripts['protection:report'], /node test\/fixtures\/protection\/write-report\.mjs$/);
});

test('MSGR-11.286 R1 a single observation per row is folded exactly as before, refusals unchanged', () => {
  const report = need().buildCapabilityReport(baseline(), [obs('protected', first), nativeObservation(macHost(), 'view-once-window', 'maybe'), obs('protected', first, { source: 'simulated' })]);
  assert.equal(rowOf(report, mac, shot).result, 'protected');
  assert.deepEqual(report.refused.map((r) => `${r.capability}:${r.reason}`), ['view-once-window:invalid-result', `${shot}:simulated`]);
});

test('MSGR-11.286 R2 the decisions and their vocabulary are unchanged: the baseline withholds, unprotected denies, nothing is certified', () => {
  need();
  assert.deepEqual({ ...cap.protectedDisplayDecision(baseline(), macHost(), [shot]) }, { allow: false, reason: 'unknown' });
  const protectedReport = cap.buildCapabilityReport(baseline(), [obs('protected', first)]);
  assert.deepEqual({ ...cap.protectedDisplayDecision(protectedReport, macHost(), [shot]) }, { allow: false, reason: 'uncertified' });
  assert.deepEqual([...cap.certifiedRecords()], []); assert.equal(Object.isFrozen(cap.certifiedRecords()), true);
});

test('MSGR-11.286 R3 every other npm script keeps its build prefix', () => {
  for (const name of ['probe', 'layout', 'voice:evidence', 'bench:search', 'messages:evidence', 'profile:edit-evidence']) {
    assert.match(pkg.scripts[name] ?? '', /^npm run build && /, `${name} is untouched`);
  }
  assert.doesNotMatch(pkg.scripts['profile:evidence'], /npm run build/, 'profile:evidence is the precedent for a build-less producer');
});

test('MSGR-11.286 R4 every report target still lists the report command among its attended commands', () => {
  need();
  for (const target of baseline().targets) assert.ok(target.commands.includes('npm run protection:report'), `${target.id} lists it`);
});

test('MSGR-11.286 R5 source-evidence still registers protection:report and leaves the native probes unregistered', async () => {
  const { evidenceSets } = await import('../scripts/source-evidence.mjs');
  const set = (await evidenceSets()).find(([label]) => label === 'protection capability');
  assert.deepEqual(set[3], [['protection:report', 'capability-report.json']]);
  assert.ok(!JSON.stringify(set).includes('native-evidence'));
});

test('MSGR-11.286 R6 heal() still builds first whenever any set is stale, and never when none is', async () => {
  const { heal } = await import('../scripts/source-evidence.mjs');
  const ran = [];
  let stale = true;
  await heal([], { run: async (s) => { ran.push(s); stale = false; return true; }, stale: async () => (stale ? ['x'] : []), drop: () => {}, log: () => {} });
  assert.deepEqual(ran, ['build', 'x']);
  const none = [];
  await heal([], { run: async (s) => { none.push(s); return true; }, stale: async () => [], drop: () => {}, log: () => {} });
  assert.deepEqual(none, []);
});
