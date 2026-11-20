# Retained message evidence

`latency-<platform>-<arch>.json` is the MSGR-14.1-DESKTOP online-delivery latency receipt (`npm run messages:evidence`,
`../write-retained.mjs`), gated by `test/messages-latency.test.mjs` against `../latency-evidence.mjs` `latencyDigest()`. Its
1 s figure is the story's PROPOSED target over the controlled in-process relay fake; `metProposed` is an observation, never a
verified pass, and it is not a gate.

## The MSGR-16.4-DESKTOP receive-path miss (MSGR-11.113-DESKTOP N2)

MSGR-16.4-DESKTOP (fd5e81e) changed `src/main/account-sync.ts`, a latency source, so the digest moved and the receipt was
re-timed. That run (producedAt 2026-11-07T16:40:04Z) recorded the receive leg as p50 388.56 ms, p95 1152.41 ms, max
2951.64 ms, `metProposed` false. The run before it (fd5e81e^, 2026-11-07T12:06:41Z) had p50 105.63 ms, max 132.57 ms, met.

Explanation: a loaded host, not a code regression. The only latency-source change in fd5e81e added two counters to
`stats()`'s extensions (`usernameSync`, `usernameLinkSync`) and widened one family comparison. That change does no I/O, adds no
await and does nothing per receive that costs milliseconds. In the same run, every leg was slower, including send, whose code
was unchanged (max 81.44 -> 264.83 ms). The 20 receive runs swung between 130 ms and 2951 ms: 326 ms
(run 0), 1152 ms (run 11), 2951 ms (run 16), then 130 ms (run 19). The slowdown followed host load rather than any one code
path. A code regression would slow every run by roughly the same amount.

Disposition: no fix, because there is nothing to fix. Later re-timings on the same host met the target again. The receipt
this tree carries (1acafb4, MSGR-11.161-DESKTOP; producedAt 2026-11-20T10:54:13Z) records receive p50 100.27 ms, max 108.87
ms, `metProposed` true. MSGR-11.113-DESKTOP changes no latency source (`username.ts` and `account-sync-reducers.ts` are not in
`latencySources`), so it keeps that receipt byte-identical and does not re-time it. A future re-timing that records a miss
should say why here.
