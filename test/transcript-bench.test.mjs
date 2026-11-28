// Gate side of the MSGR-13.10-DESKTOP AC3 10,000-message transcript benchmark: `npm run check` cannot boot Electron and never
// re-times anything; it verifies the RETAINED artifact `npm run bench:transcript` (test/perf/transcript-bench.mjs) wrote: the
// reproducible fixture, the device and build it ran on, every chat open's timing, the raw frame trace, and both proposed
// targets (300 ms chat-open paint, 60 fps scrolling) with `met` RE-DERIVED here from the recorded timings and trace (a miss is
// a recorded fact, not a failure; an unmeasured or missing value is). The artifact counts only if its source digest matches
// the code being gated, so changing the transcript path or the bench without re-running it goes red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { baseline, benchDigest, coldOpenMetric, comparison, dataset, medianRun, openMetric, openRuns, percentile, reportName, retainedDir, round, schema, scrollFrames, scrollMetric,
  scrollRuns, scrollSummary, targets, ticket }
  from './fixtures/transcript/bench-evidence.mjs';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const names = (await readdir(retainedDir).catch(() => [])).filter((n) => /^bench-.*\.json$/.test(n)).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, text: await readFile(new URL(name, retainedDir), 'utf8') })));
const digest = await benchDigest();
const ms = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

test('at least one retained transcript benchmark artifact exists', () => {
  assert.ok(reports.length > 0, 'no artifact under test/fixtures/transcript/retained/: run `npm run bench:transcript` on a host with a window server');
});
for (const { name, text } of reports) {
  const report = JSON.parse(text);
  test(`${name}: a ${ticket} benchmark of the reproducible 10,000-message fixture`, () => {
    assert.equal(report.schema, schema); assert.equal(report.ticket, ticket); assert.equal(name, reportName(report.platform, report.arch));
    assert.deepEqual(Object.fromEntries(Object.keys(dataset).map((k) => [k, report.dataset[k]])), dataset);
    assert.equal(report.dataset.messages, 10_000); assert.equal(report.dataset.rendered, 200, 'the boundary\'s newest window of the 10,000');
    assert.match(report.dataset.generatorDigest, /^[0-9a-f]{64}$/); assert.ok(report.dataset.storeFiles > 0 && report.dataset.storeBytes > 0);
  });
  test(`${name}: records the device and build it ran on (the pinned Electron)`, () => {
    const d = report.device, b = report.build;
    assert.equal(d.platform, report.platform); assert.equal(d.arch, report.arch);
    assert.ok(typeof d.osVersion === 'string' && d.osVersion !== '' && typeof d.osRelease === 'string' && typeof d.cpuModel === 'string' && d.cpus > 0 && d.memoryGiB > 0);
    assert.ok(d.displayHz > 0 && d.scaleFactor > 0, 'the display the frames were timed on');
    assert.equal(b.electron, pkg.devDependencies.electron); assert.match(b.chrome, /^\d+\./); assert.match(b.commit, /^([0-9a-f]{40}|unknown)$/);
  });
  test(`${name}: the artifact proves the current transcript path and bench sources (re-run \`npm run bench:transcript\` after changing them)`, () => {
    assert.equal(report.build.sourceDigest, digest);
  });
  test(`${name}: every chat open was timed and the proposed ${targets.openPaintMs} ms paint target is re-derived from them`, () => {
    assert.equal(report.open.runs, openRuns); assert.equal(report.open.perOpen.length, openRuns);
    // A frame's requestAnimationFrame timestamp is the frame's START: the bench counts only a frame that started after the
    // load landed (firstFrameMs), and the paint is the frame after it, so load < first frame < paint, every open.
    for (const o of report.open.perOpen) assert.ok(ms(o.loadedMs) && ms(o.firstFrameMs) && ms(o.paintMs) && o.loadedMs < o.firstFrameMs && o.firstFrameMs < o.paintMs, JSON.stringify(o));
    const warm = report.open.perOpen.slice(1).map((o) => o.paintMs), p95 = round(percentile(warm, 95));
    assert.equal(report.open.firstPaintMs, report.open.perOpen[0].paintMs); assert.equal(report.open.warmP95Ms, p95);
    // MSGR-11.76-DESKTOP: the warm opens are all served from the cached derive, so the cold first open is judged too and
    // `met` holds only when both are; an artifact judging the warm opens alone (no coldMs) is refused.
    const cold = report.open.perOpen[0].paintMs, warmMet = p95 <= targets.openPaintMs, coldMet = cold <= targets.openPaintMs;
    assert.deepEqual(report.targets.openPaint, { proposedMs: targets.openPaintMs, metric: openMetric, measuredMs: p95, warmMet,
      coldMetric: coldOpenMetric, coldMs: cold, coldMet, met: warmMet && coldMet });
  });
  test(`${name}: the scroll run carries its raw frame trace and the ${targets.fps} fps target is re-derived from that trace`, () => {
    const s = report.scroll;
    assert.equal(s.trace.length, scrollFrames + 1); assert.equal(s.trace[0], 0);
    assert.ok(s.trace.every((t, i) => ms(t) && (i === 0 || t > s.trace[i - 1])), 'monotonic frame timestamps');
    assert.ok(s.scrollRangePx > s.viewportPx, 'the run scrolled a range taller than the viewport');
    const summary = scrollSummary(s.trace);
    assert.deepEqual(Object.fromEntries(Object.keys(summary).map((k) => [k, s[k]])), summary);
    assert.deepEqual(report.targets.scrolling, { proposedFps: targets.fps, floorFps: targets.fpsFloor, metric: scrollMetric, measuredFps: summary.meanFps,
      met: summary.meanFps >= targets.fpsFloor });
  });
  test(`${name}: MSGR-11.106 the scroll ran ${scrollRuns} passes, the reported one is their median by p95 frame time, compared with the base ${baseline.scrollP95FrameMs} ms`, () => {
    const s = report.scroll;
    assert.equal(s.runs.length, scrollRuns, 'every scroll pass is retained');
    for (const r of s.runs) assert.ok(r.frames === scrollFrames + 1 && ms(r.p95FrameMs) && ms(r.meanFps), JSON.stringify(r));
    assert.equal(s.reportedRun, medianRun(s.runs));
    assert.deepEqual(s.runs[s.reportedRun], scrollSummary(s.trace), 'the reported trace is the median pass');
    // MSGR-11.196-DESKTOP (the MSGR-19.6 review's bench nit): a reported scroll p95 above the base (10.2 ms; MSGR-19.6's
    // artifact read 23.5 ms) is not by itself a regression. Its own five passes, the same build in the same process back to
    // back, spanned 9.1..36.5 ms p95 with baseWithinPasses true: this build reproduced the base inside its pass spread, the
    // host-noise mechanism bench-evidence.mjs documents (9.2..12.2 ms at unchanged behaviour). The regression signal is a base
    // below the FASTEST pass (baseWithinPasses false with every pass slower), but only on a quiet host. Re-run declined with a
    // reason: MSGR-11.196 changed no bench source (the retained artifact's sourceDigest still matches) and its re-run of
    // `npm run bench:transcript` (2026-11-28, load average 139 from concurrent lanes) measured 28..59.6 ms pass p95 over the
    // SAME sources, i.e. host load, not code; a run on a loaded host is not comparison evidence, so the earlier artifact stays
    // (never hand-edited) until a re-run on an idle host.
    assert.deepEqual(report.comparison, comparison(s));
  });
  test(`${name}: MSGR-11.106 the warm-open p95 is not the max of the warm opens (at least two may miss a frame)`, () => {
    const warm = report.open.perOpen.length - 1;
    assert.ok(Math.ceil(0.95 * warm) <= warm - 2, `${warm} warm opens: the nearest-rank p95 would be one of the two slowest`);
  });
  test(`${name}: the artifact carries no host-absolute path and no message text`, () => {
    assert.doesNotMatch(text, /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]|msgr-transcript-bench-|treasurer|thursday/);
  });
}
