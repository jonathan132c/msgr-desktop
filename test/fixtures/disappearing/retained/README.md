# MSGR-14.9-DESKTOP retained evidence

- `prefix-red.json`: `node test/fixtures/disappearing/prefix-red.mjs` against the BASE behavior (the base sweep
  `search.ts pruneExpired()` that the base `main.ts` interval called; the base `main.ts` and `security.ts` read from the
  worktree's HEAD commit). Every case is red: R1 the expired message's attachment pointer and thumbnail survive the sweep,
  R4 its unread badge survives, R2 no launch sweep runs before the link flow, R5 no timer capability exists.
- `fixed.json`: the same script with `--fixed` over this change (the disappearing scheduler's sweep, the current sources):
  every case green.
- The behavior suites are `test/disappearing.test.mjs`, `test/disappearing-capability.test.mjs` and
  `test/disappearing-ui.test.mjs` (`npm run check`; node:test output per run).

## MSGR-11.133-DESKTOP implementation handoff

Both assigned nits are addressed individually in this diff; neither is declined:

- Attachment cleanup recovery: `disappearing.ts` retains opaque message refs in the encrypted
  `inbox/disappearing-cleanup` record (`msgr-disappearing-cleanup/1`, exactly `format` and `messages`) before search writes
  any tombstone. The optional typed `sweepExpired(beforeWrite, limit)` hook runs after all affected history/index validation,
  on the search writer's queue. A journal write failure prevents tombstoning; malformed records refuse without overwrite.
  Only cleanup identifiers are retained, with no content or attachment keys. At most 100,000 unique refs are accepted;
  each sweep admits only as many new tombstones as fit beside retained work. A full journal skips history/index work
  and drains retained cleanup; additional expirations remain hidden at read time and enter a later bounded sweep.
  Pending refs are never evicted, and malformed or oversized persisted journals still refuse. Both attachment records are
  nulled idempotently before the journal is acknowledged with an empty list. Later production sweeps drain it even when
  search returns no newly tombstoned messages, including after a real store reopen. Unread subtraction applies only to
  newly tombstoned messages and settles before attachment cleanup can fail; cleanup retries never subtract it again.
  `test/disappearing.test.mjs` adds named MSGR-11.133 regressions for pointer/thumbnail failures, repeated retries with
  another receive between them, reopen, acknowledgement failure, journal persistence failure, malformed state, merging
  later expirations, outgoing/already-read unread controls, send/receipt expiry bases and explicit scheduler stop.
  Capacity regressions cover full and nearly full journals with repeated controlled cleanup failures, later expirations,
  and 100,001 simultaneous expirations through production history writes and successive bounded sweeps. Assertions pin
  retained refs, journal sizes, tombstones/postings, attachment records, unread counts and preserved live controls.
- Shared-index batching: `search.ts` gathers every affected conversation's refs and incoming ranks in a read-only pass,
  then calls the shared tombstone/reindex/writeAll path once. `test/search.test.mjs` adds the named shared-shard regression
  with two conversations spanning multiple history segments, equal ids across conversations, incoming/outgoing/system
  controls and an unaffected conversation sharing the same shard. It asserts one affected-shard read/write, one write per
  affected segment, exact tombstones and remaining posting locators, refs/ranks, production search results, no manifest
  rewrite and a no-op retry. A corrupt later conversation's affected shard must refuse the entire batch before any write.
  A bounded multi-conversation regression also pins exact retained refs and incoming ranks across batches, one shared-shard
  write per batch, deferred expiry filtering, and no history scan or reindex preparation when cleanup capacity is zero.

Targeted runs on darwin-arm64 after a fresh `npm run build`: `test/disappearing.test.mjs`, `test/search.test.mjs`, the
disappearing/search capability and UI suites, `test/transcript-ui.test.mjs`, `test/security.test.mjs`, the message-delete and
chat-actions suites, and the separate attachment controls (`failed download`, `tampered object`, `stop()`) in
`test/attachments.test.mjs`. No pre-fix red run of the new MSGR-11.133 regressions was retained: the historical MSGR-14.9
`prefix-red.json` / `fixed.json` above are not evidence for them.

The source change invalidated the retained bench digests; `npm run bench:search` and `npm run bench:transcript` were re-run
on this host (genuine measurements, not edited), and `test/search-bench.test.mjs`, `test/transcript-bench.test.mjs`,
`test/probe-evidence.test.mjs` and `test/workspace-layout.test.mjs` pass against the current sources (the probe report was
re-run; the layout sources are unchanged). The repository's `npm run check` acceptance remains pending the controller's
passing receipt. These checks do not resolve any deferred live-phone, OS/signed-build or contract-gate
observation below. The workflow owns staging, commit and the eventual PR description's accounting for both nits.

MSGR-11.139-DESKTOP addendum (correcting the paragraph above): the `npm run bench:search` re-run retained with this
change (commit 3fe0b02, `test/fixtures/search/retained/bench-darwin-arm64.json`) recorded the proposed 500 ms warm-P95
target as MISSED: `target.worstP95Ms` went from 35.84 to 531.32 and `met` from true to false, the worst query being
`prefix (2 letters)` (p95 531.32 ms, max 787.02 ms). The same run's `buildMs` 206952.48 and `reopenMs` 1035.88 (later
re-runs on this host: about 109035 and 79.59) point to heavy host load during that gate run rather than a query-path
regression, but the handoff above said only that the benches were re-run and omitted the miss. The artifact itself was
honest (`scripts/search-bench.mjs` records a miss rather than failing, and `test/search-bench.test.mjs` re-derives
`target.met`); only this prose was incomplete. The miss is superseded on main: the retained artifact was re-measured
since (latest by MSGR-360, 707f5d4) and now records `worstP95Ms` 31.75, `met: true` against the current source digest.
The measured JSON is not hand-edited and no new bench run is part of this addendum.

## MSGR-11.109-DESKTOP pre-fix red and fixed runs

- `prefix-red-msgr-11-109.log`: `node test/fixtures/disappearing/prefix-red.mjs MSGR-11.109 <base>` (base 3fe0b02e809f,
  git archive, overlaid with ONLY `test/reactions-capability.test.mjs`, `test/disappearing-capability.test.mjs` and
  `test/disappearing-ui.test.mjs`, built with the base sources). Red, each on its own assertion: AC2 the menu has no
  trigger-derived position and the CSS is the in-flow margin rule; AC3 the destination's known timer line is hidden at the
  switch; AC4 no roving tabindex; AC5 Tab leaves the menu open; AC6 the renderer's own table / sentences (source pin, the
  registry's answer fields, the rendered options vs the canonical values); AC7 the "when they read it" copy. AC1 is a
  test-only fix (the production preload list was already right): its signal is the in-test control showing the old
  prefix-anchored pattern accepting a channel inserted before `preview.generate`, which the full-list pin rejects.
- `fixed-msgr-11-109.log`: the same three suites with `--fixed` over this change: every case green.

## Named scope and gaps

- Notifications: desktop has no OS notification or tray subsystem yet. The notification surface the sweep clears is the
  chat list's unread / mention badge. No OS-notification evidence is claimed.
- Expiry basis: a received message expires at its receipt time + its timer, a sent one at its send time + its timer; since
  MSGR-11.109-DESKTOP the Settings copy says so ("for them, when they receive it"; the behavior did not change). No timer
  change rewrites an existing message's expiry, and an expired (tombstoned) id is never stored again.
- The stored attachment ciphertext file stays until the wipe (unopenable once its pointer, the only key, is nulled).
- No timer-picker or system-row artboard in Desktop.dc.html; Custom time (DesktopSettings.dc.html's ninth option) has no
  capability; group and Note to Self timers are not settable here (the published timerUpdate names a destinationAci only).

## Deferred observations: NOT passed

- A live phone applying this computer's `timerUpdate` / `privacySync` and showing its own timer-change row, and the reverse
  (an attended two-device run).
- A real OS screen lock / relaunch on a signed build, and the operator-attended release checks.
- The contract receipts of the kit's contract gate for `contracts/msgr-14-9-desktop.yaml` (the lane's Contracts phase).
