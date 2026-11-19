# MSGR-16.5-DESKTOP evidence status

Implementation uses one encrypted `inbox/appearance` record on this computer. It is available while the device store is open,
including on link/onboarding screens, and goes with the store on unlink or idle expiry. Nothing syncs to another device.
The renderer's first paint may follow the OS until the asynchronous restore answers.

## Pre-fix red run

`prefix-red-appearance.log` was written by `node test/fixtures/appearance/prefix-red.mjs 9f2164a` (the worktree base) on
darwin-arm64. The generated restore proof plants a sealed Dark record, reopens the real store and loads only the scripts in
the base's shipped markup; on the base it fails at the assertion `stored Dark is restored before input` (no missing-module
failure: the runner refuses to write the log otherwise). In the same run the revised Settings copy pin (the base still says
"Not saved yet") and the fixed-px font-size scan (every px type size it lists) are red too.

## Electron evidence

Re-run on this macOS host after the source changes, through the producers (never restamped by hand):
`npm run probe` (test/probe/reports/darwin-arm64.json, result pass), `npm run layout` (test/layout/reports/darwin-arm64.json,
55/55) and `npm run bench:transcript` (test/fixtures/transcript/retained/bench-darwin-arm64.json, both proposed targets met;
an earlier run on a contended host missed the 300 ms chat-open p95 and was replaced by the uncontended re-run).

## Text size and preview colours, measured in Electron

`npm run layout` (test/layout/text-size.mjs) opens the production entrypoint in two production-sandboxed windows that
differ only in Chromium's default text size (webPreferences defaultFontSize 16, then 24: the rem base the OS / browser
text-size setting moves), enters Settings through the rail and measures every element: the root goes 16 -> 24 px, every
text-bearing element's computed size scales by exactly 1.5 (none stays fixed) and the shown Settings headings render 1.5x
taller. Elements with no text of their own (icon-only buttons, their SVG, the diagnostics checkbox) keep Chromium's UA
control font; they are listed in the report (`textlessControlFont`) and still grow. The same run measures the Appearance
previews' painted colours: the light / dark bg and accent of the shared tokens in either active theme. settings.css reads
them through tokens.css's generated mode-fixed names (`--light-color-bg`, `--dark-color-accent`, ...), emitted by
design/tokens/validate.mjs from the same token artifact; settings.css holds no colour literal.

## Scope and deferred observations (NOT passed)

The UI suites measure two DOM harness windows over one production dispatcher and encrypted store, with controlled media
queries, visibility and clock. Production currently opens one BrowserWindow; a live second OS window is not claimed.
The text-size run changes Chromium's default text size directly; driving each supported OS's own text-size control
(macOS, Windows, Linux) on a native host is still a deferred observation, not a passed test.
The existing token validator remains responsible for both themes' contrast; this ticket changes no token values.
