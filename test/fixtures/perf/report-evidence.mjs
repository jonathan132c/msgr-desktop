// Performance report evidence contract (MSGR-16.16-DESKTOP AC1 / AC2), shared by the producer (test/fixtures/perf/write-report.mjs,
// `npm run perf:report`), the gate (test/perf-report.test.mjs) and the release-policy CLI (scripts/perf-release-check.mjs). The report
// AGGREGATES real producer artifacts and measures nothing itself: MSGR-13.3 search, MSGR-13.10 transcript, MSGR-14.1 messages and this
// ticket's startup and memory, each read ONLY from the <digest16>/ directory of its own CURRENT digest. Every threshold, the spec conflict and
// the target-host workload come from dist/main/performance-policy.js; no producer's figure is copied. Its digest folds in the five upstream
// digests, so a change to any producer's sources makes this report stale until it is rebuilt. Outcomes are derived from the artifacts alone
// (never from the host that runs this), so the gate re-derives the same report on any host. No Electron import: the gate runs under plain node.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { digestDir } from '../../evidence-dir.mjs';
import { needPolicy } from './policy.mjs';
import * as searchEv from '../search/bench-evidence.mjs';
import * as transcriptEv from '../transcript/bench-evidence.mjs';
import * as messagesEv from '../messages/latency-evidence.mjs';
import * as startupEv from './startup-evidence.mjs';
import * as memoryEv from './memory-evidence.mjs';

export const ticket = 'MSGR-16.16-DESKTOP';
/** The five producer ids the report aggregates (the policy's own list; fixed here so a digest needs no build). */
const sourceIds = Object.freeze(['search', 'transcript', 'messages', 'startup', 'memory']);
export const repoRoot = new URL('../../../', import.meta.url);
export const retainedDir = new URL('retained/', import.meta.url);
export const retained = retainedDir;
export const reportFile = 'performance-report.json', markdownFile = 'performance-report.md';
export const reportSources = Object.freeze(['src/main/performance-policy.ts', 'test/fixtures/perf/report-evidence.mjs', 'test/fixtures/perf/write-report.mjs', 'test/fixtures/perf/policy.mjs']);

/** [source id, retained base, repo-relative base, file pattern, current-digest function] for the five producers the report aggregates. */
const sets = Object.freeze({
  search: [searchEv.retainedDir, 'test/fixtures/search/retained/', /^bench-.*\.json$/, searchEv.benchDigest],
  transcript: [transcriptEv.retainedDir, 'test/fixtures/transcript/retained/', /^bench-.*\.json$/, transcriptEv.benchDigest],
  messages: [messagesEv.retainedDir, 'test/fixtures/messages/retained/', /^latency-.*\.json$/, messagesEv.latencyDigest],
  startup: [startupEv.retainedDir, 'test/fixtures/perf/retained/', /^startup-.*\.json$/, startupEv.startupDigest],
  memory: [memoryEv.retainedDir, 'test/fixtures/perf/retained/', /^memory-.*\.json$/, memoryEv.memoryDigest],
});
/** Every upstream digest (hex) by source id. */
export async function upstreamDigests() { return Object.fromEntries(await Promise.all(sourceIds.map(async (id) => [id, await sets[id][3]()]))); }

/** This report's digest: its own sources, then the five upstream digests folded in. */
export async function reportDigest(root = repoRoot) {
  const hash = createHash('sha256'), upstream = await upstreamDigests();
  for (const file of reportSources) hash.update(`${file}\0${(await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n')}\0`);
  for (const id of sourceIds) hash.update(`${id}\0${upstream[id]}\0`);
  return hash.digest('hex');
}

/** The required host an artifact's device belongs to (the MSGR-16.14 matrix), else null: an unlisted OS, version or distribution is no required host. */
export function hostOf(device) {
  const kernel = String(device?.osRelease ?? '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  if (device?.platform === 'darwin') return kernel[0] >= 22 ? 'macos-13-plus' : null; // Darwin 22 is macOS 13
  if (device?.platform === 'win32') return kernel[0] !== 10 || kernel[2] < 19041 ? null : kernel[2] >= 22000 ? 'windows-11' : 'windows-10';
  if (device?.platform === 'linux' && device?.arch === 'x64' && (device?.distro === 'debian' || device?.distro === 'ubuntu')) return `${device.distro}-x64`;
  return null;
}

/** Every artifact of the CURRENT digest of each producer: { digests (digest16), artifacts: {id: [{path, report}]} }. */
export async function loadArtifacts() {
  const digests = {}, artifacts = {};
  for (const id of sourceIds) {
    const [base, rel, pattern, digest] = sets[id], hex = await digest(), dir = digestDir(base, hex);
    digests[id] = hex.slice(0, 16);
    const names = (await readdir(dir).catch(() => [])).filter((n) => pattern.test(n)).sort();
    artifacts[id] = await Promise.all(names.map(async (name) => ({ path: `${rel}${hex.slice(0, 16)}/${name}`, report: JSON.parse(await readFile(new URL(name, dir), 'utf8')), digest: hex })));
  }
  return { digests, artifacts };
}

const incomplete = (target, host, reason, measured = null, current = true, artifacts = []) => ({ target, host, outcome: 'incomplete', reason, measured, current, artifacts });
const judged = (policy, host, value, current, artifacts) => ({ target: policy.id, host, outcome: needPolicy().meets(policy, value) ? 'measured-met' : 'measured-missed', reason: null, measured: value, current, artifacts });
const fresh = (art) => art.report.build?.sourceDigest === art.digest;

/** One (target, host) outcome, derived from the artifacts alone. */
export function outcomeFor(policy, host, own) {
  const first = (id) => own[id][0] ?? null;
  const paths = (...arts) => arts.filter(Boolean).map((a) => a.path);
  switch (policy.id) {
    case 'chatOpenPaint': {
      const a = first('transcript'); if (!a) return incomplete(policy.id, host, 'no-artifact');
      const open = a.report.targets.openPaint, value = Math.max(open.measuredMs, open.coldMs);
      return fresh(a) ? judged(policy, host, value, true, paths(a)) : incomplete(policy.id, host, 'stale-digest', value, false, paths(a));
    }
    case 'search': {
      const a = first('search'); if (!a) return incomplete(policy.id, host, 'no-artifact');
      const value = a.report.target.worstP95Ms;
      return fresh(a) ? judged(policy, host, value, true, paths(a)) : incomplete(policy.id, host, 'stale-digest', value, false, paths(a));
    }
    case 'delivery': {
      const a = first('messages'); if (!a) return incomplete(policy.id, host, 'no-artifact');
      const value = Math.max(a.report.summary.send.maxMs, a.report.summary.receive.maxMs);
      if (!fresh(a)) return incomplete(policy.id, host, 'stale-digest', value, false, paths(a));
      // The relay is an in-process fake: a miss is still a miss, but a hit can never prove "reaches the phone" over a real network.
      return needPolicy().meets(policy, value) ? incomplete(policy.id, host, 'controlled-only', value, true, paths(a)) : judged(policy, host, value, true, paths(a));
    }
    case 'scrolling': {
      const t = first('transcript'), m = first('memory');
      if (!t || !m) return incomplete(policy.id, host, 'no-artifact', null, true, paths(t, m));
      if (m.report.scroll.columns.length !== memoryEv.dataset.columns) return incomplete(policy.id, host, 'harness-failed', null, true, paths(t, m));
      const value = Math.min(t.report.targets.scrolling.measuredFps, m.report.scroll.minMeanFps);
      return fresh(t) && fresh(m) ? judged(policy, host, value, true, paths(t, m)) : incomplete(policy.id, host, 'stale-digest', value, false, paths(t, m));
    }
    case 'startup': {
      const a = first('startup'); if (!a) return incomplete(policy.id, host, 'no-artifact');
      if (!a.report.target.complete) return incomplete(policy.id, host, 'harness-failed', null, true, paths(a));
      // The spec's "mid-range laptop" has no reference machine: the figure is recorded, never a pass on an undefined host.
      return fresh(a) ? incomplete(policy.id, host, 'target-host-undefined', a.report.target.measuredMs, true, paths(a)) : incomplete(policy.id, host, 'stale-digest', a.report.target.measuredMs, false, paths(a));
    }
    case 'memory': {
      const a = first('memory'); if (!a) return incomplete(policy.id, host, 'no-artifact');
      if (a.report.target.outcome !== 'measured') return incomplete(policy.id, host, 'harness-failed', null, true, paths(a));
      return fresh(a) ? judged(policy, host, a.report.target.peakBytes, true, paths(a)) : incomplete(policy.id, host, 'stale-digest', a.report.target.peakBytes, false, paths(a));
    }
    default: throw new Error(`unknown target ${policy.id}`);
  }
}

/** The report for `artifacts`, with its release decision (refused: no approval record exists in this build). `digest` is the report digest (hex). */
export function buildReport({ digest, digests, artifacts, electron }) {
  const { hostIds, parsePerformanceReport, performanceReleaseDecision, performanceTargets, releaseOwner, reportSchema, specConflict, targetHostWorkload } = needPolicy(), outcomes = [];
  // An artifact that records no OS version (the MSGR-14.1 latency artifact) takes it from this report's other artifacts of the same platform and arch.
  const releases = new Map();
  for (const id of sourceIds) for (const a of artifacts[id]) if (a.report.device?.osRelease) releases.set(`${a.report.platform}-${a.report.arch}`, a.report.device.osRelease);
  const where = (a) => hostOf({ platform: a.report.platform, arch: a.report.arch, osRelease: a.report.device?.osRelease ?? releases.get(`${a.report.platform}-${a.report.arch}`), distro: a.report.device?.distro });
  for (const host of hostIds) {
    const own = Object.fromEntries(sourceIds.map((id) => [id, artifacts[id].filter((a) => where(a) === host)]));
    if (sourceIds.every((id) => own[id].length === 0)) { for (const t of performanceTargets) outcomes.push(incomplete(t.id, host, 'host-unavailable')); continue; }
    for (const t of performanceTargets) outcomes.push(outcomeFor(t, host, own));
  }
  const report = { schema: reportSchema, ticket, build: { sourceDigest: digest, electron }, sources: digests, thresholds: performanceTargets, specConflict, workload: targetHostWorkload,
    hosts: hostIds, outcomes, release: { blocked: true, owner: releaseOwner, outstanding: [] } };
  const decision = performanceReleaseDecision(report, undefined, digest);
  return parsePerformanceReport(JSON.stringify({ ...report, release: { blocked: true, owner: releaseOwner, outstanding: decision.outstanding } }));
}

/** A readable rendering for engineering: the conflict, the exact workload, every outcome, and the release decision. */
export function markdown(report) {
  const { performanceReleaseDecision, targetIds } = needPolicy(), decision = performanceReleaseDecision(report, undefined, report.build.sourceDigest), out = [`# Performance report (${report.schema})`, '',
    `Build digest ${report.build.sourceDigest.slice(0, 16)}, Electron ${report.build.electron}. Aggregates: ${sourceIds.map((id) => `${id} ${report.sources[id]}`).join(', ')}.`, '',
    'Every target below is a PROPOSAL pending engineering confirmation. An unavailable host, an undefined reference machine or a controlled-only network is INCOMPLETE, never passed.', '',
    '## Targets', '', '| target | threshold | metric | spec line | producers |', '| --- | --- | --- | --- | --- |',
    ...report.thresholds.map((t) => `| ${t.id} | ${t.comparison} ${t.threshold} ${t.unit}${t.floor === null ? '' : ` (floor ${t.floor})`} | ${t.metric} | ${t.specLine} | ${t.producers.join(', ')} |`), '',
    '## Specification conflict (unresolved)', '', ...report.specConflict.where.map((w) => `- line ${w.line}: "${w.quote}"`), `- unit: ${report.specConflict.unit}`,
    `- decision: ${report.specConflict.decision}; owner ${report.specConflict.owner}`, '',
    '## Target-host workload (for MSGR-16.14-DESKTOP)', '', `Required hosts: ${report.workload.requiredHosts.join(', ')}.`, `Reference machine: ${report.workload.referenceMachine.requirement}.`, '',
    ...targetIds.flatMap((id) => [`### ${id}`, '', ...Object.entries(report.workload[id]).map(([k, v]) => `- ${k}: ${v}`), '']),
    '## Outcomes', '', '| target | host | outcome | reason | measured | digest current |', '| --- | --- | --- | --- | --- | --- |',
    ...report.outcomes.map((o) => `| ${o.target} | ${o.host} | ${o.outcome} | ${o.reason ?? '-'} | ${o.measured ?? '-'} | ${o.current} |`), '',
    '## Release', '', `Blocked; owner ${report.release.owner}. Refusal reasons: ${decision.reasons.join(', ')}. Outstanding: ${report.release.outstanding.length} items.`, ''];
  return out.join('\n');
}
