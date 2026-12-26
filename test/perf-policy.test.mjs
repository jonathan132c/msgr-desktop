// MSGR-16.16-DESKTOP AC1 / AC2: the performance policy (src/main/performance-policy.ts) as a pure module: the six proposed targets pinned EXACTLY (a
// widened threshold goes red), the unresolved memory conflict and the target-host workload carried verbatim, an EMPTY approval list, and a release
// decision that refuses every unresolved approval and every missing, stale, incomplete or missed piece of evidence, each closed reason proven by its own
// controlled fixture. The allow path is proven ONLY with injected approvals over complete controlled evidence: it shows the rule is satisfiable without
// production ever holding an approval, and it authorizes no release. Nothing here times anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../dist/main/performance-policy.js';
import * as startupEv from './fixtures/perf/startup-evidence.mjs';
import * as memoryEv from './fixtures/perf/memory-evidence.mjs';

const clone = (v) => JSON.parse(JSON.stringify(v));
const measuredValue = { startup: 1000, chatOpenPaint: 200, scrolling: 60, search: 400, delivery: 800, memory: 300_000_000 };
/** A COMPLETE, current, measured-and-met report for every required host and target (a controlled fixture, never evidence). */
const complete = () => ({ schema: P.reportSchema, ticket: P.ticket, build: { sourceDigest: 'a'.repeat(64), electron: '45.0.0' }, sources: Object.fromEntries(P.sourceIds.map((id) => [id, 'b'.repeat(16)])),
  thresholds: clone(P.performanceTargets), specConflict: clone(P.specConflict), workload: clone(P.targetHostWorkload), hosts: [...P.hostIds],
  outcomes: P.hostIds.flatMap((host) => P.targetIds.map((target) => ({ target, host, outcome: 'measured-met', reason: null, measured: measuredValue[target], current: true, artifacts: ['test/x/y.json'] }))),
  release: { blocked: true, owner: P.releaseOwner, outstanding: [] } });
const approvals = () => P.performanceTargets.map((t) => ({ target: t.id, threshold: t.threshold, ...(t.id === 'memory' ? { unit: 'MiB', classification: 'hard-limit' } : {}) }));
const decide = (report, given = approvals(), digest) => P.performanceReleaseDecision(report, given, digest);
const only = (decision, ...reasons) => { assert.deepEqual([...decision.reasons], reasons, JSON.stringify(decision)); assert.equal(decision.allow, false); };
const edit = (fn) => { const r = complete(); fn(r); return r; };
const set = (r, target, host, patch) => { Object.assign(r.outcomes.find((o) => o.target === target && o.host === host), patch); };

test('the six targets are the spec\'s proposals, pinned exactly and deep-frozen (a widened threshold goes red)', () => {
  assert.deepEqual(P.performanceTargets.map((t) => [t.id, t.comparison, t.threshold, t.unit, t.floor, t.status]), [
    ['startup', '<=', 1500, 'ms', null, 'proposed'], ['chatOpenPaint', '<=', 300, 'ms', null, 'proposed'], ['scrolling', '<=', 60, 'fps', 59, 'proposed'],
    ['search', '<=', 500, 'ms', null, 'proposed'], ['delivery', '<=', 1000, 'ms', null, 'proposed'], ['memory', '<', 400_000_000, 'bytes', null, 'proposed']]);
  assert.deepEqual([...P.targetIds], P.performanceTargets.map((t) => t.id));
  assert.ok(Object.isFrozen(P.performanceTargets) && P.performanceTargets.every((t) => Object.isFrozen(t) && Object.isFrozen(t.producers)));
  assert.deepEqual(P.performanceTargets.map((t) => [t.id, t.producers]), [['startup', ['MSGR-16.16-DESKTOP']], ['chatOpenPaint', ['MSGR-13.10-DESKTOP']],
    ['scrolling', ['MSGR-13.10-DESKTOP', 'MSGR-16.16-DESKTOP']], ['search', ['MSGR-13.3-DESKTOP']], ['delivery', ['MSGR-14.1-DESKTOP']], ['memory', ['MSGR-16.16-DESKTOP']]]);
});

test('the comparison is the policy\'s: the fps floor is 59, the memory budget is STRICTLY below 400,000,000 bytes, every other figure is at most its threshold', () => {
  const t = Object.fromEntries(P.performanceTargets.map((x) => [x.id, x]));
  assert.deepEqual([P.meets(t.scrolling, 59), P.meets(t.scrolling, 58.99), P.meets(t.scrolling, 119)], [true, false, true]);
  assert.deepEqual([P.meets(t.memory, 399_999_999), P.meets(t.memory, 400_000_000), P.meets(t.memory, 419_430_400)], [true, false, false], '400 MB judged strictly below; the MiB reading (419,430,400) is not a loophole');
  assert.deepEqual([P.meets(t.startup, 1500), P.meets(t.startup, 1500.01), P.meets(t.search, 500), P.meets(t.delivery, 1000.5), P.meets(t.chatOpenPaint, 300)], [true, false, true, false, true]);
});

test('the specification conflict is carried verbatim, unresolved, with its owner and the unit ambiguity', () => {
  assert.deepEqual(P.specConflict.where.map((w) => w.line), [320, 334, 370]);
  assert.match(P.specConflict.where[0].quote, /^Targets are proposals to confirm with engineering/);
  assert.match(P.specConflict.where[1].quote, /Under 400 MB with 3 windows open and media loaded/);
  assert.match(P.specConflict.where[2].quote, /400 MB budget above stays a hard limit/);
  assert.match(P.specConflict.unit, /10\^6 or 2\^20/); assert.equal(P.specConflict.decision, 'unresolved'); assert.equal(P.specConflict.owner, 'MSGR-16.14-DESKTOP');
});

test('the target-host workload names the 16.14 matrix and an UNDEFINED reference machine, and equals the constants the producers measure with', () => {
  const w = P.targetHostWorkload;
  assert.deepEqual([...w.requiredHosts], ['macos-13-plus', 'windows-10', 'windows-11', 'debian-x64', 'ubuntu-x64']);
  assert.equal(w.referenceMachine.status, 'undefined'); assert.match(w.referenceMachine.requirement, /mid-range laptop/);
  assert.deepEqual([w.startup.seed, w.startup.chats, w.startup.firstLaunches, w.startup.warmLaunches], [startupEv.dataset.seed, startupEv.dataset.chats, startupEv.launches.first, startupEv.launches.warm]);
  const m = memoryEv.dataset;
  assert.deepEqual([w.memory.seed, w.memory.columns, w.memory.chatsOnePerColumn, w.memory.imagesPerColumn, w.memory.textMessagesPerChat, w.memory.imageWidth, w.memory.imageHeight, w.memory.windowWidth,
    w.memory.windowHeight, w.memory.samplesPerState, w.memory.sampleIntervalMs], [m.seed, m.columns, m.columns, m.imagesPerColumn, m.textMessagesPerChat, m.image.width, m.image.height,
    memoryEv.windowSize.width, memoryEv.windowSize.height, memoryEv.sampling.samples, memoryEv.sampling.intervalMs]);
  assert.equal(w.scrolling.perColumnFrames, memoryEv.scrollFrames); assert.equal(w.scrolling.floorFps, P.performanceTargets.find((t) => t.id === 'scrolling').floor);
  assert.ok(Object.isFrozen(w) && Object.isFrozen(w.memory));
});

test('thresholdApprovals() is EMPTY and frozen: nothing is approved in this build', () => {
  assert.deepEqual(P.thresholdApprovals(), []); assert.ok(Object.isFrozen(P.thresholdApprovals())); assert.equal(P.thresholdApprovals(), P.thresholdApprovals());
  assert.throws(() => P.thresholdApprovals().push({ target: 'memory', threshold: 1 }), TypeError);
});

test('with the production (empty) approvals even COMPLETE, current, met evidence is refused: threshold-unapproved and conflict-unresolved, and nothing else', () => {
  const d = P.performanceReleaseDecision(complete());
  only(d, 'threshold-unapproved', 'conflict-unresolved');
  assert.equal(d.owner, 'MSGR-16.14-DESKTOP');
  assert.deepEqual(d.outstanding.filter((o) => o.startsWith('threshold:')), P.targetIds.map((id) => `threshold:${id}`));
  assert.ok(d.outstanding.includes('conflict:memory'));
});

test('the allow path exists only for injected approvals over complete evidence (the rule is satisfiable; production never holds an approval)', () => {
  const d = decide(complete(), approvals(), 'a'.repeat(64));
  assert.deepEqual([d.allow, [...d.reasons], [...d.outstanding]], [true, [], []]);
  assert.equal(P.performanceReleaseDecision(complete()).allow, false, 'the production approvals still refuse the very same evidence');
});

test('threshold-unapproved: a target with no approval, or an approval at another (widened) threshold, is refused', () => {
  const without = approvals().filter((a) => a.target !== 'search');
  const d = decide(complete(), without); only(d, 'threshold-unapproved'); assert.deepEqual([...d.outstanding], ['threshold:search']);
  const widened = approvals().map((a) => (a.target === 'startup' ? { ...a, threshold: 3000 } : a));
  const w = decide(complete(), widened); only(w, 'threshold-unapproved'); assert.deepEqual([...w.outstanding], ['threshold:startup']);
});

test('conflict-unresolved: the memory approval must carry BOTH a unit (MB | MiB) and a classification (hard-limit | proposal)', () => {
  const memory = (patch) => approvals().map((a) => (a.target === 'memory' ? { target: 'memory', threshold: a.threshold, ...patch } : a));
  for (const patch of [{}, { unit: 'MiB' }, { classification: 'hard-limit' }, { unit: 'GB', classification: 'hard-limit' }, { unit: 'MB', classification: 'maybe' }]) {
    const d = decide(complete(), memory(patch)); only(d, 'conflict-unresolved'); assert.deepEqual([...d.outstanding], ['conflict:memory'], JSON.stringify(patch));
  }
  assert.equal(decide(complete(), memory({ unit: 'MB', classification: 'proposal' })).allow, true);
});

test('evidence-missing: no outcome for a required target on a required host, or reason no-artifact', () => {
  const dropped = edit((r) => { r.outcomes = r.outcomes.filter((o) => !(o.target === 'memory' && o.host === 'windows-10')); });
  const d = decide(dropped); only(d, 'evidence-missing'); assert.deepEqual([...d.outstanding], ['evidence:memory:windows-10']);
  const absent = edit((r) => set(r, 'search', 'debian-x64', { outcome: 'incomplete', reason: 'no-artifact', measured: null, artifacts: [] }));
  const a = decide(absent); only(a, 'evidence-missing'); assert.deepEqual([...a.outstanding], ['evidence:search:debian-x64']);
});

test('evidence-stale: an outcome of other sources, reason stale-digest, or a report whose digest is not the current one', () => {
  const old = edit((r) => set(r, 'delivery', 'macos-13-plus', { current: false }));
  const d = decide(old); only(d, 'evidence-stale'); assert.deepEqual([...d.outstanding], ['evidence:delivery:macos-13-plus']);
  const reason = edit((r) => set(r, 'delivery', 'macos-13-plus', { outcome: 'incomplete', reason: 'stale-digest', current: false }));
  only(decide(reason), 'evidence-stale');
  const fresh = decide(complete(), approvals(), 'c'.repeat(64)); only(fresh, 'evidence-stale'); assert.deepEqual([...fresh.outstanding], ['evidence:report']);
});

test('evidence-incomplete: controlled-only, target-host-undefined and harness-failed are never counted as passed', () => {
  for (const reason of ['controlled-only', 'target-host-undefined', 'harness-failed']) {
    const r = edit((x) => set(x, 'delivery', 'macos-13-plus', { outcome: 'incomplete', reason, measured: 800 }));
    const d = decide(r); only(d, 'evidence-incomplete'); assert.deepEqual([...d.outstanding], ['evidence:delivery:macos-13-plus'], reason);
  }
});

test('host-missing: a required host with no evidence at all (host-unavailable) is refused, once per host', () => {
  const r = edit((x) => { for (const o of x.outcomes.filter((v) => v.host === 'windows-11')) Object.assign(o, { outcome: 'incomplete', reason: 'host-unavailable', measured: null, artifacts: [] }); });
  const d = decide(r); only(d, 'host-missing'); assert.deepEqual([...d.outstanding], ['host:windows-11']);
});

test('target-missed: a recorded miss, and a figure over the threshold even when the outcome claims it was met (re-derived, never trusted)', () => {
  const missed = edit((r) => set(r, 'startup', 'ubuntu-x64', { outcome: 'measured-missed', measured: 4000 }));
  const d = decide(missed); only(d, 'target-missed'); assert.deepEqual([...d.outstanding], ['target:startup:ubuntu-x64']);
  const lying = edit((r) => set(r, 'memory', 'macos-13-plus', { outcome: 'measured-met', measured: 400_000_000 }));
  const l = decide(lying); only(l, 'target-missed'); assert.deepEqual([...l.outstanding], ['target:memory:macos-13-plus'], 'exactly 400,000,000 bytes is not strictly below it');
  const slow = edit((r) => set(r, 'scrolling', 'macos-13-plus', { outcome: 'measured-met', measured: 40 }));
  only(decide(slow), 'target-missed');
});

test('malformed-report: an unknown key, a wrong schema, a widened threshold, an altered conflict or workload, an unknown host or target, a duplicate pair, a bad value', () => {
  const bad = {
    'not an object': 'null', 'unknown top-level key': edit((r) => { r.status = 'passed'; }), 'wrong schema': edit((r) => { r.schema = 'msgr-performance-report/2'; }),
    'widened threshold': edit((r) => { r.thresholds.find((t) => t.id === 'memory').threshold = 800_000_000; }), 'a target\'s status upgraded': edit((r) => { r.thresholds[0].status = 'approved'; }),
    'conflict resolved by the report': edit((r) => { r.specConflict.decision = 'resolved'; }), 'workload edited': edit((r) => { r.workload.startup.chats = 4; }),
    'unknown host': edit((r) => { r.outcomes[0].host = 'macos-12'; }), 'unknown target': edit((r) => { r.outcomes[0].target = 'battery'; }),
    'duplicate pair': edit((r) => { r.outcomes.push({ ...r.outcomes[0] }); }), 'met without a figure': edit((r) => { r.outcomes[0].measured = null; }),
    'incomplete without a reason': edit((r) => { set(r, 'search', 'windows-10', { outcome: 'incomplete', reason: null }); }), 'a made-up reason': edit((r) => { set(r, 'search', 'windows-10', { outcome: 'incomplete', reason: 'vibes' }); }),
    'negative figure': edit((r) => { r.outcomes[0].measured = -1; }), 'absolute artifact path': edit((r) => { r.outcomes[0].artifacts = ['/Users/someone/report.json']; }),
    'release not blocked': edit((r) => { r.release.blocked = false; }), 'another owner': edit((r) => { r.release.owner = 'someone-else'; }), 'short digest': edit((r) => { r.build.sourceDigest = 'abc'; }),
    'unknown source': edit((r) => { r.sources.battery = 'a'.repeat(16); }),
  };
  for (const [name, report] of Object.entries(bad)) {
    const d = typeof report === 'string' ? P.performanceReleaseDecision(report, approvals()) : decide(report);
    assert.deepEqual([...d.reasons], ['malformed-report'], name); assert.deepEqual([...d.outstanding], [], name); assert.equal(d.allow, false, name);
    assert.throws(() => P.parsePerformanceReport(report), /performance report refused/, name);
  }
  assert.throws(() => P.parsePerformanceReport(undefined), /performance report refused/);
  assert.doesNotThrow(() => P.parsePerformanceReport(JSON.stringify(complete())), 'the controlled fixture itself parses');
  // The report carries its own decision's outstanding items back through the strict parser (camelCase ids included: `chatOpenPaint`).
  const own = P.performanceReleaseDecision(complete());
  assert.ok(own.outstanding.some((item) => /[A-Z]/.test(item)), 'the refusal names a camelCase target');
  assert.doesNotThrow(() => P.parsePerformanceReport({ ...complete(), release: { blocked: true, owner: P.releaseOwner, outstanding: [...own.outstanding, 'evidence:chatOpenPaint:macos-13-plus'] } }));
});

test('a decision names closed reasons and `<kind>:<target>[:<host>]` items only: no name, no host path, no figure', () => {
  const d = P.performanceReleaseDecision(edit((r) => { set(r, 'memory', 'macos-13-plus', { outcome: 'measured-missed', measured: 5e8 }); }));
  assert.ok(d.reasons.every((reason) => P.decisionReasons.includes(reason)));
  assert.ok(d.outstanding.every((item) => /^[a-z]+:[A-Za-z0-9.-]+(:[a-z0-9-]+)?$/.test(item)), JSON.stringify(d.outstanding));
  assert.doesNotMatch(JSON.stringify(d), /\/Users\/|\/home\/|[A-Z]:\\|5e\+?8|500000000/);
  assert.ok(Object.isFrozen(d) && Object.isFrozen(d.reasons) && Object.isFrozen(d.outstanding));
});
