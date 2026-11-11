# MSGR-11.106-DESKTOP: the retained transcript benchmark "regression"

The review nit said that a regenerated `bench-darwin-arm64.json` showed much worse scroll and warm-open numbers than the
base run (scroll p95 frame time 10.2 ms). This note covers what was checked and what was fixed.

## Production behaviour or benchmark generation?

The darwin-arm64 artifacts in `git log -- test/fixtures/transcript/retained/bench-darwin-arm64.json` were each made
by the unchanged `test/perf/transcript-bench.mjs` (12 opens, one scroll pass) on the same host:

| commit (artifact) | scroll p95 ms | scroll max ms | long frames | warm p95 ms |
|---|---|---|---|---|
| 5b71e80 | 12.2 | 93.4 | 3 | 34.0 |
| e5ad24e | 10.3 | 10.4 | 0 | 33.3 |
| fd5e81e | 10.3 | 49.8 | 1 | 33.4 |
| 8f033a8 | 9.9 | 10.3 | 0 | 38.3 |
| 2b12ae4 | 10.3 | 13.7 | 0 | 31.7 |
| 3fe0b02 | 10.7 | 35.9 | 1 | 61.2 |
| f30f1af | 9.7 | 25.8 | 1 | 33.2 |
| 88b0884 | 11.6 | 63.9 | 1 | 33.3 |
| 328e4b8 | 10.4 | 31.3 | 1 | 34.9 |
| 3e21c3b (base of this ticket) | 9.2 | 20.2 | 0 | 25.4 |
| this ticket, first rerun with the old generator, same source digest `ee92342...` | 8.4 | 9.4 | 0 | 33.2 |

None of these trends with the production changes between them. Running the same source digest twice (the last two rows)
moved scroll p95 from 9.2 to 8.4 ms and warm p95 from 25.4 to 33.2 ms. That is run-to-run noise. The benchmark
generator turned that noise into its headline numbers in two ways:

1. **The warm p95 was the maximum.** 11 warm opens with a nearest-rank p95 means `ceil(0.95 * 11) = 11`, the 11th of
   11. One open that missed a vsync (24.6 to 33.2 ms is exactly one more 8.3 ms frame at 120 Hz) set the reported
   "p95" by itself.
2. **The scroll was one pass.** A single 2 s pass samples the host state at that moment. Five back-to-back passes of
   the same build in the same process (the retained artifact's `scroll.runs`) range 9.4..13.6 ms p95, a 4.2 ms spread.
   That spread is larger than any difference between the historical runs and the 10.2 ms base.

No production regression was shown, so this ticket makes no production change.

## Fix (benchmark generation only)

- `bench-evidence.mjs`: `openRuns` 12 -> 41, so 40 warm opens. The p95 is now the 38th of 40, and two missed frames
  can't set it. The scroll now runs `scrollRuns = 5` passes, and the median pass by p95 frame time is the reported
  `scroll` (`reportedRun`). Every pass summary is kept in `scroll.runs`.
- The artifact's `comparison` block holds the comparison with the base: `baseScrollP95FrameMs` 10.2, the reported p95,
  `deltaMs`, `withinBase`, the passes' `passP95RangeMs` / `passSpreadMs`, and `baseWithinPasses`. A base value inside
  the range of this build's own passes is reproduced by this build, so the gap is noise. A base value below the fastest
  pass would point to a real regression.
- `test/transcript-bench.test.mjs` re-derives the median choice and the comparison from the retained passes. It also
  checks that the warm p95 is not one of the two slowest opens.

## Regenerated artifact (`npm run bench:transcript`, this host)

- Warm open: p50 24.7 ms, **p95 25.4 ms** (the 33.0 ms outlier is still recorded as `warmMaxMs` but no longer sets the
  p95), first (cold) open 84.1 ms.
- Scroll: passes 9.7 / 10.9 / 13.6 / 9.5 / 9.4 ms p95. The reported median pass is **9.7 ms**, -0.5 ms against the
  10.2 ms base (`withinBase: true`, `baseWithinPasses: true`).

## Red run before the regeneration

`node --test test/transcript-bench.test.mjs` with the corrected generator and the old artifact failed 4 of 9: the source
digest (`ee92342...` vs the new sources), `open.runs` 12 !== 41, no `scroll.runs`, and "11 warm opens: the nearest-rank
p95 would be one of the two slowest". After `npm run bench:transcript`, 9 of 9 pass.
