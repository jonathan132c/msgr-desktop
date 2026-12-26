# MSGR-16.16-DESKTOP — Performance targets: the conflict, the workload and the refusal

This record is durable. The generated report (`test/fixtures/perf/retained/<digest16>/performance-report.{json,md}`, `npm run perf:report`) carries the
same facts for the current sources; this page is the human-readable decision record for MSGR-16.14-DESKTOP. It is not an engineering sign-off, and
it fabricates none.

## The unresolved specification conflict

`docs/product/desktop-spec.md` says, verbatim:

- line 320: "Targets are proposals to confirm with engineering; none has been measured yet."
- line 334: "Under 400 MB with 3 windows open and media loaded."
- line 370: "so the 400 MB budget above stays a hard limit."

So the memory budget is a proposal in one place and a hard limit in another, and "MB" is not defined (10^6 or 2^20 bytes). The harness resolves nothing:
it judges STRICTLY below 400,000,000 bytes and records the MiB figure beside it. The decision is **unresolved**, owned by MSGR-16.14-DESKTOP. The
release-policy check (`npm run perf:release-check`) refuses until an approval record for `memory` names BOTH a unit (`MB` | `MiB`) and a classification
(`hard-limit` | `proposal`).

## The six targets (all `proposed`)

| target | threshold | producer |
| --- | --- | --- |
| startup | chat list visible <= 1500 ms (p95 of 20 warm launches; the first launch of a session reported apart) | MSGR-16.16-DESKTOP `npm run bench:startup` |
| chatOpenPaint | a 10,000-message chat paints <= 300 ms (warm p95 AND the cold first open) | MSGR-13.10-DESKTOP `npm run bench:transcript` |
| scrolling | 60 fps, met at the 59 fps floor, single column (13.10) AND each of three columns (16.16) | MSGR-13.10 and MSGR-16.16 |
| search | 100,000 messages <= 500 ms (worst warm p95 over the named queries) | MSGR-13.3-DESKTOP `npm run bench:search` |
| delivery | send and receive <= 1000 ms over the CONTROLLED relay; "reaches the phone" is never measured here | MSGR-14.1-DESKTOP `npm run messages:evidence` |
| memory | peak total working set over every Electron process, three media-loaded columns, STRICTLY below 400,000,000 bytes | MSGR-16.16-DESKTOP `npm run bench:memory` |

Every figure lives once, in `src/main/performance-policy.ts` (`performanceTargets`). A producer or the report that carries another figure makes
`test/perf-policy.test.mjs` / `test/perf-report.test.mjs` red; a threshold is never widened to make a result pass.

## Exact target-host workload for MSGR-16.14-DESKTOP

Required hosts: macOS 13+, Windows 10, Windows 11, Debian x64, Ubuntu x64. The reference machine ("a mid-range laptop") is **undefined**: engineering must
name one. Per target (`targetHostWorkload` in the policy, pinned against the producers' own constants by `test/perf-policy.test.mjs`):

- startup: a linked, synced store of 40 chats (mulberry32 seed `0x1610`), the production window (1120x760), 1 first launch plus 20 warm launches, each a fresh
  process and profile; "visible" is the chat rows listed AND a measured rect (height > 0, inside the viewport) with the onboarding route hidden. Cold start
  after a reboot is NOT measured.
- memory: 3 accepted chats, one per column; 40 text messages and 4 seeded 800x600 PNGs (seed `0x1611`) each, delivered by real libsignal peers through the
  production receive path; a 1700x900 window restored to three columns by `chats.layout`; two states (thumbnails loaded; the image viewer open on one image),
  12 `app.getAppMetrics()` samples per state 250 ms apart; judged on the peak total working set.
- scrolling: 5 programmatic passes of 240 frames over the 10,000-message chat (13.10) and one pass of 240 frames in each of the 3 columns (16.16).
- search: 100,000 messages in 200 conversations (seed `0x13033`), 40 runs per query. chatOpenPaint: 10,000 messages (seed `0x1310`), 41 opens, the first cold.
- delivery: 20 runs over the in-process relay fake; the attended run needs a real phone on a real network.

## What is recorded and what is not

The report records, per target and per required host, `measured-met`, `measured-missed` or `incomplete` with a reason: `no-artifact`, `stale-digest`,
`host-unavailable` (no artifact from that host at all), `harness-failed`, `controlled-only` (delivery) or `target-host-undefined` (startup). Only a macOS
arm64 host was available: Windows 10 / 11 and Debian / Ubuntu x64 are `host-unavailable`. A miss on this host is recorded, not hidden. Named gaps: the
startup path rebinds the production composition over a seeded store (no configured server, no OS keychain unwrap); the startup time includes the child's renderer-to-main reply hop and the stdout pipe (always against
the proposal; each run's `marks.frameMs` records the in-child part, MSGR-11.294-DESKTOP); the memory harness's main process also
hosts its fixture composition and an in-process media decoder; working set counts shared pages.

## The refusal

`npm run perf:release-check` applies `performanceReleaseDecision(report)` with the production approvals, which are EMPTY, so it exits 1 with the closed
reasons (`threshold-unapproved`, `conflict-unresolved`, `evidence-missing`, `evidence-stale`, `evidence-incomplete`, `host-missing`, `target-missed`,
`malformed-report`) and the outstanding `<kind>:<target>[:<host>]` items. It is deliberately a CLI only: it is not wired into `scripts/installer.mjs` or the
updater, so no installer is refused today; MSGR-16.14-DESKTOP consumes it. The allow path exists only for injected approvals in a test and authorizes no release. It never trusts what a supplied report cites
(MSGR-11.294-DESKTOP): every cited artifact is opened and every outcome re-derived, so a missing artifact is `evidence-missing` and a differing outcome `evidence-stale`.
