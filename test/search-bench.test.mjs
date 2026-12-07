// Gate side of the MSGR-13.3-DESKTOP 100,000-message search benchmark: `npm run check` never re-times anything; it verifies
// the RETAINED artifact `npm run bench:search` (scripts/search-bench.mjs) wrote: the reproducible dataset, the device and
// build it ran on, every named query's timing and results, and the proposed 500 ms target with `met` re-derived from the
// timings (a miss is a recorded fact, not a failure). The artifact counts only if its source digest matches the code being
// gated, so changing the search, the store or the bench without re-running it goes red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { benchDigest, dataset, proposedTargetMs, queryNames, reportName, retainedDir as retainedBase, runsPerQuery, schema, ticket } from './fixtures/search/bench-evidence.mjs';
import { digestDir } from './evidence-dir.mjs';

// Only the current sources' <digest16>/ directory counts: an artifact for any other sources is simply not read.
const digest = await benchDigest(), retainedDir = digestDir(retainedBase, digest);
const names = (await readdir(retainedDir).catch(() => [])).filter((n) => n.endsWith('.json')).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, text: await readFile(new URL(name, retainedDir), 'utf8') })));
const ms = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

test('at least one retained search benchmark artifact exists', () => {
  assert.ok(reports.length > 0, 'no artifact under test/fixtures/search/retained/ for the current sources: re-run `npm run bench:search` after changing them');
});
for (const { name, text } of reports) {
  const report = JSON.parse(text);
  test(`${name}: a ${ticket} benchmark of the reproducible 100,000-message dataset`, () => {
    assert.equal(report.schema, schema); assert.equal(report.ticket, ticket); assert.equal(name, reportName(report.platform, report.arch));
    assert.deepEqual(Object.fromEntries(Object.keys(dataset).map((k) => [k, report.dataset[k]])), dataset);
    assert.equal(report.dataset.messages, 100_000);
    assert.match(report.dataset.generatorDigest, /^[0-9a-f]{64}$/); assert.ok(report.dataset.storeFiles > 0 && report.dataset.storeBytes > 0);
  });
  test(`${name}: records the device and build it ran on`, () => {
    assert.equal(report.device.platform, report.platform); assert.equal(report.device.arch, report.arch);
    assert.ok(report.device.cpus > 0 && report.device.memoryGiB > 0 && typeof report.device.cpuModel === 'string' && typeof report.device.osRelease === 'string');
    assert.match(report.build.node, /^v\d+\./); assert.match(report.build.commit, /^([0-9a-f]{40}|unknown)$/);
  });
  test(`${name}: the artifact proves the current search, store and bench sources (re-run \`npm run bench:search\` after changing them)`, () => {
    assert.equal(report.build.sourceDigest, digest);
  });
  test(`${name}: every named query was timed with results, and the proposed ${proposedTargetMs} ms target is recorded against them`, () => {
    assert.deepEqual(Object.keys(report.timings.queries), [...queryNames]);
    for (const [q, t] of Object.entries(report.timings.queries)) {
      assert.equal(t.runs, runsPerQuery, q); assert.ok(ms(t.p50Ms) && ms(t.p95Ms) && ms(t.maxMs) && t.p50Ms <= t.p95Ms && t.p95Ms <= t.maxMs, q);
    }
    assert.ok(report.timings.queries['rare word'].results > 0); assert.equal(report.timings.queries['common word'].results, 100);
    assert.equal(report.timings.queries.miss.results, 0);
    assert.ok(ms(report.timings.buildMs) && ms(report.timings.reopenMs) && ms(report.timings.coldQueryMs));
    const worst = Math.max(...Object.values(report.timings.queries).map((t) => t.p95Ms));
    assert.deepEqual(report.target, { proposedMs: proposedTargetMs, metric: 'worst warm P95 over the named queries', worstP95Ms: worst, met: worst <= proposedTargetMs });
  });
  test(`${name}: the artifact carries no host-absolute path`, () => {
    assert.doesNotMatch(text, /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]|msgr-search-bench-/);
  });
}
