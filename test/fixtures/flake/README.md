# Retained flake-hunt reports

`flake-hunt-<platform>-<arch>.txt` is written by `node test/fixtures/flake/write-retained.mjs` (MSGR-14.22-DESKTOP): it runs
exactly `bash test/flake_hunt.sh "npm test" 8` (K = flake_hunt's default, the host's core count of busy-loop CPU hogs),
streams the report and keeps it here, since flake_hunt.sh is report-only (exit 0, stdout only). The writer sets flake_hunt's
documented row knobs (`FLAKE_HUNT_PASS_RE` / `FAIL_RE` / `TRIM_RE`) for node:test's spec output: `✔` rows are green; `✖` rows,
a failing test's `test at <file>:<line>:<col>` location and any `ENOTEMPTY` line are red rows. It then checks the two named
regressions separately (test/compose-ui.test.mjs, test/attachments-ui.test.mjs: no red row from that suite, no ENOTEMPTY row)
and appends the verdicts. A report is evidence for the host it names only; it is not part of `npm run check`.

Two SOLID rows are knob artifacts, not failures: `failing tests:` is node:test's own summary header (`✖ failing tests:`), and
`test/probe-evidence.test.mjs:53:3` is the location node:test lists for its two `todo` rows (the Windows and Linux launch
evidence named incomplete), which never fail the run.
