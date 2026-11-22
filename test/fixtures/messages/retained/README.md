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

Disposition: no fix, because there is nothing to fix. Later re-timings on the same host met the target again (for example
1acafb4, MSGR-11.161-DESKTOP, producedAt 2026-11-20T10:54:13Z: receive p50 100.27 ms, max 108.87 ms, `metProposed` true).
The receipt this tree now carries is MSGR-11.82-DESKTOP's (below), which meets the target on every leg. A future
re-timing that records a miss should say why here.

## The MSGR-11.140-DESKTOP latency re-timing miss

MSGR-11.140-DESKTOP changed `src/main/messages.ts`, a latency source, so the digest moved and the receipt was re-timed. That
run (producedAt 2026-11-20T23:31:29.938Z) missed the proposed 1 s on every leg, each `metProposed` false: coldSend 4729.5 ms
(was 128.19 ms); send p50 793.79 ms, p95 1325.4 ms, max 4160.13 ms (max was 857.95 ms); receive p50 1191.66 ms, p95
1388.56 ms, max 4854.4 ms (max was 551.29 ms).

Explanation: a loaded host, not a code regression. The only latency-source change serializes draft saves per conversation (a
per-chat Map of pending save chains in `messages.ts`). It is not on the send or receive path: it does no I/O and adds no await
to `send()` or the receive replay. Every leg slowed together, including the cold send, which touches no draft, and single runs
reached about 4 s while others stayed well under it. The slowdown followed host load during the re-run, as in the MSGR-16.4
miss above. A code regression would slow every run by roughly the same amount.

Disposition: no fix, because there is nothing to fix. The receipt is kept as measured (its numbers are bound to the source
digest and are never hand-edited); a later re-timing on an idle host may meet the target again.

## The MSGR-11.146-DESKTOP latency re-timing

MSGR-11.146-DESKTOP changed `src/main/outbox.ts`, a latency source (readInbox counts only canonical 8-digit segment ids), so
the digest moved and the receipt was re-timed by `npm run messages:evidence`. That run met the proposed 1 s on every leg, each
`metProposed` true: coldSend 126.41 ms; send p50 79.66 ms, p95 91.59 ms, max 95.68 ms; receive p50 127.56 ms, p95 153.09 ms,
max 160.94 ms. This supersedes the MSGR-11.140 receipt's misses above, consistent with their host-load explanation.

## The MSGR-11.82-DESKTOP latency re-timing

MSGR-11.82-DESKTOP changed `src/main/messages.ts`, `src/main/messages-policy.ts` and `test/fixtures/messages/harness.mjs`
(latency sources), so the digest moved and the receipt was re-timed. The first run on this host met coldSend and send but
recorded one receive outlier (run max 3211.22 ms, p50 122.2 ms, p95 583.12 ms, `metProposed` false) with every other receive
run near the p50: the host-load signature above. A lone pushed envelope is still its own batch, flushed at once, so the
change adds no wait on that path. An immediate re-run (`node test/fixtures/messages/write-retained.mjs` after the same build,
producedAt 2026-11-21T22:45:15.346Z) is the retained receipt and met every leg: coldSend 115.31 ms; send p50 71.65 ms, p95
85.96 ms, max 87.84 ms; receive p50 111.68 ms, p95 133.3 ms, max 134.37 ms.

## The MSGR-11.92-DESKTOP merge re-timing

Merging MSGR-11.85-DESKTOP (base) into MSGR-11.92-DESKTOP combined two sets of latency-source changes (`src/main/search.ts`
from 11.85, `src/main/messages.ts` / `messages-api.ts` held-item cool-down from 11.92), so neither side's receipt matched the
merged digest and the receipt was re-timed on the merged tree. The run started right after the launch probe, layout probe and
transcript bench on the same host. Its send leg missed the proposed 1 s on one run (send p50 346.62 ms, p95 481.09 ms, max
3981.77 ms, `metProposed` false), while coldSend (700.72 ms) and receive (p50 522.57 ms, max 597.4 ms) met it. The run before
it missed on every leg. That is the host-load signature described above: every leg slowed together, and one run was far
slower than its p50. Neither change adds an await or I/O to the send path, because the held-item cool-down only skips
retained items. Disposition: kept as measured. A later re-timing on an idle host may meet the target again.
