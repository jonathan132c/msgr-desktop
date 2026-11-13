# ADR 0001: Electron architecture and the renderer/native process boundary

- Status: accepted
- Date: 2026-10-24
- Decision source: MSGR-10.1-XREPO (cross-repo stack decision; `docs/product/desktop-spec.md`, "Decisions" > "Stack")
- Recorded and enforced by: MSGR-12.1-DESKTOP
- Scope: msgr-desktop. The MSGR-10.1-XREPO decision output is published to the MSGR board as the contract record `contracts/msgr-12-1-desktop.yaml` (see "Decision output hand-off"), and this file is the full record behind it.

## Context

Messenger Desktop is a linked device for macOS, Windows and Linux. It never registers an account of its own: the phone links it by QR code. The product needs one codebase on all three systems, identical WebRTC behaviour for calls and screen share, and protocol/storage cryptography that never runs where untrusted content is rendered.

## Decision

Electron is chosen: one Electron/TypeScript application for macOS, Windows and Linux. Protocol and storage crypto run in a native module in the main-process side of the boundary, never in the UI process. The renderer runs sandboxed, context-isolated and without Node integration. The app lives in its own repository (msgr-desktop) and links to the phone by QR through the existing provisioning contract (MSGR-7.3-IOS, relayed by MSGR-7.1-SERVER).

## Alternatives considered

- **Tauri** — rejected. Tauri renders through each operating system's own web view (WKWebView, WebView2, WebKitGTK), so codecs and WebRTC differ per OS, worst on Linux. Calls and screen share depend on uniform WebRTC; Electron ships the same Chromium everywhere.
- **Native per-OS apps** (Swift/AppKit, WinUI, GTK) — rejected. Three UI codebases contradict the one-app requirement and triple the parity and design-system surface, for a memory gain the budget below does not yet prove necessary.
- **Browser web client** — rejected; a web client in a browser tab is a product non-goal.

## OS floors

- macOS 13+ (Ventura and later).
- Windows 10 and Windows 11.
- Linux: Debian/Ubuntu x64 first; other distributions and architectures are later work.

Launch and hardening proofs are per OS. Evidence that has not been produced on a given host (for example Windows 10/11 or Debian/Ubuntu launch probes) is incomplete and is never reported as passed.

## License

The app is licensed AGPL-3.0-only, consistent with the other MSGR repositories. Reusing libsignal (AGPL-3.0) places the combined work under AGPL: distributed installers must offer the complete corresponding source, the network-service obligation applies to any hosted component, and every bundled dependency must be AGPL-compatible. Reusing libsignal and accepting AGPL is preferred to reimplementing the protocol cryptography (`docs/signal-blueprint.md`).

## Native module boundary

- Protocol and storage crypto live in a native module (libsignal, Rust) loaded by the main process, never in the renderer. Keys never cross into the UI process.
- The renderer reaches privileged operations only through `window.msgr.invoke(channel, payload)`, exposed by the sandboxed preload `src/preload/preload.cjs` with a frozen channel list.
- The main process handles each registered channel with `dispatchCapability()` (`src/main/security.ts`): the sender frame must be the exact bundled entrypoint, `validateCapabilityRequest()` must accept the channel and the exactly-shaped payload, and the response must match the reviewed response schema. Anything else is refused and requests fail closed: unknown channels and malformed payloads never reach the boundary.
- `src/main/native-boundary.ts` is the seam the native module will sit behind. Today it is a key-free stub answering `boundary.status`; it holds no protocol keys. The libsignal native module lands behind this seam in a later MSGR ticket.
- The capability registry is the review point: no request or response field may carry protocol key material, and adding a capability updates the registry, the preload channel list, the boundary and their tests together.

## Memory budget

The product budget is under 400 MB with 3 windows open and media loaded (`docs/product/desktop-spec.md`, "Memory"). This budget is UNRESOLVED: no measurement exists yet, Chromium-wrapper apps are known to use roughly 30% more RAM than native equivalents, and the budget stays a hard limit to be proven by a later measurement ticket on each OS floor. Nothing in this record claims the budget holds.

## Exposed surface

- The renderer-reachable surface is exactly `window.msgr.invoke` over the reviewed capabilities: `boundary.status` (this ticket) and, since MSGR-16.15-DESKTOP, the diagnostics consent pair `diagnostics.consent` / `diagnostics.setConsent` (recorded in `contracts/msgr-16-15-desktop.yaml`).
  Amendment (MSGR-16.17-DESKTOP): two update capabilities, `update.status` and `update.install`, were added by the signed-update ticket. They are served by `src/main/update-boundary.ts`, never by the key-adjacent native boundary, and carry only the updater state and the verified offer (version, release notes). Their contract record is `contracts/msgr-16-17-desktop.yaml`. The renderer CSP gained `script-src 'self'` for bundled scripts only: the update UI script, the MSGR-16.15-DESKTOP diagnostics consent toggle (`src/renderer/diagnostics.js`) and the MSGR-12.6-DESKTOP link screen (`src/renderer/link.js`); no inline or remote script.
  Amendment (MSGR-12.6-DESKTOP): two device-link capabilities, `link.status` and `link.newCode`, served by `src/main/link-boundary.ts`. They take no input and return only the link state, a reason code and the public QR module matrix; the identity key pair, profile key, link code and device password never cross them. The libsignal native module is now loaded in the main process by `src/main/link-native.ts` (`docs/adr/0003-device-linking.md`); `native-boundary.ts` still serves only `boundary.status`. Their contract record is `contracts/msgr-12-6-desktop.yaml`.
  Amendment (MSGR-12.10-DESKTOP): one read-only idle-expiry capability, `idle.status`, served by `src/main/idle-boundary.ts`. It takes no input, writes and renews nothing, and returns only a state and whole days left before the relay's 45-day idle unlink (no timestamp, id, credential or key); the bundled `src/renderer/footer.js` renders it. Its contract record is `contracts/msgr-12-10-desktop.yaml`.
  Amendment (MSGR-11.126-DESKTOP): `sync.conversations` takes `{}` and returns `{schemaVersion: 1, rows: [{title, kind, onTop}]}` from `src/main/sync-boundary.ts`. The collection contains the first 500 accepted conversations, pinned first then lexicographic id, with the existing empty-title fallback in the renderer. Each call reads and validates the complete current snapshot once, including rows beyond the response limit, then sorts once; there is no persistent view cache. The renderer uses one collection call per positive-count rebuild and retains its existing count signature, polling intervals and failure behavior. `sync.status` and the indexed `sync.conversation` remain available. The dispatcher validates a dense bounded array of closed data rows (only the three existing fields, the three existing kinds, titles at most 4096 characters); sender authorization, sandbox, CSP and read-only behavior remain unchanged. Only this new channel is owned by `contracts/msgr-11-126-desktop.yaml`.
  Amendment (MSGR-15.18-DESKTOP): `profiles.status`, `profiles.details`, `profiles.member` and `profiles.picture` expose cached presentation and protected bounded RGBA by opaque references. `profile-codec.ts` owns all native profile-cipher-v1 sealing/opening; avatars use the existing isolated media worker. The renderer receives no profile key, identifier, ciphertext or object URL and gains no file/network authority. This feature performs GETs only; profile publishing belongs to the later editor. Ownership is proposed in `contracts/msgr-15-18-desktop.yaml`; execution and native evidence remain pending controller validation (see `docs/profiles.md`).
- There is no standalone registration API and no recovery-key API: no capability creates, restores or holds an account registration or a backup recovery key. The phone owns registration and the recovery key; desktop is always a linked device.
- Window opening, navigation away from the bundled entrypoint and permission requests remain denied. The main-process request filter admits only `devtools:` and `file:` loads inside the bundled `dist/renderer/` directory, so file-read denial does not rest on the renderer CSP alone.

## Consequences

- Every new privileged feature is a reviewed change to the capability registry plus its pinning tests (`test/capabilities.test.mjs`, `test/boundary.test.mjs`).
- `npm run probe` boots the production main process and runs hostile-renderer and request-filter probes per OS (`test/probe/launcher.mjs`), producing the retained report `test/probe/reports/<platform>-<arch>.json`; `npm run check` verifies each retained report against the current launch sources (`test/probe-evidence.test.mjs`).
- This record is pinned by `test/architecture-record.test.mjs`.

## Decision output hand-off

MSGR-10.1-XREPO is a discovery ticket with no repository of its own, so its decision output is handed to the MSGR board as this ticket's contract record, `contracts/msgr-12-1-desktop.yaml` (`decision:` block, `decisionSource: MSGR-10.1-XREPO`). That record carries the same items as this ADR: Electron chosen, the Tauri/native alternatives, the OS floors, the AGPL implications, the native module boundary, the unresolved 400 MB budget and the absence of any registration or recovery-key API. It also publishes the one reviewed renderer capability, `boundary.status`. `test/architecture-record.test.mjs` keeps the record, this ADR and the capability registry in agreement.
