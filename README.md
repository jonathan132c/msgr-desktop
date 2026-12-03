# Messenger Desktop

Linked-device Messenger app for macOS 13+, Windows 10/11 and Linux (Debian/Ubuntu x64 first).
One Electron/TypeScript application. The phone owns registration and backup recovery keys.

## Development

Use Node 22 or newer. Install with `npm ci --ignore-scripts`, then run
`node node_modules/electron/install.js` to download the pinned Electron runtime.
Run `npm run check` for the gate and `npm start` for the local application.

This repository is a sandboxed window whose first screen links the computer to the phone
(MSGR-12.6-DESKTOP, below). It places encrypted, relay-only 1:1 voice calls (MSGR-15.9-DESKTOP, below); the
incoming-call UX and video calls are specified work that it does not implement yet.
Account credentials exist only after linking, inside the encrypted device store. The encrypted device store
(`src/main/device-store.ts`, MSGR-12.4-DESKTOP) is main-process only: AES-256-GCM records and
attachments under the user-data directory, with the database key wrapped by the OS secret store
(Keychain, DPAPI, Secret Service via Electron `safeStorage`, `src/main/secret-store.ts`) and never
written as a file key. A missing, locked or unavailable secret store fails closed and writes nothing.
See `docs/adr/0002-encrypted-device-store.md`.
Prekey maintenance (`src/main/prekeys.ts`, MSGR-12.5-DESKTOP) runs in the main process on that
store: once a device is linked, it rotates the signed EC and Kyber-1024 last-resort prekeys every
48 hours, refills each one-time pool (EC and PQ) to 100 when the server-reported count
(`GET /v1/keys/count`) is below 10, persists every private key (inside its libsignal record)
encrypted before publishing, and retries an interrupted publication with the same keys. Keys are
generated and signed with the linked identity by the native libsignal module
(`src/main/link-native.ts`); the upload is the existing authenticated `PUT /v1/keys` of msgr-server
(`src/main/prekey-ports.ts`, Kyber keys sent raw per the MSGR-1.10-SERVER wire decision). An
unconfigured build or an unlinked device composes nothing and sends nothing. See
`docs/adr/0003-prekey-lifecycle.md` and `contracts/msgr-12-5-desktop.yaml`.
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

The idle warning (`src/renderer/footer.js`, MSGR-11.117-DESKTOP) refreshes an already-visible launch banner's
day count on successful `idle.status` polls, including singular-day and expired copy. Unchanged text causes no
repeated live-region write. The first linked response still decides launch visibility; renewal hides the banner,
and later warnings update only the footer. `test/idle-capability.test.mjs` covers these transitions in one session
through the production idle service, boundary, dispatcher and renderer script. This correction needs a fresh
native probe report because `footer.js` participates in the launch digest. Node regressions do not establish
native layout, real timer delivery or live relay expiry; deferred OS/device/service observations remain incomplete.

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
`npm run tokens`, including the OS light-theme override and an explicit `html[data-theme="light"|"dark"]` override
(the design's theme root; the workspace rail's theme toggle sets it). Generation refuses incomplete or unsourced data. `shell.css` uses only its `var()` values, and `test/design-tokens.test.mjs`
fails if the CSS drifts from the artifact.
Gantry scaffold generation configures agent roles, hooks and proof gates for this stack.

The initial scaffold generated its agents, skills, hooks, domain-review workflow and CI.
The project check and applicable kit validators pass, and the local Electron window launches.
The native bootstrap was stopped during semantic review after repeatedly queuing syntax lint
and log readback behind a device test. Its CI reconciliation and native readiness receipt
remain incomplete; the generated setup is not yet certified operationally ready.

## Desktop workspace (MSGR-13.1-DESKTOP)

Once this computer is linked (the Conversations region shows), the window switches from the link screen to the
four-region workspace of `design/msgr/Desktop.dc.html` (the rail is in the retained export `design/exports/Desktop.dc.html`):
a 72 px app rail (Chats, Calls, Stories when enabled, theme toggle, Settings, profile), an about-320 px chat list, the
flexible conversation and an about-300 px collapsible details column. Below 900 px the details become a slide-over that
never reflows the conversation; below 640 px the list and the conversation stack and Back returns to the list with the
selection kept. Markup is in `src/renderer/index.html`, every visual value in `src/renderer/workspace.css` (tokens.css
`var()`s plus named reference values), and the UI state in `src/renderer/ui.js`, which has no bridge, network or storage
authority. Settings shows the existing settings sections (diagnostics, Linked devices, updates) beside the rail.
Search, compose and calls are later tickets: search and the composer render as disabled placeholders, and the transcript
and details content come from those tickets (the chat rows are MSGR-13.2-DESKTOP, below).

`npm run layout` (after downloading Electron) measures the workspace in the production-sandboxed window at 1280, 800 and
600 px with the design's sample chats as controlled content, and writes `test/layout/reports/<platform>-<arch>.json`
plus one screenshot per width. Commit them. `test/workspace-layout.test.mjs` gates the retained report against the
digest of the layout sources (`test/layout/evidence.mjs`), the same way as the launch probe.

## Chat list and New message (MSGR-13.2-DESKTOP)

The chat list (`src/renderer/chats.js` over `chats.status` / `chats.list`, served by `src/main/chats-boundary.ts`) lists the
phone-synced accepted conversations as MSGR-4.5-IOS does: pinned first, then newest by last activity, with the "Pinned"
label, unread and @ badges, a "Draft: ..." preview from the local drafts and the Note to Self row; message requests are one
summary row, never listed. Rows are kept and moved in place, so a newer chat moving up never changes the open conversation.
`src/main/chats.ts` composes the synced state, the drafts and a local encrypted activity record
(`session/chat-activity`); the closed initial-state schema is not extended. Until desktop decrypts messages, nothing in
production feeds that activity record (its only writer is `recordConversationActivity()`), so rows carry no badges yet.
New message opens a recipient picker over the already-synced contacts (display names and an opaque per-launch contact ref
only): arrow keys, type-to-filter (local), Enter or a click to start; Escape, the Close button or New message again to
close. It says when contacts are loading, unavailable or a start was refused. Starting resolves the picked contact's ref
(never a list position) in the main process to its existing conversation or exactly one new local one, and sends nothing.
Each status poll derives the list once; the rows and contacts are then read from that snapshot. The design of record has no artboard for the picker, the badges or the
request row; they reuse the list's tokens and are named gaps in `workspace.css` for design review.

## Private profiles (MSGR-15.18-DESKTOP)

Desktop resolves private profiles shared in encrypted peer text and refreshes its own profile after
authenticated text sync from another linked device. It reads the relay's encrypted record with the
same profile cipher as iOS and keeps the last successfully resolved display in the encrypted device store.
Known contacts also refresh when an applied phone snapshot changes or delivery reconnects.

The display uses the profile name, synced username, then phone-synced conversation label.
New message searches the phone's synced contact roster. The list, header, details and active group
members use the shared avatar styles. Portrait pixels come from the isolated media worker and are
withdrawn when the window is hidden, the screen locks, or the target becomes inaccessible.
The local contract and retained checks document the read-only behavior and the release observations.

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

## Too-old protocol: update prompt (MSGR-16.13-DESKTOP)

The only incompatibility signal is msgr-server's exact `426 PROTOCOL_INCOMPATIBLE` result
(`msgr-protocol-compatibility-v1`, MSGR-1.11-SERVER), decoded by `src/main/delivery-codec.ts` on any delivery request or the
revocation probe. The delivery session (`src/main/delivery.ts`) then stops sending and acknowledging for good (every request
keeps `x-msgr-protocol: 1`; nothing is retried with another version) and calls its required `update` port once, which
`src/main/main.ts` binds to the signed updater's check. The Messages region (`src/renderer/delivery.js`) shows the prompt over
the existing `update.status` / `update.install` channels: an offered version and release notes appear only for a verified
offer, and Install hands that verified artifact to the OS installer. The server's `compat.updateUrl` is unauthenticated and is
never used. An unconfigured build (no release trust root) makes no update request and says so.
`npm run compat:evidence` regenerates the named-case transcripts under `test/fixtures/delivery/retained/`, and
`npm run contract:update-incompat-receipts -- --kit <gantry checkout> --instance <MSGR board dir>` rewrites
`test/fixtures/contracts/update-incompat-receipts.json` (see `contracts/msgr-16-13-desktop.yaml`).

## Voice calls (MSGR-15.9-DESKTOP)

A linked computer places and ends 1:1 voice calls on its own; the phone may be offline. The main process owns the call
(`src/main/call.ts`): signaling documents (the MSGR-8.2-ANDROID `call` content document) are sealed by a libsignal session
scoped to call signaling (`src/main/call-native.ts`, records only in the encrypted device store), sent over
`PUT /v1/messages/:aci` and received on the one authenticated delivery socket, handled before they are acknowledged.
TURN credentials come from `GET /v1/calling/turn`; the media peer is Chromium WebRTC in the sandboxed renderer
(`src/renderer/call.js`), built only from the relay-only configuration the main process hands it over `call.mediaTask`,
and every candidate is re-filtered to `typ relay` in the main process. The microphone is the only permission ever
granted, and only while a call asks. A denied microphone, an unavailable relay, a dropped socket, a decrypt failure,
the 60 s offer timer and an unlink each end in an explicit, recoverable state; none falls back to an unrelayed or
unencrypted path. See `docs/adr/0004-desktop-calling-architecture.md` and `contracts/msgr-15-9-desktop.yaml`.
A call is placed from the selected direct chat (`#call-start` in the details column sends `call.place` with the chat
list's opaque row ref; `src/main/call-peer.ts` resolves it in the main process, so no account id reaches the renderer).
The `#call` card shows the person by the MSGR-15.18-DESKTOP display fallback (profile name, then username, then contact
name, `Unknown` only when none exists) with the decrypted profile picture when one is shared, over `call.peer`
(the `profiles.view` shape, withheld while the media protection holds); `test/call-peer.test.mjs` is its table-driven proof.

`npm run call:media` (`test/call-media/launcher.mjs`, in the pinned Electron) is the controlled two-peer media proof.
Two linked desktops run with both phones offline. Each one is a production renderer window (index.html, call.js and the
preload, every request through `dispatchCapability()`, the microphone through `callMediaPermission()`) over the
production main-process call path. Real Chromium WebRTC connects them through a local long-term-credential TURN relay
(`test/fixtures/call/turn-server.mjs`), and sealed signaling runs over the fake msgr-server. The call is placed,
answered and ended through the call UI. Each run checks that the selected pair is relay to relay, that the transport is
DTLS-connected with an SRTP cipher, and that the relay carried DTLS and SRTP both ways. It also checks that each
receiver decodes Opus and its `<audio>` sink plays the sender's 1000 Hz tone, and that the end closes both peers, stops
every track and releases both allocations. The capture device is Chromium's file-backed fake microphone, because an
unattended run cannot use a physical mic. Its tone file is written where the SANDBOXED audio service can read it: on
macOS inside the running Electron.app (the audio seatbelt profile reads the app bundle, not `$TMPDIR`, where the file
failed with "Failed to read ... as input to the fake device"); the sandbox stays on. The windows are 1280 x 800, where
the details column and its Call control (`#call-place`) are laid out, and the launcher measures that control (inside the
viewport, hit-testable) before anything else. Received audio is measured at a synthetic analyser sink (an AudioContext
with no output device, the windows muted), not a hardware output; the report's `output` names it. The relay listens on
loopback (macOS Local Network privacy drops Chromium's UDP to a LAN address). The run writes
`test/call-media/reports/<platform>-<arch>.json`, and `test/call-media-evidence.test.mjs` gates it against the current
media sources (`darwin-arm64.json` is retained from a passing run). A failing run is retained under
`test/call-media/attempts/` and never gated. Before the call the launcher preflights one bare audio-only capture outside
the product path (its own session partition); a host where that capture never produces a stream ends the run
`incomplete` ("host audio capture unavailable", `hostCapture` in the attempt): incomplete evidence, never a failed
criterion. `docs/manual-tests.md` holds the attended step. The two-machine call on physical microphones and speakers
against a live msgr-server and coturn is still operator evidence, and it is still incomplete.
`npm run contract:call-receipts -- --kit <gantry checkout> --instance <MSGR board dir>` rewrites
`test/fixtures/contracts/call-receipts.json` (contract_gate.py for each upstream producer on an isolated store);
`test/call-contract.test.mjs` fails until it is re-run after a proposal change.

## Linking to the phone (MSGR-12.6-DESKTOP)

The first-run screen is the board's `design/msgr/DesktopLink.dc.html` (`src/renderer/index.html`, every visual value in
`src/renderer/link.css` over `tokens.css`, behavior in `src/renderer/link.js`). It shows a QR code for
`msgr://link?address=<provisioning address>&key=<unpadded base64url public key>` and a "Show a new code" button; nothing is
typed on the computer. The main process owns the whole flow (`src/main/provisioning.ts`):

- a fresh ephemeral key from the pinned native libsignal module (`@signalapp/libsignal-client` 0.105.0, the version the
  iOS producer links; `src/main/link-native.ts`) and a provisioning address from the server socket
  (`wss://<origin>/v1/provisioning/address`). "Show a new code" discards the old key and closes its socket;
- the phone's relayed envelope is opened natively (X25519 + HKDF-SHA256 `msgr-provisioning` + AES-256-GCM, the MSGR-7.3-IOS
  contract; its pinned vector is `test/fixtures/provisioning/ios-vector.json`) and must carry exactly `v`, `aci`,
  `identityKeyPair`, `linkCode` and an optional `profileKey`. Tampered, expired (10 minutes), replayed or otherwise invalid
  envelopes never reach the server;
- the desktop generates its own registration id and device password and spends the one-time link code on
  `PUT /v1/devices/link`. The answer must be `{aci, deviceId}` for the same account before one atomic write commits the
  linked identity and device auth to the encrypted device store; the state is then `ready-for-initial-sync`. A 409
  `DEVICE_LIMIT` shows "This account already has 5 linked devices" and writes nothing.

Later composition roots (prekeys, delivery) read the result through `readLinkedDevice()` (`src/main/identity-adapter.ts`,
contract `msgr-linked-device-context-v1`); the renderer only ever receives a state, a reason code and the QR matrix
(`link.status` / `link.newCode`, `src/main/link-boundary.ts`). Prekey publication (MSGR-12.5-DESKTOP) composes from it;
initial sync and sending belong to MSGR-12.7/12.12-DESKTOP.

The server origin is build-time configuration, never source: set `MSGR_SERVER_CONFIG` to
`{ "format": "msgr-server-config/1", "origin": "https://<host>" }` and `npm run build` writes `dist/server-config.json`
(validated by `src/main/link-ports.ts`). Without it linking is unconfigured and makes no network request.
`npm run installer` ships the runtime `dependencies` (the native module and its prebuilds) inside the app.
`npm run contract:link-receipts -- --kit <gantry checkout> --instance <MSGR board dir>` rewrites
`test/fixtures/contracts/link-receipts.json` (contract_gate.py on an isolated store, both directions);
`test/link-contract.test.mjs` fails until it is re-run after a proposal change.

License: AGPL-3.0-only, consistent with the other MSGR repositories.
