// MSGR-11.294-DESKTOP (review nits of MSGR-16.16-DESKTOP). Nit 1: the TIMED startup child (test/perf/startup.mjs) imported perfSecretStore from seed.mjs, whose static imports
// pull the sync / provisioning / attachments test harness (and phone.mjs's top-level file reads) into the spawn-to-visible window; the wrap now lives in the dependency-free
// fixtures/perf/secret-store.mjs. Nit 2: scripts/perf-release-check.mjs took a caller-supplied report's evidence on trust; it now OPENS every cited artifact and re-derives every
// outcome. Nit 3: CHAT-LIST-VISIBLE is printed after the renderer-to-main reply hop; the hop is named as a gap, its in-child part is recorded (marks.frameMs), and removing it is
// DECLINED in a source comment at the stdout write. N1a / N1c / N2a / N2c / N2d / N3a / N3c need no artifact; N2b and N3b read the retained evidence the gate's heal writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from '../dist/main/performance-policy.js';
import { check } from '../scripts/perf-release-check.mjs';
import { digestDir } from './evidence-dir.mjs';
import { reportDigest, reportFile, retainedDir as reportRetained } from './fixtures/perf/report-evidence.mjs';
import { namedGaps, retainedDir as startupRetained, startupDigest, startupSources } from './fixtures/perf/startup-evidence.mjs';

const root = new URL('../', import.meta.url), here = fileURLToPath(root);
const clone = (v) => JSON.parse(JSON.stringify(v));
const approvals = P.performanceTargets.map((t) => ({ target: t.id, threshold: t.threshold, ...(t.id === 'memory' ? { unit: 'MiB', classification: 'hard-limit' } : {}) }));
const complete = async (artifacts = ['test/x/y.json']) => ({ schema: P.reportSchema, ticket: P.ticket, build: { sourceDigest: await reportDigest(), electron: '45.0.0' }, sources: Object.fromEntries(P.sourceIds.map((id) => [id, 'b'.repeat(16)])),
  thresholds: clone(P.performanceTargets), specConflict: clone(P.specConflict), workload: clone(P.targetHostWorkload), hosts: [...P.hostIds],
  outcomes: P.hostIds.flatMap((host) => P.targetIds.map((target) => ({ target, host, outcome: 'measured-met', reason: null, measured: { startup: 1000, chatOpenPaint: 200, scrolling: 60, search: 400, delivery: 800,
    memory: 300_000_000 }[target], current: true, artifacts }))), release: { blocked: true, owner: P.releaseOwner, outstanding: [] } });
const withFile = async (body, fn) => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-perf-nits-'));
  try { const file = join(dir, 'report.json'); await writeFile(file, body); return await fn(file); } finally { await rm(dir, { recursive: true, force: true }); }
};
const reasonsOf = (r) => /^reasons: (.*)$/m.exec(r.lines.join('\n'))?.[1].split(', ') ?? [];
const allow = 'perf-release-check: the performance policy allows this release';

// ---- Nit 1: the timed child's module graph ----
const specifiers = (text) => [...text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2]);
/** Every repo-relative test/ file the static imports of `entry` reach (dist/ is the production build and is not walked). */
async function reach(entry) {
  const seen = new Set(), queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !file.startsWith('test/')) continue;
    seen.add(file);
    for (const s of specifiers(await readFile(new URL(file, root), 'utf8'))) if (s.startsWith('.')) queue.push(new URL(s, new URL(file, root)).href.slice(root.href.length));
  }
  return seen;
}

test('MSGR-11.294 N1a: the timed startup child never statically reaches seed.mjs or the sync / provisioning / attachments harness', async () => {
  const graph = [...await reach('test/perf/startup.mjs')];
  assert.ok(graph.includes('test/perf/startup.mjs') && graph.includes('test/fixtures/perf/startup-evidence.mjs'), `the walk reached the child's own imports: ${graph}`);
  for (const file of graph) assert.doesNotMatch(file, /fixtures\/perf\/seed\.mjs|fixtures\/(sync|provisioning|attachments)\//, `${file} is test harness the production launch never loads`);
});

test('MSGR-11.294 N1b: secret-store.mjs imports only node: builtins, and seed.mjs re-exports the very same wrap', async () => {
  const { perfSecretStore } = await import('./fixtures/perf/secret-store.mjs'), seed = await import('./fixtures/perf/seed.mjs');
  const source = await readFile(new URL('test/fixtures/perf/secret-store.mjs', root), 'utf8');
  assert.ok(specifiers(source).length > 0 && specifiers(source).every((s) => s.startsWith('node:')), `imports: ${specifiers(source)}`);
  assert.equal(seed.perfSecretStore, perfSecretStore);
  const key = Buffer.alloc(32, 7), one = perfSecretStore(), other = seed.perfSecretStore();
  assert.equal(await one.availability(), 'available');
  assert.deepEqual(await other.unwrapKey(await one.wrapKey(key)), key, 'a key wrapped by one unwraps under the other');
});

test('MSGR-11.294 N1c: the startup digest covers secret-store.mjs, the file the child now reads its key wrap from', () => {
  assert.ok(startupSources.includes('test/fixtures/perf/secret-store.mjs'));
});

// ---- Nit 2: the release check re-derives what a caller-supplied report cites ----
test('MSGR-11.294 N2a: a hand-written report citing an artifact that does not exist is refused with evidence-missing, never allowed, even with every approval', async () => {
  await withFile(JSON.stringify(await complete()), async (file) => {
    const r = await check([file], { approvals });
    assert.equal(r.code, 1, r.lines.join('\n')); assert.ok(reasonsOf(r).includes('evidence-missing'), r.lines.join('\n'));
    assert.ok(r.lines.some((l) => /^ {2}- evidence:startup:macos-13-plus$/.test(l)));
    assert.ok(!r.lines.includes(allow));
  });
});

test('MSGR-11.294 N2b: the retained report with one outcome edited by hand is refused with evidence-stale for that item', async () => {
  const digest = await reportDigest(), retained = JSON.parse(await readFile(new URL(reportFile, digestDir(reportRetained, digest)), 'utf8'));
  const o = retained.outcomes.find((x) => x.target === 'memory' && x.host === 'macos-13-plus');
  Object.assign(o, o.outcome === 'measured-met' ? { outcome: 'measured-missed', measured: o.measured * 100 } : { outcome: 'measured-met', measured: 300_000_000 });
  await withFile(JSON.stringify(retained), async (file) => {
    const r = await check([file]);
    assert.equal(r.code, 1); assert.ok(reasonsOf(r).includes('evidence-stale'), r.lines.join('\n'));
    assert.ok(r.lines.includes('  - evidence:memory:macos-13-plus'), r.lines.join('\n'));
  });
});

test('MSGR-11.294 N2c: an artifact cited under another producer\'s target is evidence-missing, and an unreadable one is too; a faithful citation allows', async () => {
  const derived = (await complete()).outcomes.map((o) => ({ ...o, artifacts: [`test/fixtures/perf/retained/${o.target}.json`] }));
  const evidence = { derive: async () => derived, read: async () => Buffer.alloc(0) };
  const own = await complete(); own.outcomes = derived;
  await withFile(JSON.stringify(own), async (file) => assert.deepEqual(await check([file], { approvals, evidence }), { code: 0, lines: [allow] }));
  const wrong = await complete(); wrong.outcomes = derived.map((o) => o.target === 'startup' ? { ...o, artifacts: ['test/fixtures/perf/retained/memory.json'] } : o);
  await withFile(JSON.stringify(wrong), async (file) => {
    const r = await check([file], { approvals, evidence });
    assert.equal(r.code, 1); assert.ok(reasonsOf(r).includes('evidence-missing')); assert.ok(r.lines.includes('  - evidence:startup:macos-13-plus'));
  });
  await withFile(JSON.stringify(own), async (file) => {
    const r = await check([file], { approvals, evidence: { ...evidence, read: async () => { throw new Error('ENOENT'); } } });
    assert.equal(r.code, 1); assert.ok(reasonsOf(r).includes('evidence-missing'));
  });
});

test('MSGR-11.294 N2d: no output line echoes the report path or a host path', async () => {
  await withFile(JSON.stringify(await complete()), async (file) => {
    const text = (await check([file], { approvals })).lines.join('\n');
    assert.ok(!text.includes(file) && !text.includes(here) && !/\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]/.test(text));
  });
});

// ---- Nit 3: the renderer-to-main hop ----
test('MSGR-11.294 N3a: the startup artifact names the renderer-to-main reply hop as a gap inside spawnToVisibleMs', () => {
  assert.ok(namedGaps.some((g) => /renderer-to-main/.test(g) && /spawnToVisibleMs/.test(g) && /frameMs/.test(g)), namedGaps.join('\n'));
});

test('MSGR-11.294 N3b: every measured retained launch records marks.frameMs, between the rows being listed and the child reading the reply', async () => {
  const dir = digestDir(startupRetained, await startupDigest()), names = (await readdir(dir).catch(() => [])).filter((n) => /^startup-.*\.json$/.test(n));
  assert.ok(names.length > 0, 'no retained startup artifact for the current sources: re-run the gate heal');
  for (const name of names) {
    const report = JSON.parse(await readFile(new URL(name, dir), 'utf8'));
    assert.deepEqual(report.namedGaps, namedGaps);
    for (const r of report.runs.filter((x) => x.outcome === 'measured')) {
      const m = r.marks; // +2: the page and main read two process clocks
      assert.ok(Number.isFinite(m.frameMs) && m.rowsListedMs <= m.frameMs + 2 && m.frameMs <= m.visibleMs + 2, JSON.stringify(m));
    }
  }
});

test('MSGR-11.294 N3c: the declining comment sits directly above the stdout write', async () => {
  const lines = (await readFile(new URL('test/perf/startup.mjs', root), 'utf8')).split('\n'), at = lines.findIndex((l) => l.includes("process.stdout.write('CHAT-LIST-VISIBLE"));
  assert.ok(at > 0 && lines.slice(Math.max(0, at - 3), at).some((l) => /MSGR-11\.294-DESKTOP nit 3/.test(l)), lines.slice(Math.max(0, at - 3), at + 1).join('\n'));
});
