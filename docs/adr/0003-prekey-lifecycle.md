# ADR 0003: Linked-device prekey lifecycle over native libsignal and the existing PUT /v1/keys

- Status: accepted (revised 2026-10-28: real generation, server-compatible publication and production scheduling)
- Date: 2026-10-26
- Ticket: MSGR-12.5-DESKTOP (blocked by MSGR-12.4/12.6-DESKTOP, MSGR-1.5/1.10-SERVER; relates to MSGR-4.4-IOS)
- Consumption revision: MSGR-11.122-DESKTOP (2026-11-08)
- Scope: msgr-desktop main process. No renderer capability is added.

## Context

The linked device must publish a signed EC prekey, a Kyber-1024 last-resort prekey and pools of one-time EC and PQ
prekeys, rotate the signed prekey every 2 days and refill the one-time pools below 10. MSGR-12.6-DESKTOP now supplies
the pinned native libsignal adapter (`src/main/link-native.ts`), the linked identity and the device credential
(`msgr-linked-device-context-v1`). msgr-server already serves the authenticated `PUT /v1/keys` (MSGR-1.5) whose body
`msgr-prekey-upload-v1` MSGR-1.10-SERVER published: `identityKey, signedPreKey, pqLastResortPreKey, oneTimePreKeys,
pqOneTimePreKeys`, all required and non-null. The first version of this ADR described a divergent body and a
1568-vs-1569-byte Kyber discrepancy; MSGR-1.10-SERVER resolved the latter: Kyber keys travel RAW (libsignal's
serialization without its 0x08 type byte), Curve25519 keys serialized (33 bytes), signatures over the serialized key.

## Decision

- `src/main/prekeys.ts` owns the lifecycle: `maintainPrekeys()` is one tick over the encrypted store's
  `protocol/prekey-state` record (version 2). It encodes exactly the server's body (`keyUploadFields`), re-sending the
  current signed and last-resort keys with every upload; the desktop proposes no API of its own.
- Generation is native: `prekeyNative(identityKeyPair)` in `link-native.ts` (still the only libsignal loader) makes
  Curve25519 and Kyber-1024 key pairs, signs with the linked identity and returns each private half only inside its
  serialized libsignal record (`PreKeyRecord` / `SignedPreKeyRecord` / `KyberPreKeyRecord`), the form a session store
  loads. Every generated key is re-derived by `verifyPrekey()` (record kind, id, public key, private key derivation,
  identity XEdDSA signature) and refused as `invalid-key-material` before anything is written; length checks alone are
  never accepted as validity.
- Refill follows the server-reported counts (`GET /v1/keys/count`): a pool below 10 is topped up to 100, the server's
  per-pool cap. A pending (unconfirmed) upload is republished before any count is read or key generated, with the same
  material except EC keys consumed since the upload was persisted. A server may have accepted an upload whose local
  confirmation failed; those consumed keys must never be republished on retry.
- Private records are persisted encrypted before anything is published. Only a 204 confirms; a rejected (400/401/409),
  thrown or interrupted publication keeps every key pending. A rotation waits until the previous one is confirmed; the
  previous signed and last-resort records are kept for one rotation period. The `session` namespace is never touched.
- `src/main/prekey-ports.ts` composes per tick: a validated https origin, a linked `ready-for-initial-sync` context and a
  valid identity pair yield the native generator and the publisher (Basic device auth over `unlink-ports.ts`
  `httpsAuthed`); anything else yields nothing (`not-provisioned`, no request).
- `schedulePrekeys()` serializes ticks; `main.ts` kicks it at launch and after a fresh link, then waits at most an hour,
  shortened to the exact moment the 48-hour rotation falls due (`nextMaintenanceDelay`). The entire tick also runs on
  `initialSync.exclusive`, the same queue as own-device and peer session operations. It resolves `openStore` inside that
  queued work. Count retrieval, generation and publication cannot retain a snapshot across consumption and later
  restore a deleted record or republish its public key. Direct callers must use this same serialization contract.
- Successful incoming EC prekey consumption in both `ownDeviceSessions.open` and `peerSessions.open` awaits two
  encrypted writes: first the existing `protocol/prekeys-used` marker, then deletion of that EC `PreKeyRecord` and its
  unpublished ID from the validated, freshly read `protocol/prekey-state`. The existing `DeviceStore.put` atomically
  replaces the encrypted namespace snapshot; no filesystem or renderer capability is added. Used EC IDs stay reserved
  across allocation wrap. Signed records, reusable last-resort Kyber records, one-time Kyber policy, unrelated EC keys
  and existing sessions keep their existing lifecycle.
- A failed marker or deletion write reports the existing key-free `decrypt` refusal, with no successful open/plaintext
  application. The two writes are not a transaction: if the marker landed but deletion failed, the record remains
  protected from a fresh handshake after reload. Maintenance removes marked EC records and pending IDs before counts,
  generation or publication, repairing interrupted deletions and old marker-only consumption. Failed repair publishes
  nothing. This does not roll back session writes libsignal may already have performed. Unreadable reuse protection
  fails closed rather than permitting ID reuse. A message failing native authentication before consumption keeps its key.

## Alternatives considered

- **Keep a desktop-specific body (`preKeys`/`pqPreKeys`, nullable signed keys)** — rejected: the server refuses it; the
  existing API is the contract.
- **Refill from the locally held pool size** — rejected: peers consume keys on the server; only its count is current.
- **Generate keys with `node:crypto`** — rejected: XEdDSA and Kyber-1024 must come from the native libsignal module.

## Evidence and limits

- `npm run check`: `test/prekeys.test.mjs` (rotation at 47h59m59.999s vs 48h, refill at 10 vs 9, persist-before-publish,
  restart and controlled persistence failures, native refusals), `test/prekey-composition.test.mjs` (linked/unlinked/
  unconfigured composition, auth, scheduler) and `test/prekey-contract.test.mjs` (the server's own native vectors and a
  rule-for-rule transcription of its parser, real signature verification, pinned `contract_gate.py` receipts).
- The counterpart parser is a transcription, not the server process: a live authenticated publish against a running
  msgr-server and the attended OS/device/signing checks remain INCOMPLETE until run on those hosts.
- MSGR-11.122 regressions are added in `test/sync.test.mjs` and `test/messages.test.mjs` for real native incoming-first
  consumption, reopened encrypted storage, fresh-address/base-key reuse refusal under a valid identity, established
  session traffic and unrelated state preservation. `test/prekeys.test.mjs` covers interrupted-confirmation retries,
  deletion repair and used-ID allocation across wrap; `test/prekey-composition.test.mjs` holds named count, generation
  and publication barriers in both queue orders and separately covers timer execution and stop. Consumption failure
  and tamper cases inspect actual persisted state. The two deletion regressions were run red against a build whose
  `removePreKey` only marked the key used (the private record remained after a successful native decrypt), then green
  with the deletion. Host fixtures (controlled secret store, controlled server) do not close a deferred live-server,
  phone, real OS-secret-store or signing observation.
- OPEN: unconsumed one-time EC retention remains unbounded; the one-time Kyber records retain their prior policy.
  Each refill appends about 91 EC and 91 Kyber-1024 records, and a key the server handed out whose first message never
  reaches this device is never consumed, so consumption cannot delete it. Pruning by local age or count is NOT safe
  from this module alone: the server
  may still hold an old key (it reports only counts, not ids), and deleting its record would break the session a peer
  opens with it. The retention bound (a cap or createdAt-based pruning reconciled against keys the server can no longer
  hand out) remains separate work. Until then the state record is cloned and re-sealed
  per tick and its pending filter is a Set lookup, so cost grows linearly with the pool.
- Unlink/idle wipes stop maintenance first: `closeStore` clears the open store, then awaits `prekeys.stop()` (which
  resolves once any in-flight tick has finished) before the store is closed and deleted. A tick only uses the store
  `composeLink` opened and never opens one itself, so nothing authenticates during or after a wipe; `relink` composes a
  fresh scheduler, and `composeLink` kicks it once the new store is open.
