# MSGR-15.18-DESKTOP evidence status

## Retained green runs

After `npm run build` of base HEAD b626a68f5ef2cf62251b181e3e23d100ef3a2ddb plus this ticket's working-tree diff
(2026-11-19, darwin-arm64, node v26.13.0), each suite ran on its own and its unedited TAP output is kept here:

| Suite | Retained output | Tests | Exit |
| --- | --- | --- | --- |
| `test/profile-codec.test.mjs` | `profile-codec.log` | 17 pass, 0 fail | 0 |
| `test/profile.test.mjs` | `profile.log` | 23 pass, 0 fail | 0 |
| `test/profile-ui.test.mjs` | `profile-ui.log` | 16 pass, 0 fail | 0 |
| `test/profile-capability.test.mjs` | `profile-capability.log` | 11 pass, 0 fail | 0 |

Re-verified 2026-11-25 on worktree HEAD a5c9b94 plus this diff: `npm run build`, `npm run typecheck` and `npm run lint`
exit 0; the four suites above plus `test/profile-fallback.test.mjs` ran together 68 pass / 0 fail (the same counts), and
the changed pinned suites (every modified `test/*.test.mjs` plus lint-coverage, quotes, sync, messages) ran 543 pass / 0 fail.
The logs above were not regenerated from that run.

The lane's gate `test` step and its AC5 proofs (`node --test test/profile-capability.test.mjs`,
`node --test --test-name-pattern=AC5 test/profile.test.mjs`) also ran green as engine receipts. These logs are the retained
copy of the four profile suites. The remaining suites below (device store, layout, bench, probe) are covered by the gate's
full run; no separate output for them is retained here.

## What each retained suite covers

The retained suites cover:

- `node --test test/profile-codec.test.mjs`: all three iOS vectors byte-exact, round trips (including leading U+FEFF in name
  and about, preserved as content rather than stripped as a transport BOM) and distinct refusal cases.
- `node --test test/profile.test.mjs`: encrypted peer receive and phone sentSync triggers; held profile replies isolate revision
  changes from the message applying; unchanged refresh stability; malformed ciphertexts, refused JPEG decoding, offline and off-schema storage;
  request/header, encrypted-at-rest, console and stdout/stderr scans (planted canaries first); unchanged list/picker metadata
  reads reuse validation, record writes invalidate it, pending triggers use the latest key and all callers await its job;
  a snapshot or reconnect cannot replace that pending received key with the older stored key, including while its first
  encrypted write is held before landing (passive jobs re-read the latest stored key when their queued work starts); request scans include raw
  binary bodies and unescaped header values, with planted canaries passing through the same capture function;
  500-row / 1000-member picture passes share one real native identity validation with the media guard; linked-record changes,
  store replacement/loss and stop invalidate that key-free identity cache, while unversioned stores remain read-through;
  already resolved synced contacts refresh after a newer complete snapshot or authenticated reconnect, without another
  peer text, retaining the message-learned key ahead of the snapshot's;
  and stop aborts stalled and trickling production signed avatar GETs. Production delete/block writes withdraw cached access
  with a fixed clock, and blocked profileKey content cannot reach decrypt or the profile relay.
- `node --test test/profile-ui.test.mjs`: the fallback table through the dispatcher and verbatim workspace/sync scripts;
  pictures in list/header/details/members; same-page peer and own-profile changes; held ready replies crossing a hide or a
  chat switch; protected pixels withdrawn and restored on unlock without a profile change; fresh-link snapshot-only keys
  resolve automatically after the final chunk, without the fixture calling refreshKnown; removing Note to Self withdraws its
  rail picture and clears the selected details; known member labels survive pending and locally removed direct chats;
  phone-synced roster changes immediately replace cached member indices and refresh names/pictures in the same open panel,
  including pending, removed and same-size replaced rosters without a profile or chat-row change; the same fallback table
  drives production message/quoted-author attribution, retaining known labels for pending or removed direct chats while
  refusing attribution for pending group invitees.
- `node --test test/profile-capability.test.mjs`: registry/preload/main composition, protection-before-read, bounded listing
  derivation, listing record versions invalidate cached access immediately (unversioned adapters never cache it), the proposed
  contract preserves the producer dependencies, renderer authority, main-process crypto and isolated media decoding.
- Changed pinned suites, including `test/chats.test.mjs`, `test/wipe.test.mjs`, `test/quotes.test.mjs`, and the preserved WIP's capability/boundary suites.
- `node --test test/device-store.test.mjs`: per-record versions advance after successful writes, stay stable for unrelated
  writes, and refuse a closed store.
- `npm run layout`, then `node --test test/workspace-layout.test.mjs`: retain fresh Electron layout evidence including the
  painted rail canvas's bounds, containing block and clipping. Existing layout reports do not prove this repair.
- `npm run bench:transcript` and `npm run probe`: `quotes.ts` participates in their source digests. Regenerate through these
  producers before validating `test/transcript-bench.test.mjs` and `test/probe-evidence.test.mjs`; do not patch report digests.

Only the four profile suites in the table above have retained output. The other entries are covered by the controller's gate,
which owns the complete run; no local `npm run check` receipt is claimed (ADR 0059).

## Pre-fix red evidence

- Display fallback (AC3 named regression): `prefix-red-fallback.log`, written by `node test/fixtures/profile/prefix-red.mjs
  8ec5244` (base tree via git archive, overlaid with ONLY `test/profile-fallback.test.mjs`, which imports base modules only).
  On the base it exits 1 at its assertion: the untitled chat whose contact has the username `uma.13` shows "Unknown" (two
  "Unknown" rows), not a missing module. The same file is green on this change (`node --test test/profile-fallback.test.mjs`).
- Still incomplete: no codec-before-module run against a pre-fix build was captured (the codec module simply does not exist
  on the base, which is not a behavioral red). The leak-scan canaries are planted and checked inside the suites themselves;
  no separate base run of them is retained. Do not infer more red runs than the log above.

## Native and external observations — incomplete, never passed

- Real Electron utilityProcess decoding a real avatar. Node suites use the worker's own code through an in-process channel.
- A real OS screen lock withdrawing a painted profile picture (the Node suites drive the shared protection's ports).
- Live relay and presigned avatar GETs, and live phone convergence after a profile publication/key share.
- MSGR operator attended release checks and OS/device/signing certification.

The design export has no details-avatar or member-list artboard. The implementation reuses its existing avatar and details
vocabulary; it does not claim those missing artboards were supplied. The closed phone snapshot has no address-book name field;
the final fallback uses only its supplied conversation label, with no new discovery route or wire field.
