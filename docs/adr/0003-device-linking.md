# ADR 0003: Device linking through the phone QR provisioning contract

- Status: accepted
- Date: 2026-10-27
- Ticket: MSGR-12.6-DESKTOP (blocked by MSGR-12.4-DESKTOP, MSGR-7.1-SERVER, MSGR-7.3-IOS)
- Scope: msgr-desktop main process plus the link screen. Adds the first runtime dependency (the native libsignal module)
  and two renderer capabilities, `link.status` and `link.newCode`.

## Context

The phone owns registration. A desktop becomes a linked device by showing a QR code the phone scans; the phone seals its
identity for the desktop (MSGR-7.3-IOS / MSGR-7.2-ANDROID, published as `link-qr`, `provisioning-put` and
`provisioning-plaintext`), the server relays it (MSGR-7.1-SERVER) and the desktop spends the one-time link code on
`PUT /v1/devices/link`. Linking is the first feature that needs network and protocol crypto, so it defines how both
enter this app.

## Decision

- All of it runs in the main process (`src/main/provisioning.ts`); the renderer gets two input-free capabilities,
  `link.status` and `link.newCode`, that return a state, a reason code and the public QR matrix. Its CSP keeps
  `connect-src 'none'`.
- Key operations use the pinned native libsignal module, `@signalapp/libsignal-client` 0.105.0 (the version the iOS
  producer links), as an exact runtime `dependency` loaded only by `src/main/link-native.ts`. AES-256-GCM uses the
  platform AEAD (`node:crypto`), like the iOS producer's CryptoKit seal; there is no hand-rolled primitive.
- The envelope carries only `v`, `aci`, `identityKeyPair`, `linkCode` and an optional `profileKey`. The desktop generates
  its own registration id and device password. It assumes no device credential and no history/archive key in the
  envelope (an older desktop-spec wording that said otherwise is superseded by the published contracts).
- Nothing is written before the server's `{aci, deviceId}` answer validated for the same account; then a single atomic
  put to the encrypted device store (ADR 0002) commits the linked identity and device auth.
- The server origin is build-time configuration (`dist/server-config.json`, `msgr-server-config/1`), never source.
- Completion ends at `ready-for-initial-sync`. Prekeys (MSGR-12.5), initial state (MSGR-12.7) and delivery (MSGR-12.12)
  read the result through `readLinkedDevice()` (`src/main/identity-adapter.ts`).

## Consequences

- This ends the zero-runtime-dependency policy ADR 0002 relied on, deliberately and for one module: the npm package
  carries prebuilt binaries for every OS floor (`prebuilds/<platform>-<arch>/`), loaded by `node-gyp-build` at
  runtime, so `npm ci --ignore-scripts` still installs it without running any install script.
- The installer ships the runtime dependency closure (`scripts/installer.mjs` `runtimeModules`), including the native
  prebuilds; the combined work stays AGPL-3.0-only.
- Evidence that needs a live server, a real phone, or an envelope with a real identity produced by the iOS app is
  incomplete until run on those hosts. The retained iOS vector proves the crypto path byte for byte only.
