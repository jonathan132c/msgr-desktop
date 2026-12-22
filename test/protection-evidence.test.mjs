// MSGR-12.2-DESKTOP: the retained native-protection evidence for the CURRENT sources (test/fixtures/protection/retained/<digest16>/), re-derived
// through the production policy. The report names which targets were actually executed (only hosts with a native file) and keeps every other
// target incomplete with its exact commands and host requirement; it never records a pass for a host nobody ran.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { reportFailed, readEvidence, digestDir } from './evidence-dir.mjs';
import { digest, evidencePath, nativeSchema, retained } from './fixtures/protection/evidence.mjs';
import { observationsOf, reportFor, markdown } from './fixtures/protection/write-report.mjs';
import { targets, loadModule } from './fixtures/protection/hosts.mjs';

const cap = await loadModule('protection-capability');
const need = () => assert.ok(cap, 'src/main/protection-capability.ts is built');
const digestHex = await digest().catch(() => '0'.repeat(64)) /* a tree without the sources: the tests below fail on their assertions */, dir = digestDir(retained, digestHex);
const produce = 'npm run protection:report';
const retainedFiles = async () => { try { return await readdir(dir); } catch { return []; } };
const nativeFiles = async () => (await retainedFiles()).filter((name) => /^native(-auth)?-[a-z0-9]+-[a-z0-9]+\.json$/.test(name)).sort();

test('MSGR-12.2 AC1 retained report: the current set re-derives through the production parser and matches its native files', async () => {
  need();
  const retainedReport = cap.parseCapabilityReport(await readEvidence(dir, 'capability-report.json', produce));
  assert.equal(retainedReport.probe.sourceDigest, digestHex, 'the report is for the current sources');
  assert.deepEqual(JSON.parse(JSON.stringify(retainedReport)), JSON.parse(JSON.stringify(await reportFor(dir, digestHex))), 'rebuilding from the native files gives the retained report');
  assert.equal(await readEvidence(dir, 'capability-report.md', produce), markdown(retainedReport), 'the readable copy is the rendering of the same report');
  assert.deepEqual(retainedReport.targets.map((t) => t.id), targets);
  assert.equal(reportFailed(new URL('capability-report.json', dir)), false, 'the report carries no failed/incomplete top-level status that would mark the set stale forever');
  assert.deepEqual(Object.keys(retainedReport).filter((key) => ['status', 'result', 'code'].includes(key)), []);
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(retainedReport.build, { app: pkg.version, electron: pkg.devDependencies.electron });
});

test('MSGR-12.2 AC1 current host and other targets: an executed target has a native file; every other target is incomplete with its commands', async () => {
  need();
  const report = cap.parseCapabilityReport(await readEvidence(dir, 'capability-report.json', produce));
  const files = await nativeFiles();
  const executedHosts = new Set();
  for (const name of files) {
    const file = JSON.parse(await readFile(new URL(name, dir), 'utf8'));
    assert.equal(file.schema, nativeSchema); executedHosts.add(cap.targetOf(file.host));
    const wanted = observationsOf(file, name, digestHex);
    for (const obs of wanted) {
      assert.equal(obs.source, 'native', 'a retained native file holds native observations only'); assert.equal(obs.executed, true);
      if (obs.capability === 'screenshot-exclusion' && /^screen-permission-/.test(obs.reason)) assert.equal(obs.result, null, 'no screen permission is never a verdict');
      if (obs.capability === 'screenshot-exclusion' && obs.result !== null) assert.match(obs.reason, /^pixels-(visible|absent)-with-protection-on$/, 'a verdict comes from captured pixels only');
      if (['recording-history', 'view-once-window'].includes(obs.capability)) assert.equal(obs.result, null, 'no observation method exists for it in this ticket');
    }
  }
  executedHosts.delete(null);
  for (const target of report.targets) {
    assert.equal(target.executed, executedHosts.has(target.id), `${target.id} is executed exactly when a native file of its host exists`);
    assert.ok(target.commands.includes(produce) && target.requirement.length > 20 && target.documentedBypasses.length >= 3);
    if (!target.executed) for (const row of target.rows) { assert.ok(['unknown', 'unsupported'].includes(row.status)); assert.equal(row.evidence, null); }
    else for (const row of target.rows.filter((r) => r.evidence !== null)) assert.match(row.evidence, new RegExp(`^${evidencePath(digestHex, 'native-')}`.replace(/[/.]/g, '\\$&')), `${row.capability} names its retained file`);
  }
  assert.ok(report.targets.some((t) => !t.executed), 'Windows and Linux hosts are not available to this lane: those targets stay incomplete');
});

test('MSGR-12.2 AC1 documented bypasses are rendered in the readable report for every target', async () => {
  need();
  const text = await readEvidence(dir, 'capability-report.md', produce);
  for (const needle of ['ScreenCaptureKit', 'Recall', 'framebuffer', 'Wayland', 'MSGR-16.14-DESKTOP', 'INCOMPLETE', 'npm run protection:native-evidence']) assert.ok(text.includes(needle), needle);
});

test('MSGR-12.2 AC3 release stays blocked in the retained report and nothing is certified', async () => {
  need();
  const report = cap.parseCapabilityReport(await readEvidence(dir, 'capability-report.json', produce));
  assert.deepEqual({ blocked: report.release.blocked, owner: report.release.owner }, { blocked: true, owner: 'MSGR-16.14-DESKTOP' });
  assert.ok(report.release.outstanding.length >= 7 * 5);
  for (const target of report.targets) for (const row of target.rows) assert.equal(row.certified, false);
});

test('MSGR-12.2 AC1 producers: a native file that is off-schema, for other sources or simulated never becomes evidence quietly', () => {
  const good = { schema: nativeSchema, host: { probe: { sourceDigest: 'a'.repeat(64) } }, observations: [] };
  assert.deepEqual(observationsOf(good, 'native-x-y.json', 'a'.repeat(64)), []);
  assert.throws(() => observationsOf({ ...good, extra: 1 }, 'native-x-y.json', 'a'.repeat(64)), /unexpected shape/);
  assert.throws(() => observationsOf({ ...good, schema: 'other' }, 'native-x-y.json', 'a'.repeat(64)), /not a/);
  assert.throws(() => observationsOf(good, 'native-x-y.json', 'b'.repeat(64)), /other sources/);
  assert.throws(() => observationsOf({ ...good, observations: [{ capability: 'screenshot-exclusion' }] }, 'native-x-y.json', 'a'.repeat(64)), /unexpected shape/);
});

test('MSGR-12.2 AC1 the probes are wired as scripts and the report, not the Electron probe, is the registered gate producer', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['protection:native-evidence'] ?? '', /electron test\/probe\/protection-native\.mjs$/);
  assert.match(pkg.scripts['auth:native-evidence'] ?? '', /electron test\/probe\/protection-native\.mjs --auth --attended$/);
  assert.match(pkg.scripts['protection:report'] ?? '', /node test\/fixtures\/protection\/write-report\.mjs$/);
  const source = await readFile(new URL('../scripts/source-evidence.mjs', import.meta.url), 'utf8');
  assert.match(source, /\['protection:report', 'capability-report\.json'\]/);
  assert.doesNotMatch(source, /protection:native-evidence|auth:native-evidence/, 'the TCC- and operator-dependent probes stay unregistered');
});
