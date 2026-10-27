# Messenger Desktop

Linked-device Messenger app for macOS 13+, Windows 10/11 and Linux (Debian/Ubuntu x64 first).
One Electron/TypeScript application. The phone owns registration and backup recovery keys.

## Development

Use Node 22 or newer. Install with `npm ci --ignore-scripts`, then run
`node node_modules/electron/install.js` to download the pinned Electron runtime.
Run `npm run check` for the gate and `npm start` for the local application.

This repository starts with a sandboxed local-only window and a development placeholder.
Linking, messaging, calls and signed distribution are specified work that this shell does not
implement yet. It holds no account credentials. The encrypted device store
(`src/main/device-store.ts`, MSGR-12.4-DESKTOP) is main-process only: AES-256-GCM records and
attachments under the user-data directory, with the database key wrapped by the OS secret store
(Keychain, DPAPI, Secret Service via Electron `safeStorage`, `src/main/secret-store.ts`) and never
written as a file key. A missing, locked or unavailable secret store fails closed and writes nothing.
See `docs/adr/0002-encrypted-device-store.md`.
The renderer has no Node, network or file authority. Its only privileged surface is the
frozen `window.msgr.invoke` bridge (sandboxed preload) over the reviewed, typed and validated
capability registry in `src/main/security.ts`; unknown or malformed requests fail closed before
the native boundary seam (`src/main/native-boundary.ts`, a key-free stub today). Network/crypto
capabilities must be introduced behind that reviewed typed boundary by the corresponding tickets.
The architecture decision is recorded in `docs/adr/0001-electron-architecture.md`.

`npm run installer` (MSGR-16.17-DESKTOP) builds the signed installer for the host it runs on:
a notarized dmg on macOS, an Authenticode-signed NSIS installer on Windows, a dpkg-sig-signed deb
on Debian/Ubuntu. It uses only the OS vendor's tools and reads the release identity from
environment identifiers (see `contracts/msgr-16-17-desktop.yaml` `installers`). It writes evidence
only after the OS's own verification passes. A missing identity or host exits 3 (incomplete).

`npm run probe` (after downloading Electron) boots the production main process, runs
hostile-renderer probes in the production window and main-process loads through the production
request filter, and writes the retained per-OS report `test/probe/reports/<platform>-<arch>.json`.
Commit that report. `npm run check` cannot launch Electron, so `test/probe-evidence.test.mjs`
verifies the retained reports instead. Each report must pass every required check and carry the
digest of the current launch sources (`test/probe/evidence.mjs`). If you change any of those
sources without re-running the probe, the gate fails. An OS floor with no report is shown as
a todo (incomplete evidence) and is never counted as passed.

The MSGR board is the implementation source of truth. The full desktop spec lives under
`docs/product/desktop-spec.md`. Shared design exports are maintained on the MSGR board.

## Design tokens (MSGR-12.3-DESKTOP)

`design/tokens/msgr-tokens.json` is the versioned, platform-neutral MSGR token artifact shared by
desktop and the mobile apps. Every value cites the line of a committed board export
(`design/exports/*.dc.html`, digests recorded in the artifact and in `contracts/msgr-12-3-desktop.yaml`)
it was read from; nothing is guessed. The 24 canvas names and both light/dark values are preserved from the Design system page.
DesktopMultiChat, DesktopAddMembers and DesktopCall are exported alongside the other desktop artboards.
`design/exports/provenance.json` records the source page, capture method and SHA-256 of each file.
`npm run tokens:import` deterministically imports the authored source without executing its scripts. `design/tokens/validate.mjs` checks references, WCAG text contrast
(at least 4.5:1 per theme), provenance and hit-target minima (32 px desktop, 44 px touch).
The renderer's only theme file, `src/renderer/tokens.css`, is generated from the artifact by
`npm run tokens`, including the OS light-theme override. Generation refuses incomplete or unsourced data. `shell.css` uses only its `var()` values, and `test/design-tokens.test.mjs`
fails if the CSS drifts from the artifact.
Gantry scaffold generation configures agent roles, hooks and proof gates for this stack.

The initial scaffold generated its agents, skills, hooks, domain-review workflow and CI.
The project check and applicable kit validators pass, and the local Electron window launches.
The native bootstrap was stopped during semantic review after repeatedly queuing syntax lint
and log readback behind a device test. Its CI reconciliation and native readiness receipt
remain incomplete; the generated setup is not yet certified operationally ready.

## Signed updates (MSGR-16.17-DESKTOP)

`src/main/update-manifest.ts` owns the signed update format (`msgr-update-manifest/1`, Ed25519 over the
manifest bytes). `src/main/updater.ts` checks the feed from the main process, refuses wrong-signer, altered,
off-platform and rollback offers before any download, verifies the artifact's signed size and SHA-256, and only
then stages it and offers its version and notes to the renderer through `update.status` (`src/main/update-boundary.ts`).
Install is an explicit `update.install` hand-off to the OS installer.

The release trust root and feed are build-time configuration, never source. Set `MSGR_RELEASE_CONFIG` to a JSON file
`{ "format": "msgr-release-config/1", "trustRoot": "<release Ed25519 public key, SPKI PEM>", "feedUrl": "https://..." }`
and `npm run build` writes `dist/release-config.json` after validating it with the app's own parser
(`src/main/release-config.ts`); an invalid file fails the build. The app loads that file at launch and composes its
updater from it. Without it (the default build) the updater is unconfigured, schedules nothing and makes no network
request, and `npm run installer` refuses to package the build. Signed installers per OS remain incomplete evidence that
MSGR-16.14-DESKTOP certifies (`contracts/msgr-16-17-desktop.yaml`); installer runs with test tool ports report
`simulated`, never `verified`.
`npm run update:evidence` regenerates the retained per-case transcripts under `test/fixtures/update/retained/`.
`npm run contract:receipts -- --kit <gantry checkout> --instance <MSGR board dir>` re-runs the lane's `contract_gate.py`
for this ticket's contract proposal on an isolated copy of the board's contract store and rewrites
`test/fixtures/contracts/receipts.json`; `test/update-contract.test.mjs` fails until it is re-run after a proposal change.

License: AGPL-3.0-only, consistent with the other MSGR repositories.
