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
/** Chat opens timed (the first one, cold, is reported apart), and animation frames in the programmatic scroll run. */
export const openRuns = 12, scrollFrames = 240;
/** Proposed targets. The fps floor: a perfect 60 Hz vsync measures 59.9x over a finite trace, so "60 fps" is met at >= 59. */
export const targets = Object.freeze({ openPaintMs: 300, fps: 60, fpsFloor: 59 });
export const openMetric = 'p95 over the warm opens of: row click -> the animation frame after the first frame that started after the transcript load landed (that load\'s frame has been presented)';
export const scrollMetric = 'mean frames per second over the programmatic scroll, from the recorded requestAnimationFrame timestamps';
export const benchSources = Object.freeze(['src/main/search.ts', 'src/main/search-boundary.ts', 'src/main/device-store.ts', 'src/main/security.ts',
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
  'src/renderer/delete.js']);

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
