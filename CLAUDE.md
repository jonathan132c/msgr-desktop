@AGENTS.md

# msgr-desktop

Messenger Desktop: an Electron/TypeScript linked-device client for macOS 13+, Windows 10/11 and Linux. It is currently a sandboxed, local-only shell window with a hardened main process; the renderer has no Node, network or file authority, and its only privileged surface is the reviewed, typed IPC capability registry (boundary.status, MSGR-12.1-DESKTOP; link status/new code, MSGR-12.6-DESKTOP; diagnostics consent, MSGR-16.15-DESKTOP; signed-update status/install, MSGR-16.17-DESKTOP; Settings > Linked devices view/unlink confirm, MSGR-12.9-DESKTOP; idle-expiry status, MSGR-12.10-DESKTOP; delivery status, MSGR-12.12-DESKTOP). The main process holds an encrypted device store whose key is wrapped by the OS secret store (MSGR-12.4-DESKTOP). The first screen links the computer to the phone by QR (MSGR-12.6-DESKTOP), ending at an encrypted linked identity in `ready-for-initial-sync`, after which the main process publishes and rotates prekeys (MSGR-12.5-DESKTOP) and, over the one authenticated socket, persists-then-acknowledges pushed ciphertext envelopes and flushes an encrypted outbox of already-encrypted sends (MSGR-12.12-DESKTOP). Initial sync, the Signal session layer that encrypts/decrypts messages, the chat and compose UI, a tray icon and calls are specified on the MSGR board but not yet built.

## Project Layout
```
msgr-desktop/
  src/main/            Electron main process (TypeScript, compiled to dist/main)
    main.ts            app entry: enableSandbox, BrowserWindow (+ preload), deny-all permission/window-open/navigation, renderer-directory-only file: request filter, ipcMain.handle per registry channel
    security.ts        shared security kernel: windowPreferences(), mayNavigate(), mayRequest(), windowOpenAction(), permissionDecision(), the capability registry, validateCapabilityRequest() and dispatchCapability(); the most-central file
    native-boundary.ts native protocol/storage boundary seam: the boundary.status handler; key-free stub until the native module lands
    diagnostics.ts     private diagnostics policy (MSGR-16.15-DESKTOP): redacting log records, redacted crash records (no minidumps), opt-in crash collection (never uploads), diagnostics.* consent handlers, startPrivateDiagnostics() wiring
    diagnostics-store.ts  encrypted consent persistence in userData (fail-closed parse, atomic save), the bounded local crash store and legacy-plaintext migration
    diagnostics-crypto.ts AES-256-GCM diagnostics cipher; its key is wrapped by Electron safeStorage (no unavailable/Linux basic_text fallback)
    update-manifest.ts signed update metadata format msgr-update-manifest/1 (MSGR-16.17-DESKTOP; pure, single owner): Ed25519 envelope, exact fields, versions, artifact digest
    updater.ts         update state machine over injected ports (fetch/stage/install/timer); offers only verified metadata
    update-ports.ts    production ports: main-process node:https fetch, userData staging, shell.openPath installer hand-off, real timers
    update-boundary.ts update.status / update.install handlers (separate from native-boundary.ts)
    release-config.ts  release update configuration seam msgr-release-config/1: parse/loadReleaseConfig() of the build-time dist/release-config.json (Ed25519 public trust root + https feed) and composeUpdater(); missing/invalid -> unconfigured, no network; no defaults in source
    device-store.ts    encrypted device store (MSGR-12.4-DESKTOP): openDeviceStore() -> typed fail-closed result; AES-256-GCM namespace records (the `inbox` namespace one sealed file per record) + attachments; main-process only, no renderer capability
    prekeys.ts         linked-device prekey lifecycle (MSGR-12.5-DESKTOP): maintainPrekeys() rotates the signed EC/Kyber last-resort prekey after 48h, refills a one-time EC/PQ pool to 100 when the server count (GET /v1/keys/count) is below 10, natively verifies every key, persists libsignal records encrypted before publishing the msgr-prekey-upload-v1 body (Kyber raw, MSGR-1.10-SERVER); schedulePrekeys() wakes hourly or exactly when rotation falls due
    prekey-ports.ts    prekey composition: prekeyProvisioning() yields the native generator (link-native.ts prekeyNative, linked identity) + PUT /v1/keys publisher (device Basic auth over unlink-ports httpsAuthed) only when configured, linked and valid; else nothing, no network
    secret-store.ts    OS secret store seam: electronSecretStore(safeStorage) wraps the database key (Keychain/DPAPI/Secret Service); Linux basic_text refused
    provisioning.ts    device link flow (MSGR-12.6-DESKTOP): createLinkFlow(ports) newCode/receive/link state machine ending at ready-for-initial-sync, with its own REQUIRED expiry timer port (an unanswered code fails `expired` at codeLifetimeMs); staticLinkFlow for unconfigured/connecting/store-failed
    link-codec.ts      pure strict wire codec: QR URI, provisioning address frame, provisioning-put envelope, provisioning-plaintext, PUT /v1/devices/link body/response/error code
    link-native.ts     native adapter over the pinned @signalapp/libsignal-client: ephemeral keys, openEnvelope (X25519+HKDF+AES-GCM), IdentityKeyPair validation, registrationId/device password
    link-ports.ts      production ports: dist/server-config.json (msgr-server-config/1) loader, main-process wss provisioning socket, https PUT /v1/devices/link
    link-boundary.ts   link.status / link.newCode handlers (state, reason, public QR matrix only)
    identity-adapter.ts linked-device context (msgr-linked-device-context-v1): readLinkedDevice(store, native) for later prekey/delivery composition roots; main-process only
    qr.ts              QR encoder (byte mode, level M) producing the module matrix the renderer paints
    wipe.ts            local wipe (MSGR-12.9-DESKTOP): persistent marker first, key.wrapped first, then the store, marker last; completeWipeAtStartup(); the {format, deviceId}-only pending-revocation record
    unlink.ts          unlink service over injected ports: revocation watcher (close 4403/4401 = revoked; any other end -> 401 probe when the upgrade never opened, then jittered backoff reset only by a socket open for stableOpenMs, never a wipe), confirmUnlink() (durable marker, DELETE, then the same wipe), wipeSequence() (stop link, close store, wipe, reset windows, relink)
    unlink-ports.ts    production ports: authenticated wss /v1/websocket watcher (close codes; frames read only through the MSGR-12.12 delivery SocketLink), https DELETE /v1/devices/:id, GET /v1/devices 401 probe
    unlink-boundary.ts settings.devices (read-only: this computer only) / unlink.confirm handlers (no id, credential or key)
    idle-expiry.ts     idle expiry (MSGR-12.10-DESKTOP): the 45-day relay idle clock as an encrypted store record (session/idle-use, {format, lastUseAt, highWater}); warn from day 38, expire at day 45 into unlink.ts expireIdle() (the same wipeOnce(null)); effective time = max(wall, persisted high-water, monotonic anchor) so clock changes never renew; renewingPorts() renews only on authenticated contact (socket opened, probe linked)
    idle-boundary.ts   idle.status handler (read-only: a state and whole days left; no timestamp, id or key)
    delivery-codec.ts  pure strict delivery wire codec (MSGR-12.12-DESKTOP): msgr-protocol-compatibility-v1 headers (x-msgr-protocol always 1, x-msgr-client) and the exact 426 PROTOCOL_INCOMPATIBLE decoder, the pushed-envelope frame, {ack: guid}, the PUT /v1/messages/:aci body and its 200/409/410/404/400 answers
    outbox.ts          the encrypted local mailbox: session namespace outbox msgr-outbox/1 (pending -> sent persisted on 200, kept as history; 409/410/404/400 parked with a typed reason) and drafts msgr-drafts/1; inbox msgr-inbox/1 (received ciphertext, guid dedup) in bounded segments in the per-record `inbox` namespace, so a frame writes one segment; fail-closed reads, serialized writes
    delivery.ts        delivery session over the watcher's socket: persist-then-ack, duplicate guid = one record, flush on every authenticated (re)connect, terminal `incompatible` on a 426 (no downgrade); no push service; MSGR-16.13-DESKTOP: the REQUIRED `update` port is called once (no argument, never after stop) when the session first becomes incompatible, and main.ts binds it to the verified updater's check()
    delivery-ports.ts  PUT /v1/messages over unlink-ports httpsAuthed (https only) and observingCompat() (a 426 on any delivery request or the probe reports the incompatibility)
    delivery-boundary.ts delivery.status handler (read-only: connection state + pending/parked counts; no message, recipient, guid or key)
  src/preload/preload.cjs  sandboxed CommonJS preload: frozen window.msgr.invoke over the registry channel list only
  src/renderer/        static renderer copied as-is to dist/renderer
    index.html         the DesktopLink.dc.html link screen (+ the diagnostics consent toggle and the update region) with a strict CSP meta tag
    link.css           the link screen's ONE theme file: var()s from tokens.css plus the named reference values tokens lack
    link.js            link screen behavior: polls link.status, paints the QR canvas, Show a new code -> link.newCode; no input
    diagnostics.js     bundled renderer script (CSP script-src 'self'): the diagnostics consent toggle over window.msgr.invoke
    update.js          bundled renderer script (MSGR-16.17-DESKTOP): the update UI over update.status / update.install
    settings.js        bundled renderer script (MSGR-12.9-DESKTOP): Settings > Linked devices (polls settings.devices while not linked); Unlink this computer -> renderer-local confirm dialog (Cancel sends nothing) -> unlink.confirm
    footer.js          bundled renderer script (MSGR-12.10-DESKTOP): the Desktop.dc.html linked-state footer over idle.status; warning copy + data-warn from day 38, launch banner from the first answer
    delivery.js        bundled renderer script (MSGR-12.12-DESKTOP): the Messages region over delivery.status; connection line + one "Pending" / "Not sent" row per queued send; MSGR-16.13-DESKTOP: while incompatible, the update prompt (delivery-update nodes) over the existing update.status / update.install channels: version and notes only for a verified offer, Install only when ready
    shell.css          shell defaults; every product value is a var() from tokens.css
    tokens.css         GENERATED by `npm run tokens` (scripts/render-tokens.mjs) from design/tokens/msgr-tokens.json; never hand-edit
  design/tokens/       msgr-tokens.json: versioned platform-neutral MSGR token artifact (MSGR-12.3-DESKTOP); validate.mjs: pure ref/contrast/provenance/hit-target checks
  design/exports/      verbatim board exports the tokens cite (digests in contracts/msgr-12-3-desktop.yaml); missing artboards stay named prerequisites
  scripts/copy-ui.mjs  build step: copies src/renderer into dist/renderer and the preload into dist/preload
  scripts/installer.mjs `npm run installer` (MSGR-16.17-DESKTOP): signed per-OS installer plan + runner on the native host, vendor tools only, credentials as env identifiers; incomplete when a host, identity or release configuration is missing; fixture tool ports yield 'simulated', never 'verified'
  scripts/release-config.mjs build step (`npm run build`): writes dist/release-config.json from the operator file named by MSGR_RELEASE_CONFIG, validated by the app's own parser; unset -> unconfigured build, invalid -> build fails
  scripts/contract-receipts.mjs `npm run contract:receipts -- --kit <gantry> --instance <MSGR board>`: contract_gate.py runs on an isolated store copy (compatible + deliberate field/wire mutations), retained as test/fixtures/contracts/receipts.json
  scripts/link-contract-receipts.mjs `npm run contract:link-receipts -- ...`: the same for MSGR-12.6-DESKTOP in both directions (12.6 exposes vs the 12.5 expectation fixture; 7.2-android producer vs 12.6 consumer), retained as test/fixtures/contracts/link-receipts.json
  scripts/prekey-contract-receipts.mjs `npm run contract:prekey-receipts -- ...`: MSGR-12.5-DESKTOP consumes msgr-prekey-upload-v1 (MSGR-1.10-SERVER) and msgr-linked-device-context-v1 (MSGR-12.6-DESKTOP): each published producer vs the candidate consumer, plus mutations, retained as test/fixtures/contracts/prekey-receipts.json
  scripts/delivery-contract-receipts.mjs `npm run contract:delivery-receipts -- ...`: MSGR-12.12-DESKTOP consumes msgr-protocol-compatibility-v1 (MSGR-1.11-SERVER) and msgr-linked-device-context-v1 (MSGR-12.6-DESKTOP): each published producer vs the candidate consumer, plus field/wire/nullable/optional/enum mutations, retained as test/fixtures/contracts/delivery-receipts.json
  scripts/update-incompat-contract-receipts.mjs `npm run contract:update-incompat-receipts -- ...`: MSGR-16.13-DESKTOP consumes msgr-protocol-compatibility-v1 (MSGR-1.11-SERVER) and msgr-update-manifest + the update.status/update.install capability records (MSGR-16.17-DESKTOP): each published producer vs the candidate consumer, plus mutations and no-op rejections, retained as test/fixtures/contracts/update-incompat-receipts.json
  scripts/server-config.mjs build step (`npm run build`): writes dist/server-config.json from MSGR_SERVER_CONFIG, validated by link-ports.ts; unset -> linking unconfigured, invalid -> build fails
  build/               installer inputs: entitlements.mac.plist (hardened runtime, allow-jit only), installer.nsi (Windows NSIS)
  test/                node:test suites against the compiled dist/ output
    security.test.mjs  pins sandbox webPreferences, exact-entrypoint navigation, request filter, window-open and permission denial
    capabilities.test.mjs / boundary.test.mjs  pin the registry, fail-closed validation/dispatch and the preload channel sync
    architecture-record.test.mjs  pins docs/adr/0001-electron-architecture.md; lint-coverage.test.mjs pins the lint file list
    release-config.test.mjs / update-contract.test.mjs  the release configuration seam through the build step and app composition; the contract proposal's fields/wire against the production codec and its pinned gate receipts
    device-store.test.mjs / secret-store.test.mjs  the encrypted store's restore, byte-scan and fail-closed contract; fixtures/fake-secret-store.mjs holds the controlled secret-store fakes and the byte scanner
    provisioning.test.mjs / link-capability.test.mjs / identity-adapter.test.mjs / link-contract.test.mjs  MSGR-12.6-DESKTOP: the link flow through production paths (authentic iOS vector, failure taxonomy, 5-device limit, QR independently decoded, context accessors, contract facts + pinned receipts); fixtures/provisioning/ holds the test-only phone/server fakes and vectors
    wipe.test.mjs / unlink.test.mjs / unlink-capability.test.mjs  MSGR-12.9-DESKTOP: wipe order + interrupted-wipe startup completion over a real store, revocation vs network loss, confirm/cancel through the production dispatcher and settings script; fixtures/unlink/ holds the network-edge fakes and the settings UI loader
    idle-expiry.test.mjs / idle-capability.test.mjs  MSGR-12.10-DESKTOP: day 38/45 boundaries, clock rollback/forward, reconnect-vs-authenticated renewal, expiry through the shared wipe (unlink.test.mjs), the footer/launch banner through the production footer script (fixtures/unlink/footer-ui.mjs)
    prekeys.test.mjs / prekey-composition.test.mjs / prekey-contract.test.mjs  MSGR-12.5-DESKTOP: rotation, refill, persist-before-publish, restart/persistence failures and native refusals through maintainPrekeys() with the REAL native generator and store; linked/unlinked composition and the scheduler; the server's native vectors + parser transcription (fixtures/prekeys/) and pinned contract receipts. fixtures/fake-prekey-deps.mjs wraps the production generator (spies, corruption hooks) and plays msgr-server's key semantics
    delivery.test.mjs / outbox.test.mjs / delivery-offline.test.mjs / delivery-capability.test.mjs / delivery-contract.test.mjs  MSGR-12.12-DESKTOP: reconnect vs explicit stop, persist-then-ack, redelivery dedup, flush order/idempotence/parking, 426 incompatibility, offline restart over the real store, locked store, no push/plaintext path, the Pending rows through the production dispatcher and delivery.js, contract facts vs the codec + server vectors (fixtures/delivery/) and pinned receipts
    delivery-update.test.mjs / update-incompat-contract.test.mjs  MSGR-16.13-DESKTOP: the named compatible / too-old / incompatible-peer (off-schema 426) / attempted-downgrade cases end to end (delivery session -> real updater over the signed fixture feed -> production dispatcher -> delivery.js prompt -> install hand-off), retained under fixtures/delivery/retained/ (`npm run compat:evidence`, fixtures/delivery/compat-cases.mjs); download vs verification vs rollback vs unconfigured; contract facts vs the production constants and pinned receipts
    design-tokens.test.mjs  pins the token artifact, its export provenance/digests, contracts/msgr-12-3-desktop.yaml, the tokens.css drift and the validator boundary fixtures (test/fixtures/tokens/)
    probe/launcher.mjs `npm run probe`: hostile-renderer + request-filter probes against the production main process (needs Electron); writes the retained probe/reports/<platform>-<arch>.json
    probe/evidence.mjs shared launch-evidence contract (required checks, launch-source digest); probe-evidence.test.mjs gates the retained reports in check, so a launch-source change needs a fresh probe run
  docs/adr/            architecture decision records (0001: Electron architecture, MSGR-10.1-XREPO decision; 0002: encrypted device store; 0003: prekey lifecycle)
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
- The renderer CSP in src/renderer/index.html stays at least this strict: default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'. No inline or remote scripts (script-src 'self' admits only bundled files under dist/renderer).
- Private diagnostics (MSGR-16.15-DESKTOP): main-process logging goes only through createDiagnosticLog() (records are exactly {ts, event, errorName, errorCode}); consent and crash reports (redacted crashRecord() lines in userData/crash-reports) are stored only as authenticated ciphertext under an OS-wrapped key, crash records written only while consent is an explicit opt-in, never uploaded; Electron's crashReporter (unscrubbable minidumps) is never started; a throwing capability handler is refused without detail. test/diagnostics.test.mjs pins each with canary fixtures.
- Network and crypto capabilities may only be added behind reviewed, typed boundaries introduced by the corresponding MSGR ticket. Never add them ad hoc to the renderer.
- Desktop never registers an account, and never creates, restores or holds the backup recovery key. The phone owns registration and links desktop by QR.
- Linking (MSGR-12.6-DESKTOP) is main-process only: the renderer gets link.status/link.newCode (state, reason, public QR matrix) and types nothing. The phone envelope carries only v/aci/identityKeyPair/linkCode/optional profileKey; the registration id and device password are generated natively; nothing is written until PUT /v1/devices/link returned a validated {aci, deviceId} for the same account, and then one atomic encrypted put. Linked credentials exist only in the encrypted device store, read through identity-adapter.ts. The server origin comes only from dist/server-config.json. .env and secrets stay out of git (.gitignore).
- Unlinking (MSGR-12.9-DESKTOP) has ONE wipe for both triggers (server close 4403/4401 while running, or the confirmed Unlink this computer). The marker is written before anything is deleted (for a confirmed unlink, before its DELETE is sent, carrying the device id) and key.wrapped goes first; main.ts awaits completeWipeAtStartup() before it opens the store or shows a window, so an interrupted wipe whose marker landed is finished before history could be revealed (a marker write that fails covers nothing; the deletion still runs, key.wrapped first, and a failed deletion is reported). A network-loss close never wipes. After a wipe nothing authenticates again until a new link; credentials are never written back, and an unconfirmed remote revocation is recorded as {format, deviceId} only.
- Idle expiry (MSGR-12.10-DESKTOP) uses the SAME wipe (unlink.ts expireIdle() = wipeOnce(null)) and sends nothing. Only authenticated contact renews the encrypted idle-use record; a refused reconnect, an unanswered probe, a revocation close or any wall-clock change never does (effective time never goes backwards). An off-schema record fails closed (expired). idle.status is read-only.
- @signalapp/libsignal-client is a pinned exact runtime `dependency` (AGPL-3.0-only), loaded only by src/main/link-native.ts in the main process (including MSGR-12.5-DESKTOP prekey generation/verification); the installer ships the runtime dependency closure.
- Delivery (MSGR-12.12-DESKTOP) rides the watcher's ONE authenticated socket (the server keeps one per device and closes an older one with 4409); there is no second socket and no push service. A pushed envelope is acknowledged only after its encrypted inbox write landed; a known guid is never stored twice. An outbox entry is marked sent (persisted) on 200 and never sent again; 409/410/404/400 park it, nothing is dropped. Every delivery request, the probe and the upgrade send x-msgr-protocol: 1; an exact 426 PROTOCOL_INCOMPATIBLE stops sending and acknowledging for good, never a retry with another version. delivery.status is read-only (state + counts).
- Incompatibility prompt (MSGR-16.13-DESKTOP): that 426 is the ONLY incompatibility signal; it starts the signature-verified updater check once, and the Messages region's prompt shows a version and release notes only from a verified offer (update.status ready/installing) and installs only through update.install. The server's compat.updateUrl is unauthenticated advice: never opened, rendered, logged or passed to the updater. No new capability channel; the encrypted store is untouched by the stop.
- Prekeys (MSGR-12.5-DESKTOP) are published only through the existing PUT /v1/keys body (msgr-prekey-upload-v1, all five fields, Kyber raw); private halves live only inside libsignal records in the encrypted store, written before any publish; only a 204 confirms.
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
