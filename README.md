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
Gantry scaffold generation configures agent roles, hooks and proof gates for this stack.

The initial scaffold generated its agents, skills, hooks, domain-review workflow and CI.
The project check and applicable kit validators pass, and the local Electron window launches.
The native bootstrap was stopped during semantic review after repeatedly queuing syntax lint
and log readback behind a device test. Its CI reconciliation and native readiness receipt
remain incomplete; the generated setup is not yet certified operationally ready.

License: AGPL-3.0-only, consistent with the other MSGR repositories.
