// Gate side of the MSGR-16.16-DESKTOP aggregate performance report (AC1 / AC2): `npm run check` never re-times anything. It re-derives the retained report
// (test/fixtures/perf/write-report.mjs, `npm run perf:report`) from the CURRENT-digest artifacts of MSGR-13.3 search, MSGR-13.10 transcript, MSGR-14.1 messages and
// this ticket's startup and memory benches, field for field; pins every threshold to src/main/performance-policy.ts (a widened figure in a producer or the
// report is red); carries the unresolved specification conflict and the target-host workload verbatim for MSGR-16.14-DESKTOP; marks nothing passed without a matching
// artifact; and states that release is blocked with no approval anywhere. Controlled synthetic artifacts prove each outcome class (met, missed, controlled-only,
// harness-failed, stale, host-unavailable) without any timing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import * as P from '../dist/main/performance-policy.js';
import { digestDir, reportFailed } from './evidence-dir.mjs';
import { buildReport, hostOf, loadArtifacts, markdown, markdownFile, outcomeFor, reportDigest, reportFile, retainedDir } from './fixtures/perf/report-evidence.mjs';
import { currentReport } from './fixtures/perf/write-report.mjs';

const digest = await reportDigest(), dir = digestDir(retainedDir, digest);
const text = await readFile(new URL(reportFile, dir), 'utf8').catch(() => null);
const target = (id) => P.performanceTargets.find((t) => t.id === id);

test('the performance report exists for the current sources (re-run `npm run perf:report` after changing a producer or the policy)', () => {
  assert.notEqual(text, null, 'no performance-report.json under test/fixtures/perf/retained/ for the current sources');
});

if (text !== null) {
  const report = JSON.parse(text), { digests, artifacts } = await loadArtifacts();
  const art = (id) => artifacts[id].find((a) => a.report.platform === 'darwin');
  const out = (target_, host = 'macos-13-plus') => report.outcomes.find((o) => o.target === target_ && o.host === host);

  test('the report is exactly what the current-digest artifacts and the policy derive (nothing hand-edited, nothing from another source set)', async () => {
    const { report: derived } = await currentReport();
    assert.deepEqual(report, JSON.parse(JSON.stringify(derived)));
    assert.equal(report.build.sourceDigest, digest); assert.deepEqual(report.sources, digests);
    assert.doesNotThrow(() => P.parsePerformanceReport(text), 'it parses strictly');
  });

  test('every threshold, the conflict and the workload equal the policy\'s own (a widened figure anywhere is red)', () => {
    assert.deepEqual(report.thresholds, JSON.parse(JSON.stringify(P.performanceTargets)));
    assert.deepEqual(report.specConflict, JSON.parse(JSON.stringify(P.specConflict))); assert.deepEqual(report.workload, JSON.parse(JSON.stringify(P.targetHostWorkload)));
    assert.deepEqual(report.hosts, [...P.hostIds]);
    assert.deepEqual(report.thresholds.map((t) => [t.id, t.threshold]), [['startup', 1500], ['chatOpenPaint', 300], ['scrolling', 60], ['search', 500], ['delivery', 1000], ['memory', 400_000_000]]);
    assert.ok(report.thresholds.every((t) => t.status === 'proposed'));
    // The producers' own constants are the proposals too: none of them carries a different figure.
    assert.equal(art('transcript')?.report.targets.openPaint.proposedMs ?? 300, target('chatOpenPaint').threshold);
    assert.equal(art('transcript')?.report.targets.scrolling.proposedFps ?? 60, target('scrolling').threshold);
    assert.equal(art('search')?.report.target.proposedMs ?? 500, target('search').threshold);
    assert.equal(art('messages')?.report.proposedTargetMs ?? 1000, target('delivery').threshold);
    assert.equal(art('startup')?.report.target.proposedMs ?? 1500, target('startup').threshold);
    assert.equal(art('memory')?.report.target.proposedBytes ?? 400_000_000, target('memory').threshold);
  });

  test('the unresolved conflict and the exact target-host workload are carried for engineering, in the JSON and the readable report', async () => {
    assert.equal(report.specConflict.decision, 'unresolved'); assert.equal(report.specConflict.owner, 'MSGR-16.14-DESKTOP');
    assert.match(report.specConflict.where[0].quote, /Targets are proposals to confirm with engineering/); assert.match(report.specConflict.where[2].quote, /stays a hard limit/);
    assert.equal(report.workload.referenceMachine.status, 'undefined');
    const md = await readFile(new URL(markdownFile, dir), 'utf8');
    assert.equal(md, markdown(report));
    for (const needle of ['Specification conflict (unresolved)', 'Target-host workload (for MSGR-16.14-DESKTOP)', 'mid-range laptop', 'windows-10', 'debian-x64', '400 MB', 'INCOMPLETE, never passed', 'Blocked; owner MSGR-16.14-DESKTOP']) assert.ok(md.includes(needle), needle);
    assert.doesNotMatch(md, /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]/);
  });

  test('each measured outcome equals its producer\'s artifact figure (re-derived, field for field) and names that artifact', () => {
    const t = art('transcript'), s = art('search'), m = art('messages'), st = art('startup'), me = art('memory');
    if (t) {
      const open = t.report.targets.openPaint, c = out('chatOpenPaint');
      assert.equal(c.measured, Math.max(open.measuredMs, open.coldMs)); assert.equal(c.outcome === 'measured-met', open.met); assert.deepEqual(c.artifacts, [t.path]);
    }
    if (s) { const c = out('search'); assert.equal(c.measured, s.report.target.worstP95Ms); assert.equal(c.outcome === 'measured-met', s.report.target.met); assert.deepEqual(c.artifacts, [s.path]); }
    if (m) {
      const c = out('delivery'), value = Math.max(m.report.summary.send.maxMs, m.report.summary.receive.maxMs);
      assert.equal(c.measured, value);
      assert.equal(c.reason, value <= 1000 ? 'controlled-only' : null, 'a controlled relay can never prove "reaches the phone": met is incomplete, a miss is a miss');
      assert.equal(c.outcome, value <= 1000 ? 'incomplete' : 'measured-missed');
    }
    if (t && me) {
      const c = out('scrolling');
      assert.equal(c.measured, Math.min(t.report.targets.scrolling.measuredFps, me.report.scroll.minMeanFps));
      assert.equal(c.outcome === 'measured-met', t.report.targets.scrolling.met && me.report.scroll.met, 'both the single-column (13.10) and the three-column (16.16) measurements must hold');
      assert.deepEqual(c.artifacts, [t.path, me.path]);
    }
    if (me) { const c = out('memory'); assert.equal(c.measured, me.report.target.peakBytes); assert.equal(c.outcome === 'measured-met', me.report.target.met); assert.deepEqual(c.artifacts, [me.path]); }
    if (st) { const c = out('startup'); assert.equal(c.reason, 'target-host-undefined', 'the spec\'s "mid-range laptop" is undefined: the figure is recorded, never a pass'); assert.equal(c.measured, st.report.target.measuredMs); assert.equal(c.outcome, 'incomplete'); }
  });

  test('no outcome is passed without a matching, current artifact; an unavailable host is INCOMPLETE `host-unavailable`', () => {
    assert.equal(report.outcomes.length, P.hostIds.length * P.targetIds.length);
    for (const o of report.outcomes) {
      if (o.outcome !== 'measured-met' && o.outcome !== 'measured-missed') continue;
      assert.ok(o.artifacts.length > 0 && o.current === true && o.measured !== null, `${o.target}:${o.host} was judged without evidence`);
      assert.equal(o.outcome === 'measured-met', P.meets(target(o.target), o.measured), `${o.target}:${o.host} outcome is the policy's verdict on its figure`);
      assert.ok(o.artifacts.every((p) => /^test\/fixtures\/[a-z]+\/retained\/[0-9a-f]{16}\/[a-z0-9.-]+\.json$/.test(p)));
    }
    for (const host of P.hostIds.filter((h) => h !== 'macos-13-plus')) {
      for (const o of report.outcomes.filter((x) => x.host === host)) assert.deepEqual([o.outcome, o.reason, o.measured, o.artifacts], ['incomplete', 'host-unavailable', null, []], `${o.target}:${host}`);
    }
  });

  test('release is BLOCKED with no approval anywhere: the production check refuses with the closed reasons, and the report carries no approval record', () => {
    assert.deepEqual([report.release.blocked, report.release.owner], [true, 'MSGR-16.14-DESKTOP']);
    const d = P.performanceReleaseDecision(report, P.thresholdApprovals(), digest);
    assert.equal(d.allow, false); assert.deepEqual(report.release.outstanding, [...d.outstanding]);
    for (const reason of ['threshold-unapproved', 'conflict-unresolved', 'host-missing', 'evidence-incomplete']) assert.ok(d.reasons.includes(reason), reason);
    assert.ok(d.outstanding.includes('conflict:memory') && d.outstanding.includes('host:windows-10') && d.outstanding.includes('host:ubuntu-x64'));
    assert.doesNotMatch(text, /"approv|"approvals"|"certif/i);
    assert.deepEqual(P.thresholdApprovals(), []);
  });

  test('the report is not a failed-run report (a top-level result / status / code would make the heal re-run it forever) and carries no host-absolute path', () => {
    assert.equal(reportFailed(new URL(reportFile, dir)), false);
    for (const key of ['result', 'status', 'code']) assert.equal(key in report, false, key);
    assert.doesNotMatch(text, /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]/);
  });

  test('only the files the producer writes sit in the report\'s evidence directory', async () => {
    assert.deepEqual((await readdir(dir)).sort(), [markdownFile, reportFile].sort());
  });
}

// ---- controlled synthetic artifacts: every outcome class, without timing ----------------------------------------------------------------
const hex = (c) => c.repeat(64);
const mk = (id, extra = {}) => ({ path: `test/fixtures/${id}/retained/${hex('a').slice(0, 16)}/${id}-darwin-arm64.json`, digest: hex('a'), report: { platform: 'darwin', arch: 'arm64',
  device: { platform: 'darwin', arch: 'arm64', osRelease: '25.6.0' }, build: { sourceDigest: hex('a') }, ...extra } });
/** The MSGR-14.1 latency artifact records no OS version (device is only cpu / cores / memory): the report borrows it from the other artifacts of this platform. */
const latency = (send, receive) => ({ path: `test/fixtures/messages/retained/${hex('a').slice(0, 16)}/latency-darwin-arm64.json`, digest: hex('a'),
  report: { platform: 'darwin', arch: 'arm64', device: { cpu: 'x' }, build: { sourceDigest: hex('a') }, summary: { send: { maxMs: send }, receive: { maxMs: receive } } } });
const synthetic = (over = {}) => ({
  search: [mk('search', { target: { worstP95Ms: 95, met: true } })],
  transcript: [mk('transcript', { targets: { openPaint: { measuredMs: 86, coldMs: 221, met: true }, scrolling: { measuredFps: 119, met: true } } })],
  messages: [latency(180, 298)],
  startup: [mk('startup', { target: { complete: true, measuredMs: 1200, met: true } })],
  memory: [mk('memory', { target: { outcome: 'measured', peakBytes: 300_000_000, met: true }, scroll: { columns: [1, 2, 3], minMeanFps: 118, met: true } })],
  ...over });
const build = (artifacts) => buildReport({ digest: hex('c'), digests: Object.fromEntries(P.sourceIds.map((id) => [id, 'a'.repeat(16)])), artifacts, electron: '45.0.0' });
const outcome = (report, id, host = 'macos-13-plus') => report.outcomes.find((o) => o.target === id && o.host === host);

test('synthetic artifacts: a met macOS run is measured-met for chat open, search, scrolling and memory; startup and delivery stay incomplete by design', () => {
  const r = build(synthetic());
  assert.deepEqual(['chatOpenPaint', 'search', 'scrolling', 'memory'].map((id) => outcome(r, id).outcome), Array(4).fill('measured-met'));
  assert.deepEqual([outcome(r, 'startup').outcome, outcome(r, 'startup').reason, outcome(r, 'startup').measured], ['incomplete', 'target-host-undefined', 1200]);
  assert.deepEqual([outcome(r, 'delivery').outcome, outcome(r, 'delivery').reason, outcome(r, 'delivery').measured], ['incomplete', 'controlled-only', 298]);
  assert.equal(outcome(r, 'chatOpenPaint').measured, 221, 'the cold first open is judged too: the worse of warm p95 and cold');
  assert.equal(P.performanceReleaseDecision(r, undefined, hex('c')).allow, false);
});

test('synthetic artifacts: a miss is measured-missed (the figure re-judged by the policy), including a controlled delivery miss and a memory peak at exactly 400,000,000 bytes', () => {
  const r = build(synthetic({ search: [mk('search', { target: { worstP95Ms: 700, met: false } })],
    messages: [latency(1500, 200)],
    memory: [mk('memory', { target: { outcome: 'measured', peakBytes: 400_000_000, met: false }, scroll: { columns: [1, 2, 3], minMeanFps: 50, met: false } })] }));
  assert.deepEqual([outcome(r, 'search').outcome, outcome(r, 'delivery').outcome, outcome(r, 'memory').outcome, outcome(r, 'scrolling').outcome], Array(4).fill('measured-missed'));
  assert.equal(outcome(r, 'scrolling').measured, 50, 'the slowest of the single-column and three-column figures');
  assert.deepEqual(P.performanceReleaseDecision(r, undefined, hex('c')).reasons.includes('target-missed'), true);
});

test('synthetic artifacts: a failed or partial producer is `harness-failed`, a missing one `no-artifact`, a copied-from-other-sources one `stale-digest`, and nothing passes', () => {
  let r = build(synthetic({ startup: [mk('startup', { target: { complete: false, measuredMs: null, met: false } })], memory: [mk('memory', { target: { outcome: 'incomplete', reason: 'media-download-failed', peakBytes: null, met: false },
    scroll: { columns: [], minMeanFps: null, met: false } })] }));
  assert.deepEqual(['startup', 'memory', 'scrolling'].map((id) => [outcome(r, id).outcome, outcome(r, id).reason, outcome(r, id).measured]), Array(3).fill(['incomplete', 'harness-failed', null]));
  r = build(synthetic({ search: [], messages: [] }));
  assert.deepEqual(['search', 'delivery'].map((id) => [outcome(r, id).outcome, outcome(r, id).reason]), Array(2).fill(['incomplete', 'no-artifact']));
  const old = synthetic(); old.transcript[0].report.build.sourceDigest = hex('b'); old.memory[0].report.build.sourceDigest = hex('b');
  r = build(old);
  for (const id of ['chatOpenPaint', 'scrolling', 'memory']) assert.deepEqual([outcome(r, id).outcome, outcome(r, id).reason, outcome(r, id).current], ['incomplete', 'stale-digest', false], id);
  assert.ok(P.performanceReleaseDecision(r, undefined, hex('c')).reasons.includes('evidence-stale'));
  assert.deepEqual(P.hostIds.filter((h) => h !== 'macos-13-plus').map((h) => outcome(build(synthetic()), 'search', h).reason), Array(4).fill('host-unavailable'));
});

test('synthetic artifacts: the report\'s digest must be the current one, and an artifact path may not be absolute (the strict parser refuses it)', () => {
  const r = build(synthetic());
  assert.ok(P.performanceReleaseDecision(r, undefined, hex('d')).reasons.includes('evidence-stale'), 'a report built for other sources is stale');
  const bad = JSON.parse(JSON.stringify(r)); bad.outcomes[0].artifacts = ['/Users/someone/repo/test/x.json'];
  assert.deepEqual([...P.performanceReleaseDecision(bad).reasons], ['malformed-report']);
  const older = synthetic();
  for (const id of ['search', 'transcript', 'startup', 'memory']) older[id][0].report.device.osRelease = '21.0.0';
  assert.equal(outcome(build(older), 'search').reason, 'host-unavailable', 'artifacts from a macOS older than 13 are no required host');
});

test('hostOf maps a device to the MSGR-16.14 matrix and refuses what the matrix does not list', () => {
  const of = (platform, osRelease, extra = {}) => hostOf({ platform, arch: 'x64', osRelease, ...extra });
  assert.deepEqual([of('darwin', '25.6.0'), of('darwin', '22.1.0'), of('darwin', '21.6.0')], ['macos-13-plus', 'macos-13-plus', null]);
  assert.deepEqual([of('win32', '10.0.19045'), of('win32', '10.0.22631'), of('win32', '10.0.18363'), of('win32', '6.3.9600')], ['windows-10', 'windows-11', null, null]);
  assert.deepEqual([of('linux', '6.8.0', { distro: 'debian' }), of('linux', '6.8.0', { distro: 'ubuntu' }), of('linux', '6.8.0', { distro: 'fedora' }), of('linux', '6.8.0'), hostOf({ platform: 'linux', arch: 'arm64', distro: 'debian' })],
    ['debian-x64', 'ubuntu-x64', null, null, null]);
  assert.equal(hostOf(undefined), null);
  assert.throws(() => outcomeFor({ id: 'battery' }, 'macos-13-plus', {}), /unknown target/);
});
