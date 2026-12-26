// Memory benchmark evidence contract (MSGR-16.16-DESKTOP AC1), shared by the producer (test/perf/memory-bench.mjs, `npm run bench:memory`) and
// the gate (test/perf-memory.test.mjs), the split of fixtures/transcript/bench-evidence.mjs: `npm run check` never boots Electron and never
// re-times anything; it verifies the RETAINED per-OS artifact, stamped with a digest over every source that decides what was measured. The
// < 400 MB figure is the spec's PROPOSAL (and, in another sentence, a "hard limit": an UNRESOLVED conflict, src/main/performance-policy.ts) with
// an unstated unit: it is read from dist/main/performance-policy.js, judged strictly below 400,000,000 bytes, and the MiB figure is recorded too.
// No Electron import here: the gate runs under plain node.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { needPolicy, targetOf } from './policy.mjs';
import { percentile, round, scrollSummary } from '../transcript/bench-evidence.mjs';

export { percentile, round, scrollSummary };
export const ticket = 'MSGR-16.16-DESKTOP', schema = 'msgr-memory-bench/1';
export const repoRoot = new URL('../../../', import.meta.url);
export const retainedDir = new URL('retained/', import.meta.url);
export const retained = retainedDir;
export const reportName = (platform, arch) => `memory-${platform}-${arch}.json`;
export const target = targetOf('memory');
/** The reproducible workload: three accepted chats, one per column, `imagesPerColumn` seeded PNGs delivered into each by a real libsignal peer. */
export const dataset = Object.freeze({ seed: 0x1611, columns: 3, imagesPerColumn: 4, textMessagesPerChat: 40, image: Object.freeze({ width: 800, height: 600 }) });
export const windowSize = Object.freeze({ width: 1700, height: 900 });
/** getAppMetrics() is sampled `samples` times, `intervalMs` apart (the interval is recorded as the raw trace's own timestamps), in each state. */
export const sampling = Object.freeze({ samples: 12, intervalMs: 250 });
export const states = Object.freeze(['thumbnails', 'viewer']);
export const scrollFrames = 240;
export const bounds = Object.freeze({ stepMs: 30_000, windowMs: 30_000 });
export const metric = 'peak total working set over every Electron process (app.getAppMetrics: browser, renderer, GPU, utility), over both states (thumbnails loaded in three columns; the image viewer open), strictly below the threshold';
export const namedGaps = Object.freeze([
  'getAppMetrics workingSetSize counts shared pages, so the per-process sum over-counts memory pages shared between processes',
  'the isolated media decoder runs in-process (attachments harness inProcessMedia, the utilityProcess seam), so its memory is part of the main process, not a utility process',
  'the main (Browser) process also hosts the fixture composition (three in-process libsignal peers, the relay and object-store fakes, the harness store), so its working set over-counts a production main process',
  'the three columns are the harness\'s own messages composition (real encrypted store, real libsignal peers, the production receive path and decoder) rebound over the production renderer: not main.ts composeLink',
  'the unit of the spec\'s "400 MB" is unstated and the proposal-versus-hard-limit conflict is unresolved (MSGR-16.14-DESKTOP): both the byte and MiB figures are recorded',
  'the spec\'s "mid-range laptop" has no defined reference machine: this host is recorded, never claimed as one',
]);

export const memorySources = Object.freeze(['src/main/performance-policy.ts', 'src/main/attachments.ts', 'src/main/attachments-boundary.ts', 'src/main/media-decoder.ts', 'src/main/media-worker.ts',
  'src/main/image-decode.ts', 'src/main/search.ts', 'src/main/search-boundary.ts', 'src/main/chats.ts', 'src/main/chat-layout.ts', 'src/main/chat-layout-boundary.ts', 'src/main/security.ts',
  'src/preload/preload.cjs', 'src/renderer/index.html', 'src/renderer/ui.js', 'src/renderer/chats.js', 'src/renderer/search.js', 'src/renderer/multichat.js', 'src/renderer/transcript.js',
  'src/renderer/viewer.js', 'src/renderer/workspace.css', 'test/perf/memory-bench.mjs', 'test/fixtures/perf/memory-evidence.mjs', 'test/fixtures/perf/seed.mjs',
  'test/fixtures/attachments/harness.mjs', 'test/fixtures/transcript/bench-evidence.mjs', 'test/fixtures/perf/policy.mjs']);

export async function memoryDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of memorySources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}

/**
 * Is the media workload VALID? `thumbs` is each delivered image's attachments.thumbnail state (`ready` | `transport` | `decrypt` | any other word).
 * A `transport` (the download failed) and a `decrypt` (the object failed its digest or AEAD) are kept DISTINCT: either one invalidates the run, and
 * the memory figure of an invalid run is never a result. Any other state that is not `ready` is `media-not-ready`.
 */
export function classifyMedia(thumbs) {
  if (!Array.isArray(thumbs) || thumbs.length === 0) return { valid: false, reason: 'media-not-ready', reasons: ['media-not-ready'] };
  const reasons = [];
  if (thumbs.some((s) => s === 'transport')) reasons.push('media-download-failed');
  if (thumbs.some((s) => s === 'decrypt')) reasons.push('media-decrypt-failed');
  if (reasons.length === 0 && thumbs.some((s) => s !== 'ready')) reasons.push('media-not-ready');
  return reasons.length === 0 ? { valid: true, reason: null, reasons } : { valid: false, reason: reasons[0], reasons };
}

/** Three columns, judged on MEASURED rects: each has a positive size, they are ordered left to right and none overlaps its neighbour. */
export function threeColumns(rects) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!Array.isArray(rects) || rects.length !== dataset.columns) return { valid: false, reason: 'column-count' };
  if (!rects.every((r) => r && ['x', 'y', 'width', 'height'].every((k) => num(r[k])) && r.width > 0 && r.height > 0)) return { valid: false, reason: 'empty-column' };
  for (let i = 1; i < rects.length; i++) if (rects[i].x < rects[i - 1].x + rects[i - 1].width - 1) return { valid: false, reason: 'columns-overlap' };
  return { valid: true, reason: null };
}

/** The per-column scrolling clause of the spec's "60 fps in every multi-chat window": each of the three columns' mean fps, judged by the policy's floor. */
export function scrollTarget(columns) {
  const { meets } = needPolicy(), scrolling = targetOf('scrolling'), fps = columns.map((c) => c.summary.meanFps);
  return { proposedFps: scrolling.threshold, floorFps: scrolling.floor, perColumnFps: fps, minMeanFps: fps.length ? Math.min(...fps) : null,
    met: columns.length === dataset.columns && fps.every((f) => meets(scrolling, f)) };
}

/** The total working set of one getAppMetrics sample, in bytes (workingSetSize is reported in KiB). */
export const totalBytes = (sample) => sample.processes.reduce((n, p) => n + p.workingSetKB * 1024, 0);
/** One state's summary, derived from its raw samples alone (the gate re-derives it): sample count, peak, median and minimum of the per-sample totals. */
export function stateSummary(samples) {
  const totals = samples.map(totalBytes);
  return { samples: samples.length, peakBytes: Math.max(...totals), medianBytes: percentile(totals, 50), minBytes: Math.min(...totals) };
}
/**
 * The memory target for a run: an invalid media workload or a missing state is `incomplete` with its distinct reason (never a result); otherwise the
 * peak over both states is judged by the policy's comparison (strictly below), with the MiB figure beside it.
 */
export function memoryTarget({ media, columns, summaries }) {
  const { meets } = needPolicy(), base = { proposedBytes: target.threshold, comparison: target.comparison, proposedMiB: round(target.threshold / 2 ** 20), metric };
  const reason = !media.valid ? media.reason : !columns.valid ? 'columns-invalid' : states.some((s) => !summaries[s]) ? 'state-missing' : null;
  if (reason) return { ...base, outcome: 'incomplete', reason, peakBytes: null, peakMiB: null, medianBytes: null, met: false };
  const peakBytes = Math.max(...states.map((s) => summaries[s].peakBytes)), medianBytes = Math.max(...states.map((s) => summaries[s].medianBytes));
  return { ...base, outcome: 'measured', reason: null, peakBytes, peakMiB: round(peakBytes / 2 ** 20), medianBytes, met: meets(target, peakBytes) };
}
