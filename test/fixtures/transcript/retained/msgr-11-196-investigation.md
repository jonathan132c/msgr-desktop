# MSGR-11.196-DESKTOP transcript benchmark investigation

The retained runs used Electron 45.0.0 on macOS 26.6.2 (Apple M3 Max, arm64, 120 Hz). Each opened a fixed-seed 10,000-message chat through the encrypted history, dispatcher, preload, and renderer. They measured one cold open, 40 warm opens, and five scroll passes over the 200 rendered rows. The viewport measured 633 px with a 17,746 px scroll range in all four reports.

| Run | Cold paint (ms) | Warm paint p95 (ms) | Median scroll p95 (ms) | Scroll p95 range (ms) | Long frames in the median pass |
| --- | ---: | ---: | ---: | ---: | ---: |
| `0ca66ef` | 92.6 | 33.3 | 10.3 | 10.2–13.3 | 0 |
| `03f4157` (reaction notifications) | 89.8 | 61.7 | 23.5 | 9.1–36.5 | 9 |
| `d87e460` (origin of the report retained in the ticket base) | 224.3 | 26.7 | 9.2 | 9.0–9.3 | 0 |
| Ticket worktree, November 29 at 03:07 UTC | 91 | 33 | 9.3 | 8.8–9.3 | 0 |

The outlying report's fastest pass reached 9.1 ms p95 with zero long frames. Its slowest reached 36.5 ms with 27 long frames in the same run. The later report had zero long frames in all five passes, with a median below the 10.3 ms baseline. The retained reports do not record host load, so they cannot establish the cause of the variation. An earlier ticket attempt reported a 28–59.6 ms pass range at a host load average of 139 and discarded that run because of concurrent load. The benchmark uses a single chat and has no reaction receive path.

The receive regression exercises the lookup directly. With Note to Self open, a real libsignal reaction to a message in Alice's 200-row transcript applied and produced one in-window notification. On the original notifier, Gantry reported exit 1 at the cache identity assertion. With the indexed lookup, the reaction still applied, the notification appeared once, and the open chat reused its cached transcript object.

The host test lifecycle recorded exit 0 for `npm run bench:transcript` in run `ac2439aa95814f25b6f309fb064067f6`. The retained receipt includes the lifecycle completion fields, measurement output and Git blob ID of that run's report (`3b5abc78d5ed1defb947f07bd38d67a421baed6a`). Both open timings met the 300 ms target, and the median scroll pass reached 119.99 fps. The five scroll p95 values were 8.8, 9.2, 9.3, 9.3 and 9.3 ms, all below the 23.5 ms outlier. Later benchmark runs can replace the current report. The gate validates its source digest and measurements on each run, and the receipt documents the original MSGR-11.196 result. [Current benchmark report](bench-darwin-arm64.json) · [Historical host receipt](msgr-11-196-benchmark-receipt.json)

`npm run probe` passed all 86 macOS checks and regenerated the [launch report](../../../probe/reports/darwin-arm64.json). The targeted reaction-notification, transcript-benchmark and probe-evidence suites exited zero with 28 passes and two existing TODOs for missing Windows and Linux reports. The tests re-derived the source digest, open timings, median trace, scroll geometry and screenshot hash from the produced artifacts.

Host load comparability remains unverified because the fresh report omits a load measurement.
