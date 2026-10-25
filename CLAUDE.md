@AGENTS.md

# msgr-desktop

Messenger Desktop: an Electron/TypeScript linked-device client for macOS 13+, Windows 10/11 and Linux. It is currently a sandboxed, local-only shell window with a hardened main process; the renderer has no Node, network or file authority, and its only privileged surface is one reviewed, typed IPC capability (MSGR-12.1-DESKTOP). The main process holds an encrypted device store whose key is wrapped by the OS secret store (MSGR-12.4-DESKTOP). Linking, messaging and calls are specified on the MSGR board but not yet built.

## Project Layout
```
msgr-desktop/
  src/main/            Electron main process (TypeScript, compiled to dist/main)
    main.ts            app entry: enableSandbox, BrowserWindow (+ preload), deny-all permission/window-open/navigation, renderer-directory-only file: request filter, ipcMain.handle per registry channel
    security.ts        shared security kernel: windowPreferences(), mayNavigate(), mayRequest(), windowOpenAction(), permissionDecision(), the capability registry, validateCapabilityRequest() and dispatchCapability(); the most-central file
    native-boundary.ts native protocol/storage boundary seam: one handler per capability; key-free stub until the native module lands
    device-store.ts    encrypted device store (MSGR-12.4-DESKTOP): openDeviceStore() -> typed fail-closed result; AES-256-GCM namespace records + attachments; main-process only, no renderer capability
    secret-store.ts    OS secret store seam: electronSecretStore(safeStorage) wraps the database key (Keychain/DPAPI/Secret Service); Linux basic_text refused
  src/preload/preload.cjs  sandboxed CommonJS preload: frozen window.msgr.invoke over the registry channel list only
  src/renderer/        static renderer shell copied as-is to dist/renderer (no JS)
    index.html         placeholder "Link desktop to phone" page with a strict CSP meta tag
    shell.css          temporary platform defaults (product tokens must come from the shared design export)
  scripts/copy-ui.mjs  build step: copies src/renderer into dist/renderer and the preload into dist/preload
  test/                node:test suites against the compiled dist/ output
    security.test.mjs  pins sandbox webPreferences, exact-entrypoint navigation, request filter, window-open and permission denial
    capabilities.test.mjs / boundary.test.mjs  pin the registry, fail-closed validation/dispatch and the preload channel sync
    architecture-record.test.mjs  pins docs/adr/0001-electron-architecture.md; lint-coverage.test.mjs pins the lint file list
    device-store.test.mjs / secret-store.test.mjs  the encrypted store's restore, byte-scan and fail-closed contract; fixtures/fake-secret-store.mjs holds the controlled secret-store fakes and the byte scanner
    probe/launcher.mjs `npm run probe`: hostile-renderer + request-filter probes against the production main process (needs Electron); writes the retained probe/reports/<platform>-<arch>.json
    probe/evidence.mjs shared launch-evidence contract (required checks, launch-source digest); probe-evidence.test.mjs gates the retained reports in check, so a launch-source change needs a fresh probe run
  docs/adr/            architecture decision records (0001: Electron architecture, MSGR-10.1-XREPO decision; 0002: encrypted device store)
  docs/product/        desktop-spec.md, desktop-coverage.md, epic-12..16.md: the MSGR desktop spec and epic drafts
  docs/signal-blueprint.md  architecture blueprint reference
  dist/                build output (gitignored; main.js is package.json "main")
  package.json         npm scripts (build/typecheck/lint/test/check/start), pinned electron + typescript
  tsconfig.json        strict TS config, rootDir src, outDir dist
  .audit/              scaffold/audit scratch artifacts (not product source)
```

## Code Conventions
- ESM throughout ("type": "module"). TypeScript uses NodeNext resolution, so relative imports carry the .js extension (e.g. './security.js').
- Security policy lives in small, pure, exported functions in src/main/security.ts. main.ts wires them into Electron, so tests can assert on them without launching Electron.
- Tests are plain .mjs files using node:test and node:assert/strict, one test() per guarantee, and they read the compiled dist output.
- Strict TypeScript with noUncheckedIndexedAccess; `as const` is used for literal security configs.
- Deny-by-default Electron hardening: handlers return false/deny/cancel unless explicitly allowed.
- Compact source style: short files and dense single-line handlers.
- Build is tsc plus a tiny copy script (scripts/copy-ui.mjs). No bundler and no linter/formatter dependency; lint is `node --check` syntax validation.
- Node built-ins are imported with the node: prefix (node:url, node:fs/promises, node:test).

## Key Invariants — Never Break These
- The renderer has no Node, network or file authority. Its only IPC authority is the frozen window.msgr.invoke bridge (src/preload/preload.cjs) over the reviewed capability registry in security.ts (MSGR-12.1-DESKTOP); every request goes through dispatchCapability(), which refuses unknown channels, malformed payloads, non-entrypoint senders and off-schema responses before/after the native boundary. No capability may carry protocol key material or expose registration/recovery keys. The preload is added in main.ts by spread, never inside windowPreferences(). windowPreferences() must keep sandbox:true, contextIsolation:true, nodeIntegration:false, webSecurity:true, allowRunningInsecureContent:false and webviewTag:false, and test/security.test.mjs pins each value.
- Navigation never leaves the exact bundled entrypoint. mayNavigate() is a strict equality check, so other origins, javascript:, other file: paths and the entrypoint with a query string are all refused.
- main.ts denies every window.open (setWindowOpenHandler returns 'deny'), every permission request and permission check, and cancels every web request that is not devtools: or a file: URL inside the bundled dist/renderer/ directory (mayRequest(url, rendererRoot)). app.enableSandbox() runs before the app is ready.
- The renderer CSP in src/renderer/index.html stays at least this strict: default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'. No inline or remote scripts.
- Network and crypto capabilities may only be added behind reviewed, typed boundaries introduced by the corresponding MSGR ticket. Never add them ad hoc to the renderer.
- Desktop never registers an account, and never creates, restores or holds the backup recovery key. The phone owns registration and links desktop by QR.
- This shell holds no account credentials. .env and secrets stay out of git (.gitignore).
- Tests import the compiled dist/main/*.js, so `npm test` always runs `npm run build` first. Never point tests at stale dist output.
- Electron and TypeScript are pinned exact versions (electron 45.0.0, typescript 7.0.2), and installs use `npm ci --ignore-scripts`. Electron is downloaded explicitly via node node_modules/electron/install.js.
- Product styling tokens must come from the shared design export (one design system with phone and tablet). shell.css holds only temporary platform defaults.
- Licensed AGPL-3.0-only, consistent with the other MSGR repositories.

<!-- BEGIN gantry (generated inventory — kept in sync by /scaffold-bootstrap & /scaffold-update; do not hand-edit between these markers) -->

## Quality Gate
```bash
npm run check
```
Run `/quality-gate` to run the full gate automatically.

## Custom Skills
- `/quality-gate` — Use when running this project's full quality gate — every test, lint, typecheck and build command it ships.
- `/run-desktop` — Use when launching the Electron shell locally to see a change running in the real app (npm start: build, then electron .).

## Custom Agents
- the `electron-security-reviewer` agent — Use when a change touches src/main/, test/security.test.mjs, or the renderer CSP — any diff that could widen renderer, navigation, or request authority.
- the `desktop-shell-engineer` agent — Use when implementing an MSGR ticket or any code change in the desktop shell — main process, renderer, copy script, or tests.
- the `toolchain-reviewer` agent — Use when a diff touches package.json, package-lock.json, tsconfig.json, or .gitignore — every change there is a gate change.

## Custom Workflows
- `/domain-review` — review the current diff across this project's domains, adversarially verify each finding, then run the quality gate.

## Flake Hunt
```bash
bash test/flake_hunt.sh '<gate command>' [N] [K]
```
Report-only: runs the gate N times (default 8) with K busy-loop CPU hogs alive (default: the core count), names every test row that was red in one run and green in another, and exits 0 either way.

Never assert on an asynchronous effect after a fixed sleep or right after the call that triggers it; wait on the effect's own signal (a promise the fake resolves, a pid exiting, a file appearing), bounded and named.

<!-- END gantry -->
