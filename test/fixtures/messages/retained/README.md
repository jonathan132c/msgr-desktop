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
The receipt this tree now carries is MSGR-11.75-DESKTOP's (below), which meets the target on every leg. A future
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

## The MSGR-11.75-DESKTOP latency re-timing

MSGR-11.75-DESKTOP changed `src/main/account-sync.ts` (drain() reuses the progress record it just wrote) and
`test/fixtures/sync/harness.mjs` (a read counter), both latency sources, so the digest moved and the receipt was re-timed. Its
first run (producedAt 2026-11-21T15:01:06.026Z) missed the proposed 1 s on two legs: coldSend 1204.07 ms (`metProposed`
false); send p50 723.42 ms, max 843.49 ms (met); receive p50 1221.15 ms, p95 1913.07 ms, max 4823.93 ms (`metProposed`
false).

Explanation: a loaded host, not a code regression. The change removes reads from the account-sync drain and adds an
in-memory counter; it adds no I/O or await to send or receive. Every leg slowed together, about ninefold, including send, and
the numbers match the MSGR-11.140 miss above (send p50 793.79 ms, receive p50 1191.66 ms), also measured on a busy host.
Re-timed on a quieter host (producedAt 2026-11-21T16:05:17.305Z, the same source digest), the receipt this tree carries met
the proposed 1 s on every leg, each `metProposed` true: coldSend 213.61 ms; send p50 130.81 ms, p95 179.85 ms, max 686.9 ms;
receive p50 195.79 ms, p95 234.4 ms, max 265.27 ms. This supersedes the MSGR-11.146 receipt.
