# Manual tests

Observations that only exist outside this checkout (a live GitHub Actions run, a device, a signed
release). Each entry names its command, what to expect, and its status. A step stays **PENDING**
until someone executes it and records the run; an automated test in `test/` is never a substitute.

## MSGR-17.11-DESKTOP: nightly runs unit tests only

Status: **PENDING (post-merge; not executed).** Not required before opening the PR.

The automated proof is `test/nightly-workflow.test.mjs`: it reads `.github/workflows/nightly.yml` and
asserts schedule + workflow_dispatch triggers only, one `unit-tests` job, `npm ci --ignore-scripts`,
`npm run check` as the gate with nothing defeating its exit code, and no probe / layout / transcript
bench / Electron step. It fails against the base (origin/main had no nightly workflow), retained as
`test/fixtures/ci/retained/msgr-17-11-desktop-prefix-red.log`.

After merge to `main`, observe one completed nightly run:

1. `gh workflow run nightly.yml --ref main` (or wait for the `0 3 * * *` UTC schedule).
2. `gh run list --workflow=nightly.yml --limit 1` and note the run id.
3. `gh run view <id> --json jobs --jq '.jobs[].name'`: expect exactly `unit-tests`, no UI or
   end-to-end job.
4. `gh run view <id> --log`: expect the `npm run check` step with the `node --test` summary, and no
   Electron launch, `npm run probe`, `npm run layout` or `npm run bench:transcript` execution.
5. Confirm the run's conclusion follows the unit step (a failing unit test fails the run).

Record the run URL, date and result here, then change the status to PASSED or FAILED.

## MSGR-15.9-DESKTOP — Encrypted voice media leg

Status: **PENDING (attended release check; MSGR operator).** Run record so far: 2026-12-01, darwin-arm64
(macOS 26.6.2, Electron 45.0.0), `npm run call:media` run by the MSGR-15.9 implementation lane on the development
host: `call media proof: pass`, every requiredChecks entry passed, retained as
`test/call-media/reports/darwin-arm64.json`. Windows and Linux have no run yet. The automated suites (`test/call.test.mjs`,
`test/call-capability.test.mjs`, `test/call-peer.test.mjs`, ...) prove signaling, key agreement and the clean end
between two controlled peers; this step is the real media leg they cannot run: two real Chromium renderers,
DTLS-SRTP and Opus through the local TURN fixture.

The launcher (`test/call-media/launcher.mjs`) is ready for this run: the file-backed test tone is written inside the
running Electron app bundle on macOS, where the sandboxed audio service can read it (never `--no-sandbox`); each
window is 1280 x 800, where the details column and its Call control (`#call-place`) are laid out, which the launcher
asserts by measuring the control before anything else; and received audio is measured at a synthetic analyser sink
(an AudioContext with no output device; the windows' audio is muted), not a hardware output, which the report's
`output` field names.

Actions:

1. From an interactive desktop session whose audio capture works (logged in at the console, not over SSH or a
   headless CI runner), in this checkout: `npm ci --ignore-scripts`, `node node_modules/electron/install.js`.
2. `npm run call:media`. Two windows open; the launcher clicks Call, Answer and End call itself. Do not use the
   windows while it runs (about a minute).

Expected observations (the console prints one `PASS` line per entry and ends `call media proof: pass`). Every
requiredChecks entry of `test/call-media/evidence.mjs` passes, in this order:

- canary: two production renderer windows loaded the bundled entrypoint with the production preload
- the Call control (#call-place) is visible and hit-testable at the launcher window size
- capture: the sandboxed audio service read the file-backed test tone (the preflight stream carries it)
- both phones are offline: neither phone device ever connected
- caller places and callee answers through the production call UI, both reach in-call
- microphone: only audio-only media permission was requested, granted only while each call asked
- audio only: each peer sends and receives exactly one audio track and no video
- each media peer is built relay-only from exactly the TURN URIs the server returned
- only relay candidates were gathered, signaled and applied on both sides
- the selected ICE pair is relay to relay over UDP TURN on both sides
- media is encrypted: DTLS connected with an SRTP cipher on both sides
- the relay authenticated every allocation with the long-term credential after an unauthenticated challenge
- the relay carried DTLS and SRTP in both directions, and nothing it relayed was unclassified
- voice flows both ways: each receiver decodes Opus packets with non-zero audio energy
- tone heard: each receiver's <audio> sink is playing and the sender's tone is measured at the synthetic analyser sink
- signaling was sealed: every signal was a call envelope and the message relay saw no SDP, fingerprint, ICE password or TURN credential
- End call ends both sides cleanly: hangup for the caller, peer-hangup for the callee
- after the end: both peers closed, every microphone track stopped, both sinks cleared, the mic permission withdrawn
- after the end: both relay allocations were released

In short: a relay-to-relay pair, DTLS connected with an SRTP cipher, Opus packets with non-zero audio energy, the
tone heard, and a clean end.

Retained report: a passing run writes `test/call-media/reports/<os>-<arch>.json` (for example
`darwin-arm64.json`; no path, address, credential or SDP), which `test/call-media-evidence.test.mjs` then verifies
against the current sources. Commit it with the run's date here.

A failing run is retained under `test/call-media/attempts/` and never read as proof. A run whose host audio capture
is unavailable (headless, no capture device, capture never settling) ends `call media proof: incomplete` and is
recorded as **incomplete evidence, never as a failed criterion**; re-run it on a host whose capture works.
