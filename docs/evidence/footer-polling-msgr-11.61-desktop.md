# MSGR-11.61-DESKTOP footer polling correction and coverage

The rejected-status-poll nit is addressed in `src/renderer/footer.js`. Previously, a rejected `idle.status`
invocation rendered `unavailable`, cleared the footer, hid the launch banner and ended polling for the session.
The existing controller now retains its last successful state, skips rendering on rejection and schedules another
poll. A later successful answer updates the same display in the same window.

Retries keep the last successful state's cadence: one second while unlinked, one minute once linked. Before any
successful answer, a rejection retries as unlinked. Scheduling still happens only after the current invocation
settles, with one timer at a time. The first successful linked answer still decides launch-banner visibility;
rejection does not consume that decision. Authenticated renewal still hides the banner, and later warnings do not
reopen it. Text writes still occur only when the copy changes.

## Regression coverage

`test/idle-capability.test.mjs` executes the production renderer script through the existing `footer-ui.mjs`
fixture. Successful responses use the production dispatcher, idle boundary and idle-expiry status with controlled
clocks; rejected invocations and timer firing are controlled at the bridge and timer seams.

| Regression | Assertions |
|---|---|
| R1 | Normal, warning/banner and expired displays survive exactly one rejected invocation unchanged, with no render, the same nodes and one minute-cadence retry. A later success updates the display; a later unlinked answer clears the expired display. |
| R2 | An initial rejection retries in one second without rendering. The first linked success still raises the launch warning. An unlinked success followed by rejection and linked success also preserves the launch decision. |
| R3 | A held invocation has no pending timer or overlapping request. Its rejection rearms one retry. Consecutive rejections retain one retry at either previous cadence and recover on success. |
| R4 | Rejection and unchanged success write no footer or banner text. Changed countdowns update both regions; renewal restores normal copy and hides the banner; a later warning updates only the footer. |

Asynchronous assertions await named, bounded invocation-entry, render or scheduling signals. The existing
MSGR-11.117 countdown, singular-day and renewal regressions remain in place, along with the read-only capability,
payload/sender refusal, startup-link race, day-38 transition, strict IIFE, text-only rendering, CSP and token checks.

## Validation handoff

No setup, build, lint, typecheck, tests or Electron probe were run in the implementation step; the controller owns
validation. Build fresh output before running `node --test test/idle-capability.test.mjs`.

Changing `footer.js` changes the launch-source digest. The controller must regenerate the retained
`test/probe/reports/darwin-arm64.json` and any changed screenshot pair through a real Electron probe, then validate
with `test/probe-evidence.test.mjs`; the report and digests have not been edited manually. Native appearance,
Windows/Linux behavior and live OS/device evidence remain unverified. Firing a queued footer timeout demonstrates
poll progression only: these regressions do not establish a real 45-day expiry, wipe or transport/decrypt behavior.
