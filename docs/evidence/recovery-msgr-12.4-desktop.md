# MSGR-12.4-DESKTOP evidence record

This record lists where the proof for each acceptance criterion lives. The design and its known limits are in
`docs/adr/0002-encrypted-device-store.md`.

| Acceptance criterion | Proof in this repository |
|---|---|
| Restart restores protocol/session/profile state; no plaintext or key material on disk | `test/device-store.test.mjs` (restore, byte scan of every store file, interrupted-write residue) |
| Missing, locked or unavailable OS secret store fails closed and recoverably | `test/device-store.test.mjs` and `test/secret-store.test.mjs` (each state, fresh and existing store, Linux `basic_text`) |
| Unlinked installation: no recovery key, no registration endpoint | `test/device-store.test.mjs` (exported surface and source scan of the compiled store modules) |

The tests run the production open path (`src/main/device-store.ts`, `src/main/secret-store.ts`) with controlled
secret-store fixtures from `test/fixtures/fake-secret-store.mjs`, as part of `npm run check`.

The macOS Keychain run through the real Electron `safeStorage` is `test/probe/reports/darwin-arm64.json`, which
`test/probe-evidence.test.mjs` checks against the current launch sources.

Incomplete: Windows DPAPI, Linux Secret Service and real locked-keychain runs need attended hosts and have no reports
yet. They are not passed.
