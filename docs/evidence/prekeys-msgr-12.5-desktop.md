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
  `ready-for-initial-sync` and the identity pair is valid. `src/main/main.ts` (`prekeyTick` / `schedulePrekeys`)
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

## Incomplete, not passed

- A live authenticated publish against a running msgr-server process: the counterpart is a transcription of the
  server's parser plus its retained vectors, not the server itself.
- The attended OS/device/signing checks (macOS Keychain, Windows DPAPI, Linux Secret Service on real hosts, and signed
  installers) for this ticket have not been run; they remain incomplete until run on those hosts.
