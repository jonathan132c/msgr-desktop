// MSGR-16.16-DESKTOP AC2: the release-policy CLI (scripts/perf-release-check.mjs, `npm run perf:release-check`) over the retained current report. With the
// PRODUCTION approvals (EMPTY) it REFUSES, listing the closed reasons and outstanding items (no names, no host paths) and exiting 1; a malformed, missing or
// mis-invoked report exits 2; it exits 0 only with injected approvals over complete, current evidence (a controlled fixture, never a release authorization). It is a
// CLI only: it is not wired into the installer or the updater, so `npm run installer` is not refused today (MSGR-16.14-DESKTOP consumes the decision).
// MSGR-11.294-DESKTOP nit 2: the check also OPENS every artifact a report cites and re-derives every outcome, so the allow case needs the `evidence` seam ({ derive, read }) beside
// `approvals`; the production evidence refuses the constructed fixture (its cited test/x/y.json is not there). Tests 1, 2, 3 and 5 are unchanged regression controls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from '../dist/main/performance-policy.js';
import { check } from '../scripts/perf-release-check.mjs';
import { reportDigest } from './fixtures/perf/report-evidence.mjs';

const script = fileURLToPath(new URL('../scripts/perf-release-check.mjs', import.meta.url)), root = fileURLToPath(new URL('../', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', timeout: 60_000 });
const clone = (v) => JSON.parse(JSON.stringify(v));

/** A complete, current, met report for every host and target (a controlled fixture) for the CURRENT report digest. */
const complete = async () => ({ schema: P.reportSchema, ticket: P.ticket, build: { sourceDigest: await reportDigest(), electron: '45.0.0' }, sources: Object.fromEntries(P.sourceIds.map((id) => [id, 'b'.repeat(16)])),
  thresholds: clone(P.performanceTargets), specConflict: clone(P.specConflict), workload: clone(P.targetHostWorkload), hosts: [...P.hostIds],
  outcomes: P.hostIds.flatMap((host) => P.targetIds.map((target) => ({ target, host, outcome: 'measured-met', reason: null, measured: { startup: 1000, chatOpenPaint: 200, scrolling: 60, search: 400, delivery: 800,
    memory: 300_000_000 }[target], current: true, artifacts: ['test/x/y.json'] }))), release: { blocked: true, owner: P.releaseOwner, outstanding: [] } });
const approvals = P.performanceTargets.map((t) => ({ target: t.id, threshold: t.threshold, ...(t.id === 'memory' ? { unit: 'MiB', classification: 'hard-limit' } : {}) }));
const withFile = async (body, fn) => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-perf-release-'));
  try { const file = join(dir, 'report.json'); await writeFile(file, body); return await fn(file); } finally { await rm(dir, { recursive: true, force: true }); }
};

test('npm run perf:release-check over the retained current report REFUSES with exit 1 and lists the closed reasons and outstanding items', () => {
  const r = run();
  assert.equal(r.status, 1, r.stderr); assert.equal(r.stderr, '');
  assert.match(r.stdout, /^perf-release-check: REFUSED \(owner MSGR-16\.14-DESKTOP\)$/m);
  const reasons = /^reasons: (.*)$/m.exec(r.stdout)?.[1].split(', ') ?? [];
  for (const reason of ['threshold-unapproved', 'conflict-unresolved', 'host-missing', 'evidence-incomplete']) assert.ok(reasons.includes(reason), `${reason} in ${reasons}`);
  assert.ok(reasons.every((x) => P.decisionReasons.includes(x)), 'closed words only');
  for (const item of ['threshold:memory', 'conflict:memory', 'host:windows-10', 'host:windows-11', 'host:debian-x64', 'host:ubuntu-x64']) assert.match(r.stdout, new RegExp(`^  - ${item}$`, 'm'));
  assert.doesNotMatch(r.stdout, /allows this release|\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]/);
});

test('the same refusal over the report given as a path argument; no path or name is echoed', async () => {
  const text = await readFile(new URL(`fixtures/perf/retained/${(await reportDigest()).slice(0, 16)}/performance-report.json`, import.meta.url), 'utf8');
  await withFile(text, (file) => {
    const r = run(file);
    assert.equal(r.status, 1); assert.doesNotMatch(r.stdout + r.stderr, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(r.stdout, /conflict:memory/);
  });
});

test('a malformed, wrongly shaped, widened or missing report exits 2 and judges nothing (never a refusal list, never an allow)', async () => {
  const widened = await complete(); widened.thresholds.find((t) => t.id === 'memory').threshold = 800_000_000;
  const status = await complete(); status.status = 'passed';
  for (const body of ['not json', '[]', 'null', JSON.stringify(widened), JSON.stringify(status), JSON.stringify({ ...(await complete()), schema: 'other/1' })]) {
    await withFile(body, (file) => {
      const r = run(file);
      assert.equal(r.status, 2, body.slice(0, 40)); assert.match(r.stderr, /malformed/); assert.equal(r.stdout, '');
    });
  }
  const missing = run(join(tmpdir(), 'msgr-perf-release-does-not-exist.json'));
  assert.equal(missing.status, 2); assert.match(missing.stderr, /no performance report to read/);
  assert.equal(run('a.json', 'b.json').status, 2, 'usage: at most one path');
});

test('check() allows only with injected approvals AND evidence over complete, current evidence; the production approvals, and the production evidence, refuse the very same report', async () => {
  const report = await complete(), body = JSON.stringify(report), evidence = { derive: async () => report.outcomes, read: async () => Buffer.alloc(0) };
  await withFile(body, async (file) => {
    const refused = await check([file], { evidence });
    assert.equal(refused.code, 1); assert.ok(refused.lines.some((l) => /threshold-unapproved/.test(l)));
    const uncited = await check([file], { approvals }); // MSGR-11.294-DESKTOP nit 2: the cited test/x/y.json does not exist, so approvals alone never allow
    assert.equal(uncited.code, 1); assert.ok(uncited.lines.some((l) => /evidence-missing/.test(l)));
    assert.deepEqual(await check([file], { approvals, evidence }), { code: 0, lines: ['perf-release-check: the performance policy allows this release'] });
    assert.equal((await check([file], { approvals: approvals.filter((a) => a.target !== 'startup'), evidence })).code, 1, 'one missing approval refuses again');
  });
  const stale = await complete(); stale.build.sourceDigest = 'f'.repeat(64);
  await withFile(JSON.stringify(stale), async (file) => {
    const r = await check([file], { approvals, evidence });
    assert.equal(r.code, 1); assert.ok(r.lines.includes('  - evidence:report'), 'a report built for other sources is stale even with every approval');
  });
});

test('the check is a CLI only: it is not wired into the installer, the updater or `npm run check`', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['perf:release-check'], 'node scripts/perf-release-check.mjs');
  for (const name of ['check', 'test', 'installer', 'build']) assert.doesNotMatch(pkg.scripts[name], /perf-release-check|perf:release/, name);
  for (const file of ['../scripts/installer.mjs', '../src/main/updater.ts', '../src/main/update-ports.ts', '../src/main/update-boundary.ts', '../src/main/main.ts']) {
    assert.doesNotMatch(await readFile(new URL(file, import.meta.url), 'utf8'), /perf-release-check|performance-policy|performanceReleaseDecision/, file);
  }
});
