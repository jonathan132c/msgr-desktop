# ADR 0003: Linked-device prekey lifecycle over native libsignal and the existing PUT /v1/keys

- Status: accepted (revised 2026-11-08: cooperative shutdown of running prekey maintenance, MSGR-11.118-DESKTOP)
- Date: 2026-10-26
- Ticket: MSGR-12.5-DESKTOP (blocked by MSGR-12.4/12.6-DESKTOP, MSGR-1.5/1.10-SERVER; relates to MSGR-4.4-IOS)
- Consumption revision: MSGR-11.122-DESKTOP (2026-11-08); one-time Kyber pruning: MSGR-11.63-DESKTOP (2026-11-11)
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
  across allocation wrap. Signed records, reusable last-resort Kyber records, unrelated EC keys and existing sessions
  keep their existing lifecycle; consumed one-time Kyber records are removed by maintenance (MSGR-11.63-DESKTOP, below).
- A failed marker or deletion write reports the existing key-free `decrypt` refusal, with no successful open/plaintext
  application. The two writes are not a transaction: if the marker landed but deletion failed, the record remains
  protected from a fresh handshake after reload. Maintenance removes marked EC records and pending IDs before counts,
  generation or publication, repairing interrupted deletions and old marker-only consumption. Failed repair publishes
  nothing. This does not roll back session writes libsignal may already have performed. Unreadable reuse protection
  fails closed rather than permitting ID reuse. A message failing native authentication before consumption keeps its key.
- `createPrekeyWorker()` in `prekey-ports.ts` is the shared production composition. Each scheduler owns an
  `AbortController`; `stop()` synchronously marks it stopped, aborts its signal and cancels its timer, then returns
  the running chain to drain. `maintainPrekeys()` checks that signal at entry, after awaited operations and before
  publication, returning the payload-free `stopped` result. It starts no later generation, persistence or prekey
  request after cancellation. Already-persisted, unconfirmed keys stay pending, including when a dispatched PUT
  returns 204 after cancellation; a fresh worker can retry the identical upload. A replacement worker has its own
  signal; the old tick cannot resume under the replacement's lifecycle. An encrypted put that already started
  (including the write confirming a completed upload) may finish during the drain, with the captured store still open.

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
- MSGR-11.63-DESKTOP (revising the OPEN item below): each refill appends `poolTarget - serverCount` records per pool
  (`refillCount`, about 91 below the threshold of 10), and before this revision only EC consumption removed any, so the
  one-time Kyber-1024 pool grew by every consumed key and every tick cloned and re-sealed the larger record.
  Maintenance now removes consumed one-time Kyber records (ids in `protocol/prekeys-used`, written by
  `markKyberPreKeyUsed`) and their pending ids alongside consumed EC records, before counts, generation or publication,
  and keeps consumed Kyber ids reserved for both the one-time refill and the last-resort rotation. libsignal never saw
  those records again (`prekeyRecords` already filtered used ids), so no decrypt result changes; the upload body and
  `prekeyStateVersion` are unchanged. Regressions (rows prefixed `MSGR-11.63` in `test/prekeys.test.mjs`): repeated
  refill keeps both persisted pools at or below 100 with unconsumed records byte-identical, a pending retry omits a
  Kyber key consumed through a real native PreKeySignalMessage (the established session still decrypts), and consumed
  ids are never reallocated (results in `docs/evidence/prekeys-msgr-12.5-desktop.md`).
- OPEN (narrowed by MSGR-11.63-DESKTOP): keys the server handed out whose first message never reaches this device, or
  that the server dropped, are never consumed here, so consumption cannot delete them. Pruning by local age or count is
  NOT safe from this module alone: the server may still hold an old key (it reports only counts, not ids), and deleting
  its record would break the session a peer opens with it. That residual retention bound (a cap or createdAt-based
  pruning reconciled against keys the server can no longer hand out) needs a server reconciliation API and remains
  separate work. The `protocol/prekeys-used` id list also grows by one integer per consumed key.
- MSGR-11.118-DESKTOP addresses the MSGR-12.5 review at historical `main.ts:109` (now the `composeUnlink` closeStore
  callback): waiting for `stop()` alone drained a tick but did not prevent that tick resuming from counts and sending
  an authenticated PUT during the drain. Confirmed unlink, watcher revocation (4403/4401 or a revoked probe) and idle
  expiry all enter the same `wipeSequence`. Its `closeStore` clears the open store and synchronously cancels the worker,
  then awaits its running chain before closing and deleting the captured store. The tick retains its original store
  and worker signal. `relink` constructs a fresh worker, which can publish only after a new phone-authorized link.
- The former claim that "nothing authenticates during or after a wipe" was too broad. Cancellation prevents new
  prekey requests after worker shutdown; it cannot retract an HTTPS request already dispatched. A running count,
  PUT or encrypted write must still settle before store deletion. `httpsAuthed(origin, 30000)` uses a socket-idle
  timeout, not a total elapsed deadline, so this change makes no faster-wipe deadline claim. Other workers' network
  lifecycles and the confirmed unlink's preceding DELETE are outside this finding.
- Shutdown regressions are in `test/prekeys.test.mjs`, `test/prekey-composition.test.mjs` and `test/unlink.test.mjs`
  (rows prefixed `MSGR-11.118`). They use real encrypted storage and native generation with controlled operation
  signals and transport. Both pending-state and confirmation puts are held before the real encrypted write lands,
  then released after shutdown to assert that closure waits for completion. The unlink/revocation/idle rows fail on
  the drain-only scheduler with an observed authenticated PUT after shutdown began, and pass with cancellation
  (results in `docs/evidence/prekeys-msgr-12.5-desktop.md`). Live-server and attended OS/device/signing observations
  remain incomplete.
