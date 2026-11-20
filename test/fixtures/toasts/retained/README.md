MSGR-19.3-DESKTOP retained evidence

`prefix-red.json` is the pre-fix red run: `node test/fixtures/toasts/prefix-red.mjs --base fd5e81ebd7ea59e7943cf1b9abfffaf7a0ae1544`
(after a fresh build) exports the base renderer scripts under the ignored `.audit/`, runs the AC1-focused-arrival and
AC2-inactive-column cases of `test/toasts-ui.test.mjs` against them, and records both intended assertion failures (no
focused-arrival toast; the incoming message missing from its open inactive column). It is not an acceptance pass. Only
the renderer is swapped; the main process is the current build.

The darwin-arm64 layout report (`test/layout/reports/darwin-arm64.json`, `npm run layout`) carries the toast geometry in
both themes, real Tab order with visible focus, and the 260 ms entry animation and its absence under EMULATED reduced
motion, from production card rendering over controlled renderer input. It proves geometry only, never receive or send.
These are historical measurements. The latest arrival fixes invalidate source-bound evidence; the controller must rerun
`npm run layout`, `npm run probe` and `npm run bench:transcript` on the native host after a fresh build, then run the report
validation tests. Do not update stored digests by hand. This implementation step runs no build, tests or native probes.
The pre-fix record's current-source hashes describe the sources when that red run was recorded, not the latest sources.

Pending observations, NOT passed: Windows/Linux focus, minimise, accessibility and reduced motion; the real OS
reduced-motion setting on macOS; live phone/relay convergence; inherited signing/device/release observations. A
production `waiting` quick-reply answer is not driven (the receive that raised the toast has already paired the peer).
