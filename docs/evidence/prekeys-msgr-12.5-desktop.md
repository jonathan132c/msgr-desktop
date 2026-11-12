# MSGR-12.5-DESKTOP evidence record

This record lists where the proof for each acceptance criterion lives. The design and its known limits are in
`docs/adr/0003-prekey-lifecycle.md`; the proposed wire contract is `contracts/msgr-12-5-desktop.yaml`. Every row below
runs as part of `npm run check` against the compiled `dist/` output.

## What the candidate ships

- Production generation is native: `prekeyNative()` in `src/main/link-native.ts` (pinned `@signalapp/libsignal-client`)
  makes Curve25519 and Kyber-1024 key pairs signed with the linked identity (XEdDSA), and `maintainPrekeys()` in
  `src/main/prekeys.ts` natively re-verifies every key before anything is stored.
- Production composition is live: `prekeyProvisioning()` in `src/main/prekey-ports.ts` yields the native generator and
  the authenticated `GET /v1/keys/count` + `PUT /v1/keys` publisher (this device's Basic auth over `unlink-ports.ts`
  `httpsAuthed`) when the build has a validated https origin, the store holds a linked device in
  `ready-for-initial-sync` and the identity pair is valid. `src/main/main.ts` (`createPrekeyWorker` / `schedulePrekeys`)
  runs it at launch, after a fresh link and on an unref'd timer. Only an unconfigured build or an unlinked/unreadable
  device yields `not-provisioned` (no key, no request).

## Proof per acceptance criterion

| Acceptance criterion | Proof in this repository |
|---|---|
| Controlled time crossing 48 hours rotates the signed prekey | `test/prekeys.test.mjs`: no rotation at 48h - 1 ms (no generator call, no byte changed, state survives a restart), rotation of the signed EC and last-resort PQ prekeys at exactly 48h with sessions byte-identical; `test/prekey-composition.test.mjs`: the production scheduler arms the next tick for the exact due moment and rotates when it fires |
| The rotated prekey is published through the device API | `test/prekeys.test.mjs`: the server-semantics publisher receives the rotated public halves and the counterpart parser accepts them; `test/prekey-composition.test.mjs`: a device linked through the production link flow publishes via `GET /v1/keys/count` then `PUT /v1/keys`, each carrying that device's auth, signed by the identity the phone provisioned |
| An interrupted publication retries without losing valid sessions | `test/prekeys.test.mjs`: failed, thrown and 400-rejected publishes keep every key pending, survive a restart and retry the identical body without regenerating; a rotation never replaces the last server-confirmed key; controlled persistence failures before and after publish recover; `session.rec` is byte-identical. `test/prekey-composition.test.mjs`: only a 204 confirms (200/400/401/409/500 and network errors stay unconfirmed) |
| Pool counts 10 and 9: refill only below 10 | `test/prekeys.test.mjs`: server count 10 generates and publishes nothing; 9 tops both pools up to 100, publishing only the new keys; pools refill independently; `test/prekey-composition.test.mjs`: counts are parsed strictly |
| Generated one-time and PQ keys are cryptographically valid and wire-compatible | `test/prekeys.test.mjs`: real XEdDSA verification of signed and Kyber keys, stored libsignal records match the published public halves, and native verification refuses truncated, mismatched, wrongly signed, flipped-byte, non-record and wrong-id output before anything is stored; `test/prekey-contract.test.mjs`: msgr-server's own native vectors (libsignal 0.105.0, the version this repo pins) and the transcribed server parser accept the production body and refuse the serialized Kyber form, missing/null fields and fabricated lengths |
| Private keys persisted encrypted before publication | `test/prekeys.test.mjs`: the publisher re-opens the store from disk at call time and finds the new records; a byte scan of the store finds no private half (raw, hex, base64), with a canary proving the scanner sees a planted real key |
| Production composition, fail-closed, no leak or log | `test/prekey-composition.test.mjs`: linked device composes the real generator and publisher; unlinked, unconfigured (empty, http, malformed origin) and corrupted-identity devices compose nothing and send nothing; no renderer capability carries prekey material; maintenance and failures log nothing; `main.ts` wiring is pinned, including that an unlink/idle wipe stops maintenance and waits out an in-flight tick before the store closes, that a tick never reopens the store, and that relink composes a fresh scheduler. `test/prekeys.test.mjs`: maintenance and refusals log nothing; `prekeys.ts` reaches no network or renderer surface |
| Contract proposal and gate receipts | `test/prekey-contract.test.mjs`: proposal fields/wire match the production encoder and the linked-device context reads; the retained `test/fixtures/contracts/prekey-receipts.json` is pinned to the exact proposal bytes |

## Controlled fixtures

- `test/fixtures/fake-prekey-deps.mjs`: `spiedNativeGenerator()` wraps the PRODUCTION native generator for a real
  identity key pair (call counts, real private-half extraction for scanning, corruption and failure hooks; no fake
  keys); `controlledServer()` plays msgr-server's key semantics and parses every body with the counterpart parser.
- `test/fixtures/prekeys/server-parse.mjs`: a rule-for-rule transcription of msgr-server's `PUT /v1/keys` parser and its
  device Basic-auth reader, with the server's retained native vectors.
- `test/fixtures/fake-secret-store.mjs` (secret-store fakes, byte scanner) and `test/fixtures/provisioning/flow.mjs`
  (the production link flow over a real encrypted store).

## MSGR-11.118-DESKTOP shutdown regression coverage

The complete original finding was recovered from the board's
`impl/verify/msgr-12-5-desktop/audit-findings.json`, first finding, historical `src/main/main.ts:109`.
`closeStore` already awaited `prekeys.stop()` and `stop()` returned the running chain, but that tick could continue
from `counts()` through generation and encrypted persistence to an authenticated PUT. The candidate now passes a
worker-owned cancellation signal through the shared production `createPrekeyWorker` composition. Shutdown cancels
before draining; store closure/deletion still waits for already-started operations. Wire formats, native verification,
rotation/refill policy and encrypted persist-before-publish ordering are unchanged.

Added assertions (the executed results follow the table):

| Test file (rows prefixed `MSGR-11.118`) | Controlled observation asserted |
|---|---|
| `test/unlink.test.mjs` | Confirmed unlink, watcher 4403, watcher 4401 and revoked probe each stop a tick held inside its real publisher's counts request; releasing counts produces no authenticated PUT, drains before store closure and completes one shared wipe |
| `test/unlink.test.mjs` | Encrypted idle-use initialization, no wipe at day 45 minus 1 ms, then idle expiry through the same shared wipe with a counts request held; explicit service/worker stop is a separate control that does not wipe |
| `test/unlink.test.mjs` | After wipe the fixture phone authorizes a fresh link and its fresh worker publishes; the old worker remains inert. An already-dispatched PUT is a separate control: it settles before store closure and no second request starts |
| `test/prekey-composition.test.mjs` | The shared production worker is paused after native signed, last-resort, EC pool and PQ pool generation; stopping suppresses all later generation/persistence/publication and drains before closure |
| `test/prekey-composition.test.mjs` | Pending-state and confirmation puts are held before their real encrypted writes land, then released after stop; the started write finishes before store closure, no further operation starts and no timer rearms. Pending keys stay pending; an already-started confirmation may finish |
| `test/prekey-composition.test.mjs` | Cancellation after encrypted persistence or during an already-dispatched PUT keeps pending keys intact (even if the dispatched PUT later returns 204); a fresh worker retries without counts or regeneration, retains them on a 503 and confirms the identical upload only on a new 204 |
| `test/prekey-composition.test.mjs` | Synchronous cancellation notification, queued kicks suppressed, armed timer cancelled, already-queued timer callback inert and no rearm; an unstopped due timer still rotates normally |
| `test/prekeys.test.mjs` | Already-aborted maintenance leaves a durable pending upload unchanged without reading or writing; cancellation after counts returns a payload-free stopped result before generation |

`test/fixtures/unlink/harness.mjs` uses the production link, worker, unlink service, idle expiry and `wipeSequence`
over a real encrypted store. Gates wait on operation-entered signals and explicit releases; bounded waits name the
expected effect. Prekey request witnesses retain only method, path, authenticated/not-authenticated and lifecycle
phase, never credentials, key material or upload bodies.

Executed on darwin-arm64 (Node 22, libsignal-client 0.105.0), each through the kit's lifecycle wrapper after a fresh
`npm run build`:

- Pre-fix red: with only `controller.abort()` removed from `schedulePrekeys().stop()` (the drain-only behavior the
  finding describes), `node --test --test-name-pattern=MSGR-11.118 test/unlink.test.mjs test/prekey-composition.test.mjs`
  failed 14 of 18 rows. Confirmed unlink, 4403, 4401, the revoked probe and idle expiry each recorded
  `{method: 'PUT', path: '/v1/keys', authenticated: true, phase: 'shutdown'}` after closeStore began. The generation
  boundaries ran on through `persist` and `confirm`. The four rows that passed are controls that hold either way:
  the unstopped due timer, the armed-timer cancel, the confirm boundary and the already-dispatched PUT.
- With the fix restored: the same pattern over `test/prekeys.test.mjs`, `test/prekey-composition.test.mjs` and
  `test/unlink.test.mjs` passed 20/20. The affected suites (`prekeys`, `prekey-composition`, `prekey-contract`,
  `unlink`, `idle-expiry`, `security`, `capabilities`, `architecture-record`, `lint-coverage`) passed 141/141.
  `npm run lint` passed.
- `src/main/main.ts`, `prekeys.ts` and `prekey-ports.ts` are launch sources, so `npm run probe` was re-run.
  `test/probe/reports/darwin-arm64.json` now passes against the current launch digest.
- The full repository gate (`npm run check`) is run by the workflow, not recorded here.

Cancellation does not retract requests already dispatched or provide a total
wipe-time bound; the existing 30-second transport timeout measures socket inactivity. The separate prekey-pool
retention finding is addressed for consumed keys by MSGR-11.63-DESKTOP below; its residual stays open in ADR 0003.

## MSGR-11.63-DESKTOP: consumed one-time Kyber records pruned at maintenance

The MSGR-12.5 review finding at historical `prekeys.ts:238`: each refill appends `poolTarget - serverCount` records per
pool (`refillCount`, at most 100), but only consumed EC records were ever removed, so the local Kyber-1024 one-time pool
grew by every consumed key and every tick cloned (`structuredClone`) and re-sealed (`store.put`) a larger record.

| Row (`test/prekeys.test.mjs`) | What it pins |
| --- | --- |
| `MSGR-11.63 repeated refill keeps local EC and PQ pools bounded` | Four cycles of 95 bundle fetches per pool, the ids marked used as `markUsed` writes them, each refilling 95: the persisted EC and Kyber pools stay at most 100, no consumed id is kept, every unconsumed record is byte-identical, signed/last-resort unchanged, and the sealed `protocol.rec` grows only by the used-id marker (< 32 KiB over four cycles) |
| `MSGR-11.63 pending retry excludes consumed PQ key` | A real native PreKeySignalMessage consumes a pending one-time Kyber key (`markKyberPreKeyUsed`); the retry omits only that key, generates and counts nothing, drops only its record, and the established session still decrypts afterwards |
| `MSGR-11.63 a consumed pq id is never reallocated by the one-time refill` / `... by a rotation or the refill` | With `nextId.pq` pointed at a consumed id, neither the refill nor a rotated last-resort key takes it |

Executed on darwin-arm64 (Node 26.13.0, libsignal-client 0.105.0) through the kit's lifecycle wrapper after a fresh
`npm run build`:

- Pre-fix red on the unmodified base: the repeated-refill row failed with `cycle 1: persisted pq pool holds 195 > 100
  records`, the pending-retry row with `consumed Kyber public key never republished`, the reallocation row with
  `the consumed record is pruned`.
- Intermediate red (pruning without reserving consumed Kyber ids): both reallocation rows failed (the refill minted
  the consumed id again; the rotation made it the last-resort id), the other two passed. The reservation rows cannot
  be red on the base, where the consumed record still held its id.
- With the fix: `test/prekeys.test.mjs`, `prekey-composition`, `prekey-contract` and `session-writes` passed 81/81;
  the contract receipts are unchanged (no wire change). `prekeys.ts` and `test/fixtures/sync/phone.mjs` are launch
  sources, so `npm run probe` was re-run: 86/86, `test/probe/reports/darwin-arm64.json` refreshed.

Declined residual: keys the server handed out whose first message never reaches this device, or that the server
dropped, are never consumed here. The server reports only counts, never ids (`GET /v1/keys/count`), so pruning
unconsumed records by age or count could delete a record a peer still opens a session with; that needs a server
reconciliation API (ADR 0003, OPEN).

## Incomplete, not passed

- A live authenticated publish against a running msgr-server process: the counterpart is a transcription of the
  server's parser plus its retained vectors, not the server itself.
- The attended OS/device/signing checks (macOS Keychain, Windows DPAPI, Linux Secret Service on real hosts, and signed
  installers) for this ticket have not been run; they remain incomplete until run on those hosts.
