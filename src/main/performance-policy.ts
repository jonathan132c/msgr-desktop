/**
 * Performance target policy and release-policy check (MSGR-16.16-DESKTOP), main process only. Pure and structural: no electron import,
 * no clock, nothing logs, frozen returns, fail closed (protection-capability.ts's shape). It is the ONE place the six spec targets, their
 * unresolved conflict and the exact target-host workload live, so a producer, the aggregate report and the release check cannot drift:
 *  - every target is a PROPOSAL (`status: 'proposed'`); thresholdApprovals() is EMPTY here, so nothing is approved and the release
 *    decision always refuses until MSGR-16.14-DESKTOP records an explicit engineering decision (same shape as certifiedRecords());
 *  - the memory budget is a "proposal" in one place of the spec and a "hard limit" in another, with no stated unit (MB or MiB): that
 *    conflict is carried verbatim and stays unresolved until an approval record names a unit AND a classification;
 *  - the decision allows ONLY when every target is approved at its exact threshold, the conflict is resolved, and every required host holds
 *    measured, digest-current evidence that met each target. Unavailable evidence is incomplete and never counted as passed.
 * No capability here crosses to the renderer; no host path, name or secret appears in any type.
 */
export type TargetId = 'startup' | 'chatOpenPaint' | 'scrolling' | 'search' | 'delivery' | 'memory';
export type HostId = 'macos-13-plus' | 'windows-10' | 'windows-11' | 'debian-x64' | 'ubuntu-x64';
export type Unit = 'ms' | 'fps' | 'bytes';
export interface PerformanceTarget {
  readonly id: TargetId; readonly label: string; readonly comparison: '<=' | '<'; readonly threshold: number; readonly unit: Unit;
  readonly floor: number | null; readonly metric: string; readonly specLine: number; readonly producers: readonly string[]; readonly status: 'proposed';
}
export type SourceId = 'search' | 'transcript' | 'messages' | 'startup' | 'memory';
export type Outcome ='measured-met' | 'measured-missed' | 'incomplete';
export type IncompleteReason = 'no-artifact' | 'stale-digest' | 'host-unavailable' | 'harness-failed' | 'controlled-only' | 'target-host-undefined';
export type DecisionReason = 'threshold-unapproved' | 'conflict-unresolved' | 'evidence-missing' | 'evidence-stale' | 'evidence-incomplete' | 'host-missing'
  | 'target-missed' | 'malformed-report';
export interface Approval { readonly target: TargetId; readonly threshold: number; readonly unit?: 'MB' | 'MiB'; readonly classification?: 'hard-limit' | 'proposal' }
export interface TargetOutcome {
  readonly target: TargetId; readonly host: HostId; readonly outcome: Outcome; readonly reason: IncompleteReason | null;
  readonly measured: number | null; readonly current: boolean; readonly artifacts: readonly string[];
}
export interface PerformanceReport {
  readonly schema: typeof reportSchema; readonly ticket: typeof ticket;
  readonly build: { readonly sourceDigest: string; readonly electron: string };
  /** The digest16 of each producer's evidence set this report aggregated (other sources mean another set). */
  readonly sources: Readonly<Record<SourceId, string>>;
  readonly thresholds: readonly PerformanceTarget[]; readonly specConflict: SpecConflict; readonly workload: TargetHostWorkload;
  readonly hosts: readonly HostId[]; readonly outcomes: readonly TargetOutcome[];
  readonly release: { readonly blocked: true; readonly owner: typeof releaseOwner; readonly outstanding: readonly string[] };
}
export interface SpecConflict {
  readonly where: readonly { readonly line: number; readonly quote: string }[]; readonly unit: string; readonly decision: 'unresolved'; readonly owner: typeof releaseOwner;
}
export interface TargetHostWorkload {
  readonly requiredHosts: readonly HostId[]; readonly referenceMachine: { readonly requirement: string; readonly status: 'undefined' };
  readonly startup: Readonly<Record<string, string | number>>; readonly memory: Readonly<Record<string, string | number>>; readonly scrolling: Readonly<Record<string, string | number>>;
  readonly search: Readonly<Record<string, string | number>>; readonly chatOpenPaint: Readonly<Record<string, string | number>>; readonly delivery: Readonly<Record<string, string | number>>;
}
export interface ReleaseDecision { readonly allow: boolean; readonly reasons: readonly DecisionReason[]; readonly outstanding: readonly string[]; readonly owner: typeof releaseOwner }

export const reportSchema = 'msgr-performance-report/1', ticket = 'MSGR-16.16-DESKTOP', releaseOwner = 'MSGR-16.14-DESKTOP';
export const targetIds: readonly TargetId[] = Object.freeze(['startup', 'chatOpenPaint', 'scrolling', 'search', 'delivery', 'memory']);
export const hostIds: readonly HostId[] = Object.freeze(['macos-13-plus', 'windows-10', 'windows-11', 'debian-x64', 'ubuntu-x64']);
export const sourceIds: readonly SourceId[] = Object.freeze(['search', 'transcript', 'messages', 'startup', 'memory']);
export const incompleteReasons: readonly IncompleteReason[] = Object.freeze(['no-artifact', 'stale-digest', 'host-unavailable', 'harness-failed', 'controlled-only', 'target-host-undefined']);
export const decisionReasons: readonly DecisionReason[] = Object.freeze(['threshold-unapproved', 'conflict-unresolved', 'evidence-missing', 'evidence-stale', 'evidence-incomplete',
  'host-missing', 'target-missed', 'malformed-report']);

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object') { for (const inner of Object.values(value)) deepFreeze(inner); Object.freeze(value); }
  return value;
};

/** The six targets, exactly as the spec's proposals (docs/product/desktop-spec.md, lines 320-334); a producer copies none of these figures. */
export const performanceTargets: readonly PerformanceTarget[] = deepFreeze([
  { id: 'startup', label: 'Startup', comparison: '<=', threshold: 1500, unit: 'ms', floor: null, specLine: 324, producers: ['MSGR-16.16-DESKTOP'], status: 'proposed',
    metric: 'process spawn to the chat list visible (measured layout, not element presence), p95 over warm launches; the first launch of a session is reported apart' },
  { id: 'chatOpenPaint', label: 'Chat with 10,000 messages paints', comparison: '<=', threshold: 300, unit: 'ms', floor: null, specLine: 326, producers: ['MSGR-13.10-DESKTOP'], status: 'proposed',
    metric: 'row click to the presented frame, warm p95 and the cold first open both judged (MSGR-13.10 artifact)' },
  { id: 'scrolling', label: 'Scrolling holds 60 fps in every multi-chat window', comparison: '<=', threshold: 60, unit: 'fps', floor: 59, specLine: 326, producers: ['MSGR-13.10-DESKTOP', 'MSGR-16.16-DESKTOP'], status: 'proposed',
    metric: 'mean frames per second over a programmatic scroll, met at the 59 fps floor of a perfect 60 Hz trace; the single-column run (13.10) AND each of three columns (16.16)' },
  { id: 'search', label: 'On-device search over 100,000 messages', comparison: '<=', threshold: 500, unit: 'ms', floor: null, specLine: 328, producers: ['MSGR-13.3-DESKTOP'], status: 'proposed',
    metric: 'worst warm p95 over the named queries (MSGR-13.3 artifact)' },
  { id: 'delivery', label: 'A message sent while both devices are online reaches the phone', comparison: '<=', threshold: 1000, unit: 'ms', floor: null, specLine: 330, producers: ['MSGR-14.1-DESKTOP'], status: 'proposed',
    metric: 'send and receive maximum over the controlled relay (MSGR-14.1 artifact); the clause "reaches the phone" over a real network is never measured here' },
  { id: 'memory', label: 'Memory with 3 windows open and media loaded', comparison: '<', threshold: 400_000_000, unit: 'bytes', floor: null, specLine: 334, producers: ['MSGR-16.16-DESKTOP'], status: 'proposed',
    metric: 'peak total working set over every Electron process (app.getAppMetrics), three media-loaded columns and the viewer open, strictly below 400,000,000 bytes (the MiB figure is recorded too)' },
] as PerformanceTarget[]);

/** The original specification conflict, verbatim; unresolved until engineering decides (MSGR-16.14-DESKTOP). */
export const specConflict: SpecConflict = deepFreeze({
  where: [{ line: 320, quote: 'Targets are proposals to confirm with engineering; none has been measured yet.' },
    { line: 334, quote: 'Under 400 MB with 3 windows open and media loaded.' },
    { line: 370, quote: 'so the 400 MB budget above stays a hard limit.' }],
  unit: 'The spec does not say whether "MB" is 10^6 or 2^20 bytes: the harness judges strictly below 400,000,000 bytes and records the MiB figure too.',
  decision: 'unresolved', owner: releaseOwner });

/** The exact target-host workload MSGR-16.14-DESKTOP must run; every figure is the constant a producer measured with. */
export const targetHostWorkload: TargetHostWorkload = deepFreeze({
  requiredHosts: [...hostIds],
  referenceMachine: { requirement: 'The spec says "a mid-range laptop" and defines no reference machine; engineering must name one, and the startup target stays target-host-undefined until it does', status: 'undefined' },
  startup: { seed: 0x1610, chats: 40, firstLaunches: 1, warmLaunches: 20, window: '1120x760 (the production window)', freshProcessAndProfile: 'every launch',
    visible: 'chat rows listed AND a measured rect (height > 0, inside the viewport) with the onboarding route hidden', coldAfterReboot: 'not measured by the harness: the attended run must reboot first' },
  memory: { seed: 0x1611, columns: 3, chatsOnePerColumn: 3, imagesPerColumn: 4, textMessagesPerChat: 40, imageWidth: 800, imageHeight: 600, windowWidth: 1700, windowHeight: 900,
    states: 'thumbnails loaded; image viewer open on one image', samplesPerState: 12, sampleIntervalMs: 250, judged: 'peak total working set strictly below 400,000,000 bytes' },
  scrolling: { singleColumnPasses: 5, singleColumnFrames: 240, perColumnFrames: 240, columns: 3, floorFps: 59, source: 'MSGR-13.10 single column and MSGR-16.16 each of three columns' },
  search: { seed: 0x13033, messages: 100_000, conversations: 200, runsPerQuery: 40, source: 'MSGR-13.3' },
  chatOpenPaint: { seed: 0x1310, messages: 10_000, opens: 41, firstOpenCold: 'reported apart and judged too', window: '1280x800', source: 'MSGR-13.10' },
  delivery: { runs: 20, network: 'controlled in-process relay; the attended run needs a real phone on a real network', source: 'MSGR-14.1' },
} as TargetHostWorkload);

/** The engineering approval records MSGR-16.14-DESKTOP will own. Empty in this build: nothing is approved, so nothing is allowed. */
const noApprovals: readonly Approval[] = Object.freeze([]);
export const thresholdApprovals = (): readonly Approval[] => noApprovals;

// ---- strict parser -------------------------------------------------------------------------------------------------------------------
const refuse = (): never => { throw new Error('performance report refused'); };
const record = (value: unknown, keys: readonly string[]): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return refuse();
  const have = Object.keys(value as object);
  return have.length === keys.length && keys.every((key) => have.includes(key)) ? value as Record<string, unknown> : refuse();
};
const oneOf = <T extends string>(value: unknown, set: readonly T[]): T => (set as readonly unknown[]).includes(value) ? value as T : refuse();
const text = (value: unknown, pattern: RegExp, max = 200): string => typeof value === 'string' && value.length > 0 && value.length <= max && pattern.test(value) ? value : refuse();
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const artifactPath = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._\-/]+$/;

/** Strict, fail-closed reader of a retained report: exact fields, closed words; thresholds, conflict and workload must equal the policy's own (a widening is refused). */
export function parsePerformanceReport(input: unknown): PerformanceReport {
  let value = input;
  if (typeof input === 'string') { try { value = JSON.parse(input); } catch { refuse(); } }
  const r = record(value, ['schema', 'ticket', 'build', 'sources', 'thresholds', 'specConflict', 'workload', 'hosts', 'outcomes', 'release']);
  if (r.schema !== reportSchema || r.ticket !== ticket) refuse();
  const b = record(r.build, ['sourceDigest', 'electron']), src = record(r.sources, sourceIds);
  if (!same(r.thresholds, performanceTargets) || !same(r.specConflict, specConflict) || !same(r.workload, targetHostWorkload) || !same(r.hosts, hostIds)) refuse();
  if (!Array.isArray(r.outcomes) || r.outcomes.length > targetIds.length * hostIds.length) refuse();
  const seen = new Set<string>();
  const outcomes = (r.outcomes as unknown[]).map((raw): TargetOutcome => {
    const o = record(raw, ['target', 'host', 'outcome', 'reason', 'measured', 'current', 'artifacts']);
    const target = oneOf(o.target, targetIds), host = oneOf(o.host, hostIds), outcome = oneOf<Outcome>(o.outcome, ['measured-met', 'measured-missed', 'incomplete']);
    const reason = o.reason === null ? null : oneOf(o.reason, incompleteReasons);
    const measured = o.measured === null ? null : typeof o.measured === 'number' && Number.isFinite(o.measured) && o.measured >= 0 ? o.measured : refuse();
    if ((outcome === 'incomplete') !== (reason !== null) || (outcome !== 'incomplete' && measured === null) || typeof o.current !== 'boolean') refuse();
    if (!Array.isArray(o.artifacts) || o.artifacts.length > 4) refuse();
    if (seen.has(`${target}:${host}`)) refuse();
    seen.add(`${target}:${host}`);
    return { target, host, outcome, reason, measured, current: o.current as boolean, artifacts: (o.artifacts as unknown[]).map((a) => text(a, artifactPath)) };
  });
  const rel = record(r.release, ['blocked', 'owner', 'outstanding']);
  if (rel.blocked !== true || rel.owner !== releaseOwner || !Array.isArray(rel.outstanding) || rel.outstanding.length > 200) refuse();
  return deepFreeze({ schema: reportSchema, ticket, build: { sourceDigest: text(b.sourceDigest, /^[0-9a-f]{64}$/, 64), electron: text(b.electron, /^[^\u0000-\u001f]+$/, 64) },
    sources: Object.fromEntries(sourceIds.map((id) => [id, text(src[id], /^[0-9a-f]{16}$/, 16)])) as Record<SourceId, string>,
    thresholds: performanceTargets, specConflict, workload: targetHostWorkload, hosts: hostIds, outcomes,
    release: { blocked: true, owner: releaseOwner, outstanding: (rel.outstanding as unknown[]).map((o) => text(o, /^[A-Za-z0-9:.-]+$/, 80)) } });
}

// ---- decision ------------------------------------------------------------------------------------------------------------------------
/** Does `value` meet `target`'s threshold (the comparison and the fps floor are the policy's, never a producer's)? */
export const meets = (target: PerformanceTarget, value: number): boolean => target.floor !== null ? value >= target.floor : target.comparison === '<' ? value < target.threshold : value <= target.threshold;

/**
 * May a release proceed on this report? Allowed only when every target holds an approval at its exact threshold, the memory conflict is
 * approved with a unit AND a classification, and every required host has measured, digest-current evidence that met each target. Every
 * refusal is listed: `reasons` are the closed words, `outstanding` the `<kind>:<target>[:<host>]` items. A report that does not parse
 * is `malformed-report` and nothing else is read. `currentDigest`, when given, must equal the report's own source digest.
 */
export function performanceReleaseDecision(report: unknown, approvals: readonly Approval[] = thresholdApprovals(), currentDigest?: string): ReleaseDecision {
  const reasons = new Set<DecisionReason>(), outstanding: string[] = [];
  const add = (reason: DecisionReason, item: string) => { reasons.add(reason); outstanding.push(item); };
  let parsed: PerformanceReport;
  try { parsed = parsePerformanceReport(report); } catch { return Object.freeze({ allow: false, reasons: Object.freeze(['malformed-report'] as DecisionReason[]), outstanding: Object.freeze([]), owner: releaseOwner }); }
  const approved = (target: PerformanceTarget) => approvals.some((a) => a.target === target.id && a.threshold === target.threshold);
  for (const target of performanceTargets) if (!approved(target)) add('threshold-unapproved', `threshold:${target.id}`);
  const memory = approvals.find((a) => a.target === 'memory');
  if (!memory || (memory.unit !== 'MB' && memory.unit !== 'MiB') || (memory.classification !== 'hard-limit' && memory.classification !== 'proposal')) add('conflict-unresolved', 'conflict:memory');
  if (currentDigest !== undefined && parsed.build.sourceDigest !== currentDigest) add('evidence-stale', 'evidence:report');
  for (const host of hostIds) {
    const own = parsed.outcomes.filter((o) => o.host === host);
    if (own.every((o) => o.reason === 'host-unavailable') && own.length > 0) { add('host-missing', `host:${host}`); continue; }
    for (const target of performanceTargets) {
      const found = own.find((o) => o.target === target.id), item = `${target.id}:${host}`;
      if (!found) add('evidence-missing', `evidence:${item}`);
      else if (found.outcome === 'incomplete') {
        if (found.reason === 'host-unavailable') add('host-missing', `host:${host}`);
        else if (found.reason === 'no-artifact') add('evidence-missing', `evidence:${item}`);
        else if (found.reason === 'stale-digest') add('evidence-stale', `evidence:${item}`);
        else add('evidence-incomplete', `evidence:${item}`);
      } else if (!found.current) add('evidence-stale', `evidence:${item}`);
      else if (found.outcome === 'measured-missed' || found.measured === null || !meets(target, found.measured)) add('target-missed', `target:${item}`);
    }
  }
  return Object.freeze({ allow: reasons.size === 0, reasons: Object.freeze(decisionReasons.filter((r) => reasons.has(r))), outstanding: Object.freeze([...new Set(outstanding)]), owner: releaseOwner });
}
