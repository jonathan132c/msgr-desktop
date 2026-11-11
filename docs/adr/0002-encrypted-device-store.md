# ADR 0002: Encrypted device store with an OS-wrapped database key

- Status: accepted
- Date: 2026-10-25
- Ticket: MSGR-12.4-DESKTOP (blocked by MSGR-12.1-DESKTOP; relates to MSGR-4.3-IOS)
- Scope: msgr-desktop main process. No renderer capability is added; the registry stays exactly `boundary.status`.

## Context

The linked device must own its Signal stores and device key, with all messages, keys and attachments encrypted at
rest, and the database key held by macOS Keychain, Windows DPAPI or Linux Secret Service, never in a file. A
missing, locked or unavailable OS secret store must fail closed without creating a plaintext store or a file-key
fallback. Installs use `npm ci --ignore-scripts` and the app has zero runtime dependencies, so a native database
module (SQLCipher, keytar) cannot be added without a toolchain decision of its own.

## Decision

- `src/main/device-store.ts` is a file store under `<userData>/device-store/`: one AES-256-GCM file per namespace
  (`protocol`, `session`, `profile`), bound to its namespace by the GCM additional data, and one AES-256-GCM file per
  attachment named by an HMAC of its id. The `inbox` namespace (received message history, added by MSGR-12.12-DESKTOP)
  is append-heavy, so it is stored one AES-256-GCM file per record (`inbox/<HMAC of the id>.rec`, AAD
  `record/inbox/<name>`, the id sealed inside and checked against the name): a put re-seals only that record, never the
  rest of the history or the `session` namespace. Record and name keys are HKDF-SHA256 subkeys of a random 256-bit database
  key. Every write is temp file, fsync, rename; only ciphertext reaches a temp file, and the next successful open
  removes interrupted-write residue.
- MSGR-11.119-DESKTOP adds main-process `ids(namespace)`: a copied, frozen snapshot of the authenticated in-memory
  record map, with the same namespace and closed-store refusal as `get`. It performs no filesystem scan and exposes
  no renderer capability. The mailbox uses these IDs once per opened store to require the complete canonical inbox
  segment sequence starting at `segment-00000000`. If an initial or middle segment is missing while later segments
  remain, both history reads and receives fail as `mailbox unreadable` before any write or acknowledgement; surviving
  ciphertext is left intact. Unrelated inbox records still permit a legitimately empty mailbox. The sealing format
  and per-frame one-segment write bound are unchanged; there is no automatic repair or migration.
- The database key is persisted only as `key.wrapped`, a blob produced by Electron `safeStorage`
  (`src/main/secret-store.ts`, async API). On macOS the wrapping key lives in the Keychain, on Windows the blob is
  DPAPI-protected, on Linux the wrapping key lives in Secret Service or KWallet. The blob cannot be unwrapped
  without the OS store, so no usable key exists on disk.
- Linux `basic_text` (and an undetermined `unknown`) backend is refused as `unavailable`: that backend encrypts with a
  hardcoded password, which would be a file-key fallback.
- `openDeviceStore()` returns a typed result. It checks the OS store before touching disk; every failure
  (`secret-store-missing`, `secret-store-locked`, `secret-store-unavailable`, `key-blob-missing`) is recoverable and
  writes nothing, so the same open succeeds once the OS store is usable. A load failure (`key-blob-missing`: encrypted
  data without its wrapped key; no replacement key is minted over it) is distinct from an unwrap failure
  (`secret-store-locked`). Ciphertext that fails authentication is `store-unreadable` and not recoverable by retry.
- `main.ts` opens the store at `app.whenReady()` with `app.getPath('userData')`; a failed open leaves the app running
  with the store closed, and the next `deviceStore()` call retries. Nothing in the store logs; errors carry no detail.
- The store holds no backup recovery key and calls no network: the phone owns registration and the recovery key.

## Alternatives considered

- **SQLCipher or another native database** — rejected for now: a native module conflicts with
  `npm ci --ignore-scripts` and the zero-runtime-dependency policy, and needs its own toolchain review.
- **keytar-style storage of the raw key in the OS vault** — rejected for now: same native-module constraint, and
  DPAPI is a blob-wrapping API, not a vault, so a wrapped blob is the common shape on all three systems.
- **Electron's plaintext fallback on Linux** (`basic_text`, `setUsePlainTextEncryption`) — rejected: it is a file key.
- **Rollback and deletion detection for namespace files** (a sealed monotonic counter or a manifest MAC) — declined
  for this ticket. Each `<ns>.rec` is authenticated and bound to its namespace (AAD `record/<ns>`), so it cannot be
  forged, read or swapped, but an older ciphertext of the same namespace still authenticates and a missing file opens
  as an empty namespace. MSGR-12.4-DESKTOP requires confidentiality at rest and fail-closed opening, not freshness. A
  manifest kept beside the records would not close the gap: someone with write access to the profile directory can
  roll back or delete the manifest together with the records, or remove the whole store (key blob included). Real
  freshness needs a counter held outside the profile directory, in the OS secret store or the native Signal store that
  replaces this file store, and is left to that work. This is a known limit, not a guarantee.
- **Per-record files or an append log instead of rewriting a namespace on every `put`** — declined for this ticket.
  `put` re-serializes, re-seals and atomically rewrites the whole namespace file (one async temp-file, fsync, rename).
  The JSON and AES-GCM work runs on the main thread. The namespaces hold the linked device's protocol, session and
  profile state, which is small. Separate files per record would also show record counts and write patterns on disk. The
  native database that replaces this store (see the SQLCipher alternative above) owns incremental writes; until then a
  write's cost grows with its namespace, and that is accepted.

## Evidence and limits

- `npm run check` runs `test/device-store.test.mjs` and `test/secret-store.test.mjs` through the production open path
  with controlled secret-store fixtures (restore, byte scan of every store file, each fail-closed state).
- `test/outbox.test.mjs` and `test/delivery.test.mjs` cover reopened encrypted stores with missing initial and middle
  inbox segments, refusing history and receives with unchanged sealed bytes and no delivery acknowledgement. These
  controlled fixtures do not establish OS keychain or live-service behavior. Deletion of the final segments or the
  whole history still cannot be detected without an external freshness mechanism; the gap check does not add one.
- `npm run probe` runs the store through the production main process with the real `safeStorage`; the retained
  `test/probe/reports/darwin-arm64.json` is the macOS Keychain evidence. Windows DPAPI and Linux Secret Service runs,
  and real locked-keychain runs, need attended hosts and remain INCOMPLETE until their reports exist.
- The crash-path scan covers files present in `app.getPath('crashDumps')`; a future memory dump is not covered by any
  test. In-memory keys are zeroed on close as hygiene, not as a proven guarantee. Re-wrapping when `safeStorage`
  reports `shouldReEncrypt` is not implemented yet.
