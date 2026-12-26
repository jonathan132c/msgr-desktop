// Gate side of the MSGR-16.16-DESKTOP memory benchmark (AC1): `npm run check` cannot boot Electron and never re-times anything; it verifies the RETAINED artifact
// `npm run bench:memory` (test/perf/memory-bench.mjs) wrote: the reproducible workload (three accepted chats, seeded images delivered by real libsignal peers
// through the production receive path, three MEASURED column rects, every thumbnail canvas painted), the raw app-metrics trace of every process in both states,
// and the proposed < 400 MB target RE-DERIVED here from that trace (strictly below 400,000,000 bytes; the MiB figure is recorded too). A miss is a recorded
// fact; an unmeasured or invalid run is INCOMPLETE and passes nothing. The media failure paths are proven on the production attachment path with injected
// faults: a dropped download is `media-download-failed`, a tampered object `media-decrypt-failed`, kept distinct, and neither yields a memory figure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { digestDir, reportFailed } from './evidence-dir.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { classifyMedia, dataset, memoryDigest, memoryTarget, namedGaps, reportName, retainedDir as retainedBase, sampling, schema, scrollFrames, scrollSummary, scrollTarget, stateSummary, states,
  target, threeColumns, ticket, totalBytes, windowSize } from './fixtures/perf/memory-evidence.mjs';
import { seededPng, prng } from './fixtures/perf/seed.mjs';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const digest = await memoryDigest(), dir = digestDir(retainedBase, digest);
const names = (await readdir(dir).catch(() => [])).filter((n) => /^memory-.*\.json$/.test(n)).sort();
const reports = await Promise.all(names.map(async (name) => ({ name, text: await readFile(new URL(name, dir), 'utf8') })));
const ms = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

test('at least one retained memory artifact exists for the current sources', () => {
  assert.ok(reports.length > 0, 'no artifact under test/fixtures/perf/retained/ for the current sources: re-run `npm run bench:memory` on a host with a window server after changing them');
});

for (const { name, text } of reports) {
  const report = JSON.parse(text);
  test(`${name}: a ${ticket} benchmark of the reproducible three-column workload on this device and build, for the current sources`, () => {
    assert.equal(report.schema, schema); assert.equal(report.ticket, ticket); assert.equal(name, reportName(report.platform, report.arch));
    assert.deepEqual(Object.fromEntries(Object.keys(dataset).map((k) => [k, report.dataset[k]])), dataset);
    assert.match(report.dataset.imagesDigest, /^[0-9a-f]{64}$/);
    const d = report.device, b = report.build;
    assert.equal(d.platform, report.platform); assert.equal(d.arch, report.arch);
    assert.ok(typeof d.osVersion === 'string' && d.osVersion !== '' && typeof d.osRelease === 'string' && typeof d.cpuModel === 'string' && d.cpus > 0 && d.memoryGiB > 0, 'device OS, CPU, cores, memory');
    assert.ok(d.displayHz > 0 && d.scaleFactor > 0);
    assert.equal(b.electron, pkg.devDependencies.electron); assert.match(b.chrome, /^\d+\./); assert.match(b.commit, /^([0-9a-f]{40}|unknown)$/); assert.deepEqual(b.window, windowSize);
    assert.equal(b.sourceDigest, digest, 're-run `npm run bench:memory` after changing the memory path or bench sources');
  });
  test(`${name}: three MEASURED columns, every thumbnail canvas painted, the viewer open once, and a valid media workload`, () => {
    const w = report.workload;
    assert.equal(w.columns.length, dataset.columns);
    assert.deepEqual(threeColumns(w.columns.map((c) => ({ x: c.x, y: c.y, width: c.width, height: c.height }))), { valid: true, reason: null }, 'measured rects: positive, ordered, not overlapping');
    assert.deepEqual(w.columnCheck, { valid: true, reason: null });
    for (const c of w.columns) { assert.equal(c.thumbnails, dataset.imagesPerColumn); assert.equal(c.painted, dataset.imagesPerColumn, 'every thumbnail canvas has a size and a sampled non-zero alpha'); }
    assert.deepEqual(w.media.states, Array(dataset.columns * dataset.imagesPerColumn).fill('ready'));
    assert.deepEqual({ valid: w.media.valid, reason: w.media.reason, reasons: w.media.reasons }, classifyMedia(w.media.states));
    assert.ok(w.viewer.width > 0 && w.viewer.height > 0, 'the image viewer opened on a decoded picture');
    assert.deepEqual(w.sampling, sampling);
  });
  test(`${name}: the raw getAppMetrics trace covers every process in both states, at the recorded interval`, () => {
    for (const state of states) {
      const samples = report.samples[state];
      assert.equal(samples.length, sampling.samples, state);
      for (const [i, s] of samples.entries()) {
        assert.ok(ms(s.atMs) && (i === 0 || s.atMs - samples[i - 1].atMs >= sampling.intervalMs - 5), `${state} sample ${i} follows its predecessor by the sampling interval`);
        const types = new Set(s.processes.map((p) => p.type));
        assert.ok(types.has('Browser') && types.has('Tab') && types.has('GPU'), `${state} sample ${i}: the browser, renderer and GPU processes are all counted: ${[...types]}`);
        for (const p of s.processes) assert.ok(typeof p.type === 'string' && Number.isInteger(p.workingSetKB) && p.workingSetKB > 0 && Number.isInteger(p.peakWorkingSetKB), JSON.stringify(p));
      }
    }
    assert.ok(report.samples.viewer[0].atMs > report.samples.thumbnails.at(-1).atMs, 'the viewer state is sampled after the thumbnail state');
  });
  test(`${name}: the < ${target.threshold} byte target is re-derived from the raw trace (total working set over every process, strictly below; the MiB figure recorded too)`, () => {
    for (const state of states) assert.deepEqual(report.summaries[state], stateSummary(report.samples[state]), state);
    const all = states.flatMap((s) => report.samples[s].map(totalBytes)), peak = Math.max(...all);
    assert.equal(report.target.peakBytes, peak); assert.equal(report.target.peakMiB, Math.round((peak / 2 ** 20) * 100) / 100);
    assert.equal(report.target.proposedBytes, 400_000_000); assert.equal(report.target.comparison, '<');
    assert.equal(report.target.met, peak < 400_000_000, 'strictly below 400,000,000 bytes');
    assert.deepEqual(report.target, memoryTarget({ media: report.workload.media, columns: report.workload.columnCheck, summaries: report.summaries }));
    // The per-process breakdown at the peak re-sums to the recorded total.
    const at = report.samples[report.peak.state][report.peak.sample];
    assert.equal(totalBytes(at), report.peak.bytes); assert.equal(report.peak.bytes, peak);
    assert.equal(Object.values(report.peak.byType).reduce((n, v) => n + v, 0), peak);
    assert.equal(report.target.outcome, 'measured'); assert.equal(report.target.reason, null);
  });
  test(`${name}: each column's scroll fps is re-derived from its raw frame trace and judged by the policy floor`, () => {
    const columns = report.scroll.columns;
    assert.equal(columns.length, dataset.columns);
    for (const c of columns) {
      assert.equal(c.trace.length, scrollFrames + 1); assert.equal(c.trace[0], 0);
      assert.ok(c.trace.every((t, i) => ms(t) && (i === 0 || t > c.trace[i - 1])), 'monotonic frame timestamps');
      assert.ok(c.viewportPx > 0 && c.scrollRangePx > 0, `column ${c.column} scrolled a real range`);
      assert.deepEqual(c.summary, scrollSummary(c.trace));
    }
    const derived = scrollTarget(columns);
    assert.deepEqual({ proposedFps: report.scroll.proposedFps, floorFps: report.scroll.floorFps, perColumnFps: report.scroll.perColumnFps, minMeanFps: report.scroll.minMeanFps, met: report.scroll.met }, derived);
    assert.equal(derived.floorFps, 59); assert.equal(derived.met, columns.every((c) => c.summary.meanFps >= 59));
  });
  test(`${name}: the artifact names its gaps, is not a failed-run report, and carries no host-absolute path`, () => {
    assert.deepEqual(report.namedGaps, namedGaps);
    assert.ok(namedGaps.some((g) => /shared pages/.test(g)) && namedGaps.some((g) => /in-process/.test(g)) && namedGaps.some((g) => /unit/.test(g)) && namedGaps.some((g) => /Browser\) process also hosts the fixture/.test(g)));
    assert.equal(reportFailed(new URL(name, dir)), false);
    for (const key of ['result', 'status', 'code']) assert.equal(key in report, false, `a top-level ${key} would make the heal re-run the producer forever`);
    assert.doesNotMatch(text, /\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]|msgr-attachment-user-|msgr-link-store-/);
  });
}

test('classifyMedia keeps a failed download and a failed decrypt DISTINCT, and any other state is not-ready; only all-ready is valid', () => {
  assert.deepEqual(classifyMedia(['ready', 'ready']), { valid: true, reason: null, reasons: [] });
  assert.deepEqual(classifyMedia(['ready', 'transport']), { valid: false, reason: 'media-download-failed', reasons: ['media-download-failed'] });
  assert.deepEqual(classifyMedia(['decrypt', 'ready']), { valid: false, reason: 'media-decrypt-failed', reasons: ['media-decrypt-failed'] });
  assert.deepEqual(classifyMedia(['decrypt', 'transport']).reasons, ['media-download-failed', 'media-decrypt-failed'], 'both are reported, never merged into one word');
  for (const word of ['downloading', 'none', 'protected', '']) assert.deepEqual(classifyMedia(['ready', word]), { valid: false, reason: 'media-not-ready', reasons: ['media-not-ready'] }, word);
  for (const none of [[], null, undefined]) assert.equal(classifyMedia(none).valid, false, 'no image at all is no workload');
});

test('threeColumns is judged on measured rects: a missing, empty, unordered or overlapping column is invalid', () => {
  const col = (x, width = 500) => ({ x, y: 0, width, height: 800 });
  assert.deepEqual(threeColumns([col(0), col(500), col(1000)]), { valid: true, reason: null });
  assert.equal(threeColumns([col(0), col(500)]).reason, 'column-count'); assert.equal(threeColumns(null).reason, 'column-count');
  assert.equal(threeColumns([col(0), col(500, 0), col(1000)]).reason, 'empty-column'); assert.equal(threeColumns([col(0), { ...col(500), height: 0 }, col(1000)]).reason, 'empty-column');
  assert.equal(threeColumns([col(0), { x: 'a' }, col(1000)]).reason, 'empty-column');
  assert.equal(threeColumns([col(0), col(400), col(1000)]).reason, 'columns-overlap'); assert.equal(threeColumns([col(500), col(0), col(1000)]).reason, 'columns-overlap');
});

test('an incomplete media workload yields an INCOMPLETE target with its distinct reason and no figure, never a pass and never a top-level status', () => {
  for (const [states_, reason] of [[['ready', 'transport'], 'media-download-failed'], [['decrypt'], 'media-decrypt-failed'], [['none'], 'media-not-ready']]) {
    const t = memoryTarget({ media: classifyMedia(states_), columns: { valid: false, reason: 'not-measured' }, summaries: {} });
    assert.deepEqual([t.outcome, t.reason, t.peakBytes, t.peakMiB, t.medianBytes, t.met], ['incomplete', reason, null, null, null, false], reason);
    assert.equal('status' in t, false);
  }
  const noColumns = memoryTarget({ media: classifyMedia(['ready']), columns: { valid: false, reason: 'empty-column' }, summaries: {} });
  assert.deepEqual([noColumns.outcome, noColumns.reason], ['incomplete', 'columns-invalid']);
  const missingState = memoryTarget({ media: classifyMedia(['ready']), columns: { valid: true, reason: null }, summaries: { thumbnails: { peakBytes: 1, medianBytes: 1 } } });
  assert.deepEqual([missingState.outcome, missingState.reason], ['incomplete', 'state-missing']);
  const at = (peakBytes) => memoryTarget({ media: classifyMedia(['ready']), columns: { valid: true, reason: null }, summaries: Object.fromEntries(states.map((s) => [s, { peakBytes, medianBytes: peakBytes }])) });
  assert.deepEqual([at(399_999_999).met, at(400_000_000).met, at(419_430_400).met], [true, false, false], 'strictly below 400,000,000 bytes');
});

const png = () => seededPng(prng(dataset.seed), 64, 48);

test('a dropped object download on the production attachment path is `transport`, which the harness classifies media-download-failed', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    a.store.faults.get.push('drop');
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(png(), { fileName: 'p1.png', contentType: 'image/png' }))]);
    const rows = (await a.transcript('Alice Liddell')).filter((r) => r.fileLabel);
    assert.deepEqual(rows.map((r) => r.attachmentState), ['transport']);
    const media = classifyMedia(rows.map((r) => r.attachmentState));
    assert.equal(media.reason, 'media-download-failed');
    assert.equal(memoryTarget({ media, columns: { valid: false, reason: 'not-measured' }, summaries: {} }).outcome, 'incomplete');
  } finally { await a.cleanup(); }
});

test('a tampered object on the production attachment path is `decrypt` (distinct from a dropped download), classified media-decrypt-failed, and yields no memory figure', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    a.store.faults.tamper = true;
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(png(), { fileName: 'p1.png', contentType: 'image/png' }))]);
    const rows = (await a.transcript('Alice Liddell')).filter((r) => r.fileLabel);
    assert.deepEqual(rows.map((r) => r.attachmentState), ['decrypt']);
    const media = classifyMedia(rows.map((r) => r.attachmentState));
    assert.equal(media.reason, 'media-decrypt-failed'); assert.notEqual(media.reason, classifyMedia(['transport']).reason);
    const t = memoryTarget({ media, columns: { valid: false, reason: 'not-measured' }, summaries: {} });
    assert.deepEqual([t.outcome, t.reason, t.peakBytes, t.met], ['incomplete', 'media-decrypt-failed', null, false]);
  } finally { await a.cleanup(); }
});
