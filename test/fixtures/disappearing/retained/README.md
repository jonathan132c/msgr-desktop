# MSGR-14.9-DESKTOP retained evidence

- `prefix-red.json`: `node test/fixtures/disappearing/prefix-red.mjs` against the BASE behavior (the base sweep
  `search.ts pruneExpired()` that the base `main.ts` interval called; the base `main.ts` and `security.ts` read from the
  worktree's HEAD commit). Every case is red: R1 the expired message's attachment pointer and thumbnail survive the sweep,
  R4 its unread badge survives, R2 no launch sweep runs before the link flow, R5 no timer capability exists.
- `fixed.json`: the same script with `--fixed` over this change (the disappearing scheduler's sweep, the current sources):
  every case green.
- The behavior suites are `test/disappearing.test.mjs`, `test/disappearing-capability.test.mjs` and
  `test/disappearing-ui.test.mjs` (`npm run check`; node:test output per run).

## Named scope and gaps

- Notifications: desktop has no OS notification or tray subsystem yet. The notification surface the sweep clears is the
  chat list's unread / mention badge. No OS-notification evidence is claimed.
- Expiry basis: a received message still expires at its receipt time + its timer (the board copy says "for them, when they
  read it": the read-start countdown is a named gap). No timer change rewrites an existing message's expiry, and an expired
  (tombstoned) id is never stored again.
- The stored attachment ciphertext file stays until the wipe (unopenable once its pointer, the only key, is nulled).
- No timer-picker or system-row artboard in Desktop.dc.html; Custom time (DesktopSettings.dc.html's ninth option) has no
  capability; group and Note to Self timers are not settable here (the published timerUpdate names a destinationAci only).

## Deferred observations: NOT passed

- A live phone applying this computer's `timerUpdate` / `privacySync` and showing its own timer-change row, and the reverse
  (an attended two-device run).
- A real OS screen lock / relaunch on a signed build, and the operator-attended release checks.
- The contract receipts of the kit's contract gate for `contracts/msgr-14-9-desktop.yaml` (the lane's Contracts phase).
