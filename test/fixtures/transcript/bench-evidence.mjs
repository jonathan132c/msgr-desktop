// Transcript benchmark evidence contract (MSGR-13.10-DESKTOP AC3), shared by the producer (test/perf/transcript-bench.mjs,
// `npm run bench:transcript`) and the gate (test/transcript-bench.test.mjs), the same split as fixtures/search/bench-evidence.mjs:
// `npm run check` cannot boot Electron and never re-times anything; it verifies the RETAINED per-OS artifact, stamped with a
// digest over every source that decides what was measured. Change one without re-running the bench and the gate goes red.
// The 300 ms chat-open paint and the 60 fps scrolling are the story's PROPOSED, unmeasured targets: the artifact records the
// measured values, the raw frame trace, and whether each target was met; a miss is a recorded fact, not a gate failure.
// No Electron import here: the gate runs under plain node.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const ticket = 'MSGR-13.10-DESKTOP', schema = 'msgr-transcript-bench/1';
export const repoRoot = new URL('../../../', import.meta.url);
export const retainedDir = new URL('retained/', import.meta.url);
export const reportName = (platform, arch) => `bench-${platform}-${arch}.json`;
/** The reproducible fixture: one chat of 10,000 messages from a fixed PRNG seed, written in batches by the production writer. */
export const dataset = Object.freeze({ seed: 0x1310, messages: 10_000, batch: 1000, outgoingPercent: 40 });
/** Chat opens timed (the first one, cold, is reported apart), and animation frames in the programmatic scroll run.
 * MSGR-11.106-DESKTOP: with 11 warm opens the nearest-rank p95 was the 11th of 11, i.e. the MAX, so one open that missed a
 * vsync (24.6 -> 33.2 ms at 120 Hz, exactly one extra 8.3 ms frame) decided the "p95" alone; with 40 warm opens the p95 is
 * the 38th of 40. And one scroll pass is one sample of the host's state: the retained darwin-arm64 runs at unchanged
 * production behaviour ranged 9.2..12.2 ms scroll p95 and 25.4..61.2 ms warm p95. So the scroll is run `scrollRuns` times
 * and the MEDIAN pass by p95 frame time is the reported one (every pass's summary is retained beside it). */
export const openRuns = 41, scrollFrames = 240, scrollRuns = 5;
/** MSGR-11.106-DESKTOP: the base run the regression nit was measured against; the artifact records its comparison. */
export const baseline = Object.freeze({ scrollP95FrameMs: 10.2 });
/** The pass reported: the median of the passes ordered by p95 frame time (ties by index, so the choice is re-derivable). */
export const medianRun = (summaries) => summaries.map((s, i) => ({ s, i })).sort((a, b) => a.s.p95FrameMs - b.s.p95FrameMs || a.i - b.i)[Math.floor(summaries.length / 2)].i;
/** The comparison against the base run, derived from the reported scroll and its passes alone. Noise vs a real cause: the
 * passes run the SAME build in the SAME process back to back, so their p95 spread is the host's noise; a base value inside
 * [fastest, slowest] pass is reproduced by this build (baseWithinPasses), one below the fastest pass would be a regression. */
export function comparison(scroll) {
  const p95s = scroll.runs.map((r) => r.p95FrameMs), fastest = Math.min(...p95s), slowest = Math.max(...p95s), base = baseline.scrollP95FrameMs;
  return { baseScrollP95FrameMs: base, scrollP95FrameMs: scroll.p95FrameMs, deltaMs: round(scroll.p95FrameMs - base), withinBase: scroll.p95FrameMs <= base,
    passP95RangeMs: [fastest, slowest], passSpreadMs: round(slowest - fastest), baseWithinPasses: base >= fastest && base <= slowest };
}
/** Proposed targets. The fps floor: a perfect 60 Hz vsync measures 59.9x over a finite trace, so "60 fps" is met at >= 59. */
export const targets = Object.freeze({ openPaintMs: 300, fps: 60, fpsFloor: 59 });
export const openMetric = 'p95 over the warm opens of: row click -> the animation frame after the first frame that started after the transcript load landed (that load\'s frame has been presented)';
/** MSGR-11.76-DESKTOP: the warm opens re-open the same chat with no write, a fixed clock and no expiry, so every one is served
 * from search.ts's cached derive. The cold (first) open, which derives the chat from the store, is judged against the same
 * target too, and openPaint.met holds only when both are met, so `met` never means "fully cached re-opens only". */
export const coldOpenMetric = 'the first (cold, uncached derive) open of: the same row click -> presented-frame measurement';
/** The openPaint target, derived from the per-open timings alone (the gate re-derives it field by field). */
export function openPaintTarget(perOpen) {
  const warm = perOpen.slice(1).map((o) => o.paintMs), measuredMs = round(percentile(warm, 95)), coldMs = perOpen[0].paintMs;
  const warmMet = measuredMs <= targets.openPaintMs, coldMet = coldMs <= targets.openPaintMs;
  return { proposedMs: targets.openPaintMs, metric: openMetric, measuredMs, warmMet, coldMetric: coldOpenMetric, coldMs, coldMet, met: warmMet && coldMet };
}
export const scrollMetric = 'mean frames per second over the programmatic scroll, from the recorded requestAnimationFrame timestamps';
export const benchSources = Object.freeze(['src/main/search.ts', 'src/main/search-api.ts','src/main/search-boundary.ts', 'src/main/device-store.ts', 'src/main/security.ts',
  'src/preload/preload.cjs', 'src/renderer/index.html', 'src/renderer/workspace.css', 'src/renderer/ui.js', 'src/renderer/chats.js', 'src/renderer/search.js',
  'src/renderer/multichat.js', 'src/renderer/transcript.js', 'src/renderer/folders.js', 'src/renderer/requests.js', 'test/perf/transcript-bench.mjs', 'test/fixtures/transcript/bench-evidence.mjs',
  'test/fixtures/fake-secret-store.mjs',
  // MSGR-14.1-DESKTOP: the composer script the entrypoint now loads beside the transcript.
  'src/renderer/compose.js',
  // MSGR-14.3-DESKTOP: the typing indicator script the entrypoint loads beside the composer.
  'src/renderer/typing.js',
  // MSGR-14.11-DESKTOP: the image viewer script the entrypoint loads.
  'src/renderer/viewer.js',
  // MSGR-14.4-DESKTOP: the quote resolution search-boundary.ts calls and the quote script the entrypoint loads.
  'src/main/quotes.ts', 'src/renderer/quote.js',
  // MSGR-15.2-DESKTOP: the safety-number script the entrypoint loads.
  'src/renderer/safety.js',
  // MSGR-14.12-DESKTOP: the inline GIF player script the entrypoint loads.
  'src/renderer/gif.js',
  // MSGR-14.16-DESKTOP: the link preview script the entrypoint loads (it asks a stored card per https row of the transcript).
  'src/renderer/preview.js',
  // MSGR-14.8-DESKTOP: the pin script the entrypoint loads (it asks the open chat's pinned banner once a second beside the re-derive).
  'src/renderer/pins.js',
  // MSGR-14.9-DESKTOP: the system-row sentence search-boundary.ts takes from disappearing.ts and the timer script the entrypoint loads.
  'src/main/disappearing.ts', 'src/renderer/timer.js',
  // MSGR-14.7-DESKTOP: the Delete for me script the entrypoint loads (every row carries its Delete action).
  'src/renderer/delete.js',
  // MSGR-16.5-DESKTOP: the appearance script loaded beside the transcript (its status poll runs only while Settings shows).
  'src/renderer/appearance.js', 'src/renderer/voice.js',
  // MSGR-19.3-DESKTOP: the in-app toast script and its theme file.
  'src/renderer/toasts.js', 'src/renderer/toasts.css',
  // MSGR-16.1-DESKTOP: the privacy queue disappearing.ts now shares and the privacy script the entrypoint loads.
  'src/main/privacy.ts', 'src/renderer/privacy.js',
  // MSGR-14.28-DESKTOP: the emoji-only row tagging search.js asks for every plain text row.
  'src/renderer/emoji-only.js',
  // MSGR-34.3-DESKTOP: the gap rule search-boundary.ts calls once per build and the placement script search.js calls per re-derive.
  'src/main/time-gaps.ts', 'src/renderer/time-gaps.js']);

export async function benchDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of benchSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}
/** Nearest-rank percentile of a list of milliseconds. */
export const percentile = (values, p) => { const s = [...values].sort((a, b) => a - b); return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] ?? 0; };
export const round = (ms) => Math.round(ms * 100) / 100;
/** The scroll summary, derived from the frame trace alone (the gate re-derives it the same way). */
export function scrollSummary(trace) {
  const intervals = trace.slice(1).map((t, i) => t - trace[i]), duration = trace.at(-1) - trace[0];
  return { frames: trace.length, durationMs: round(duration), meanFps: round(((trace.length - 1) / duration) * 1000), p50FrameMs: round(percentile(intervals, 50)),
    p95FrameMs: round(percentile(intervals, 95)), maxFrameMs: round(Math.max(...intervals)), longFrames: intervals.filter((v) => v > 1.5 * (1000 / targets.fps)).length };
}
