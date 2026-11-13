# MSGR-15.18-DESKTOP evidence inventory

Evidence for the source-readiness repair is **pending controller execution**. The retained Node and native reports
predate this repair and have different source digests; they do not establish freshness for the current candidate.
The implementer was instructed not to run setup, builds, tests, lifecycle wrappers or probes in this sandbox.
Test source and procedures are not passing evidence. Retained outcomes and digests must only change through their runners.

Controller runners (fresh production build required):

- `node test/fixtures/profiles/prefix-red.mjs 68d81d84ef97edc9244c58a3b4428239174dd039` exports the baseline inside this worktree,
  overlays baseline-compatible tests only, and retains three actual semantic failures in `prefix-red-profiles.log`.
- `npm run profiles:evidence` runs the codec/contract/ports/receive/own-sync/UI/privacy/lifecycle suites. It writes terminal
  `driven-tests.tap` and `profiles-cases.json` with each observed case, exit status, output hash and current source digest.
- `npm run probe` runs `test/probe/profiles.mjs` in the production Electron window, through the production bridge and
  isolated utility process, and writes `native-<platform>-<arch>.json` and `ui-<platform>-<arch>.png`. Fictional fixtures only.
- Regenerate affected existing launch, layout, search, transcript and message-latency reports through `npm run probe`,
  `npm run layout`, `npm run bench:search`, `npm run bench:transcript` and `npm run messages:evidence`.
- The workflow runs the full `npm run check`; the implementer does not claim its result.

After the final source edit, run both `npm run profiles:evidence` and `npm run probe` against that same candidate,
then run `node --test test/profiles-evidence.test.mjs` to verify both reports against the shared `profileDigest()`.
If any digested source changes between runs, regenerate both reports through their runners before the full gate.
Do not copy a digest between reports or relax the freshness assertions. The revision-guard regression is included in
`test/profiles-lifecycle.test.mjs` and is retained by `npm run profiles:evidence`.

Not evidence of: real OS lock/capture, Windows/Linux native hosts or OS floors, occlusion/capture resistance, live
phone/linked-device edit convergence, live relay/object storage, signing, or operator-attended release checks. Each
remains incomplete until actually observed. In-process lock signals test event wiring only. Node worker-host tests
exercise production decoding in another process but do not establish Electron utility-process placement; that is the
separate native probe. The ten-byte normative avatar proves cipher bytes, not a decodable photo. The closed phone
snapshot omits address-book-only contact names. An edit that sends no existing own-device content notification has
no immediate wire trigger here; lifecycle refresh and live convergence remain separate observations.
