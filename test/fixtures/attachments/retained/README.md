# Retained attachment evidence

## MSGR-6.13-DESKTOP: group attachments

A group chat takes an attachment document naming its group (msgr-ios MSGR-6.12-IOS), sent after ONE upload as ONE group batch,
and a received one is applied only to the group its envelope names. Suites (every test is named `MSGR-6.13 ...`):
`test/group-attachments-send.test.mjs` (AC1, the main-process send path), `-receive.test.mjs` (AC2 receive, AC3 refusals),
`-contract.test.mjs` (the codec and the `group-photo-attachment` vector of `docs/content-schema.md`) and `-ui.test.mjs`
(picker, drop, paste and the viewer through the verbatim renderer scripts). `group-peer.mjs` plays the iOS producer (a
real-libsignal peer groupSealing the vector's shape) and the harness's `groupPeerSend` builds one group-tagged frame.

- `msgr-6-13-prefix-red.log`: the new suites run against the UNMODIFIED base (`bb77b19`) by
  `node test/fixtures/attachments/prefix-red-msgr-6-13.mjs bb77b19` (a git archive of the base in a scratch directory inside this
  worktree, overlaid with ONLY the test inputs, built with the base sources). 23 tests are red: every send answers `unsupported`
  with nothing uploaded, a received group image leaves no row, a group attachment document filed in a 1:1 chat, the codec drops
  `groupId`. The runner writes the log only when every named behavior test failed. The AC3 refusals before decryption (3a-3e) and
  3f / 3h already hold at the base (they were written for group text), so they are green there by construction: they are not
  pinned by this log but by the next one.
- `msgr-6-13-broken-candidate.log`: `node test/fixtures/attachments/broken-candidate-msgr-6-13.mjs` (after `npm run build`)
  copies the built fixed tree, applies ONE mutation to the compiled production modules per run and requires the named tests to go
  red (and a control run with none to be green): M1 drops the `groupId` equality term (3f, 3g red), M2 restores `trusted: false`
  (the AC2 receives go `transport`), M3 restores both send refusals (every AC1 send answers `unsupported`), M4 removes `activeIn`
  from `authorizeEnvelope`'s group branch (3a, 3b, 3d red: the roster rule before decryption), M5 removes the active-membership
  check from `attachmentDestination` (a pending member's group is no longer refused before the upload).

Not evidence of (recorded incomplete, never passed): a live iPhone-to-desktop or desktop-to-iPhone round trip over a live
msgr-server (the iOS producer is a real-libsignal peer writing the vector's shape; the phone cannot open a desktop-sent group
copy: this device's sender key never reaches this account's other devices, and desktop does not emit MSGR-6.19-IOS's group
sentSync); a voice note to a group (the recorder is direct-only); a view-once camera capture to a group beyond the existing
view-once row rules.

## MSGR-14.21-DESKTOP: failed uploads waiting in another chat

The composer keeps each failed upload's staged ref with its chat. If another file is refused `unavailable` while retries
belong to another chat, the note says: "Couldn't add the file now. Attachments are waiting in another chat. Return to that
chat to retry them, then add this file again." Send retries the open chat only. The two-slot limit and protection against
evicting failed or in-flight uploads are unchanged; no capability or crypto/storage boundary changes.

`test/attachments-ui.test.mjs` has three `MSGR-14.21` cases (drop, paste, picker), each through the verbatim renderer scripts,
production dispatcher, encrypted store, attachment service and real libsignal peers. A newer phone snapshot supplies an
accepted Bob chat. Two refused object-store PUTs leave uploads in Alice; Bob's attempted file must explain the other chat
without asking for Send, reading another renderer slice, uploading or sending a message. Without resetting the fixture,
Send in Alice must retry both original refs and both upload-ticket/PUT sequences. Both Alice devices independently decrypt
the original bytes. The same input in Bob then sends exactly one byte-identical attachment and shows its outgoing file row.
Both picker attempts must target Bob through `attachments.pick` alone; drop/paste must use a fresh staged ref for Bob
without relaying the refused file until Alice's retries have succeeded.
Waits use named, bounded attachment answers, transcript/draft signals and production `settled()` promises.

The controller must capture the pre-fix evidence with:

```sh
node test/fixtures/attachments/prefix-red-cross-chat.mjs 6d828c75bc5320718ed1c91a9d0492e55a50c4ea
```

The runner archives that revision into a fresh temporary directory **inside this worktree** (its `.prefix-red-cross-chat-*`
prefix is git-ignored, MSGR-11.168, so an interrupted run leaves nothing untracked), overlays only the new UI
suite, builds the unmodified base sources and runs only the three `MSGR-14.21` tests. It uses the archived renderer even if
`MSGR_RENDERER_SRC` was set by its caller. It writes `prefix-red-cross-chat.log` here only when all three cases fail on the
intended other-chat note assertion; a build error, module load error, timeout or different assertion does not qualify.
The log records the full base revision, command, host, exit status and path-redacted output. The temporary archive is removed
on completion. This log is retained once; the fixed-tree tests continue through recovery.

`prefix-red-cross-chat.log` was captured on darwin-arm64 (node v26.13.0) with the command above: all three cases failed on
the other-chat note assertion against the base. On the fixed tree, `npm run build`, `npm run typecheck`, `npm run lint` and
`node --test test/attachments-ui.test.mjs` (17/17, including the three `MSGR-14.21` cases) pass.

`compose.js` is pinned by launch, layout and transcript benchmark evidence. After the final build, the controller must run
the actual producers sequentially from the worktree before the full gate:

```sh
./node_modules/.bin/electron test/probe/launcher.mjs
./node_modules/.bin/electron test/layout/probe.mjs
./node_modules/.bin/electron test/perf/transcript-bench.mjs
```

On darwin-arm64 these refresh `test/probe/reports/darwin-arm64.json` and its preview offer/loading screenshots,
`test/layout/reports/darwin-arm64.json` and all five width screenshots, and
`test/fixtures/transcript/retained/bench-darwin-arm64.json`. Keep changed screenshots and actual measurements/raw traces,
including any target misses. Never replace digest fields by hand. All three were run against the final build on darwin-arm64
(launch 86/86, layout 55/55, transcript open and scroll targets met), and `lint-coverage`, `probe-evidence`,
`workspace-layout` and `transcript-bench` accept the fresh reports. The complete `npm run check` is the workflow's/CI's gate.
Windows/Linux native evidence and live phone/service interoperability remain unmeasured by these controlled fixtures.

## MSGR-14.20-DESKTOP: image metadata

- `prefix-red-attachments-exif.log`: the AC1 suite (`test/attachments-exif.test.mjs`) run against the UNMODIFIED base send
  path, before any production change: the peer-side AEAD (written independently in `../harness.mjs`) opened every metadata
  canary of the byte-built fixtures (`../exif-fixtures.mjs`) out of the captured upload. Retained once; not regenerated.
- `exif-cases.json`: written by `npm run attachments:evidence` (`../write-retained.mjs`): every named fixture case through
  the media worker's production code, stamped with a digest over the sanitizer, decoder, worker, client, fixtures and
  writer. `test/image-metadata.test.mjs` gates it (digest + case-for-case re-derivation), so a change to any of those
  sources needs a fresh run.
- Native macOS evidence lives in the retained launch report `test/probe/reports/darwin-arm64.json` (`npm run probe`, its
  media phase `test/probe/media.mjs`, digest-gated by `test/probe-evidence.test.mjs` over the worker, sanitizer, decoder,
  client, protection, thumbnail boundary and main.ts): inside the real Electron main process, the production decoder forks
  `dist/main/media-worker.js` as a utilityProcess (own pid; its launch environment, read with `ps -E`, holds none of the main
  process's variables, only the `MSGR_MEDIA_WORKER` marker; the first run of this check caught Electron 45 forking a worker
  given `env: {}` with the WHOLE parent environment, so the production env is now the marker, never `{}`),
  an Exif/GPS JPEG crosses the real utilityProcess port and returns sanitized with a thumbnail, a SIGKILLed worker is
  re-forked on the next request, the production window's real minimize/restore and hide/show move the production
  protection, and `attachments.thumbnail` answers `protected` through the production bridge while the window is minimized.
- Separate-process evidence under plain node: `test/media-isolation.test.mjs` runs the compiled worker in its own
  process with the production marker-only environment (`../worker-host.mjs` gives it the utilityProcess parentPort shape) through the production
  channel and decoder client, including a kill mid-request.

Not evidence of (recorded incomplete, never passed):
- a real OS screen lock on macOS: the probe emits `lock-screen` / `unlock-screen` on the real powerMonitor in-process; it
  does not lock the session, so the OS actually delivering those events is unproven here;
- occlusion by another window (not an Electron signal; not covered);
- Windows and Linux runs of any of the above (no retained win32/linux launch report; on Windows the probe cannot read a
  process environment with `ps -E`, so that check needs its own measurement there), Linux desktops that never send
  lock-screen, installer/signing proofs;
- live phone interop with sanitized attachments;
- GIF on a real host: MSGR-14.12-DESKTOP now sanitizes GIF comment/XMP/plain-text/application extensions in the worker (its
  evidence and its own incomplete list: `../../gif/retained/README.md`); the real utilityProcess run of a GIF is not part of
  this probe's media phase;
- the image viewer's protection at the OS level beyond the probe (MSGR-14.11-DESKTOP reuses `src/main/media-protection.ts`
  unchanged; its own retained evidence and incomplete list: `../../viewer/retained/README.md`);
- Windows and Linux `npm run layout` / `npm run bench:transcript` retained artifacts for the changed renderer (only
  darwin-arm64 is refreshed here);
- the attended release checks, owned by the MSGR operator.

## MSGR-14.19-DESKTOP plaintext allocation cleanup

The streaming sealer now owns an idempotent `dispose()` that clears its full plaintext allocation and refuses further
push/finish calls. The attachment service calls it on every existing drop path, including begin eviction, explicit stop,
incomplete send and append overrun. Sealed ciphertext and failed-upload retry behavior keep their existing lifecycle.
The main-process picker reader clears each complete read allocation after its consumer advances or cancels, including
short reads, early EOF and a read that writes plaintext before rejecting. Its file handle still closes in the outer finally.
No renderer capability, wire format, plaintext spool or diagnostic output is added.

`test/attachments-zeroing.test.mjs` captures original allocations through a main-process sealer factory and structural file-read
ports. Drop/paste eviction, stop and incomplete-send cases assert plaintext before cleanup and every byte zero afterward,
before teardown. Picker cases use actual fixture file reads at full chunk size and with short reads, retain an unread-suffix
canary, exercise generator return and consumer failure, and check the successful file at the independent peer.
Whole-managed-data-directory and captured-egress scans remain in those scenarios; the existing deliberate plaintext-spool
positive control is preserved. `test/attachments-codec.test.mjs` also pins disposal, cipher failures during push and finish,
and the unchanged published AEAD vectors.

Controller commands (each is a separate command from the worktree):

```text
node test/fixtures/attachments/prefix-red-zeroing.mjs 6d828c75bc5320718ed1c91a9d0492e55a50c4ea
npm run build
npm run typecheck
npm run lint
node --test test/attachments-codec.test.mjs test/attachments.test.mjs test/attachments-zeroing.test.mjs
npm run check
```

The red runner archives that baseline into a temporary directory **inside the worktree**, adds only the documented
allocation/factory/stat/open observation seams, overlays the new attachment tests and harness, and builds those baseline
sources. It leaves baseline `drop()` and reader cleanup unchanged. It selects AC1 and AC2 picker separately, accepting
only the eight named sealer-drop zeroing assertion failures and the two named picker zeroing assertion failures. Missing
APIs, build errors, unmatched tests, unrelated assertions, process signals and timeouts cannot produce retained evidence.
After both selections validate, it writes `prefix-red-sealer-drop.log` and `prefix-red-picker-read.log` here with baseline,
commands, host, terminal exits, observation diff and path-redacted TAP, then removes its scratch directory.

The controller must retain both generated baseline logs (eight sealer failures and two picker failures), passing
final-tree attachment test output, and a complete terminal receipt for the literal command `npm run check` on that same
reviewed tree. The check receipt must identify the tree and command argv, include the complete output, and record exit 0.
Separate typecheck, lint, build and test phase results do not replace this receipt. The commands above are a handoff,
not execution evidence; generating the baseline logs alone does not establish a passing final tree.

Execution status: `prefix-red-sealer-drop.log` and `prefix-red-picker-read.log` were generated by the committed runner
above (`node test/fixtures/attachments/prefix-red-zeroing.mjs 6d828c75bc5320718ed1c91a9d0492e55a50c4ea`, darwin-arm64),
overlaying `test/attachments-zeroing.test.mjs`; their headers record that overlay and command. They are the retained red
result only: no passing final-tree check is claimed here. Execution of the complete `npm run check` remains
controller-owned and incomplete until its receipt exists. These fixtures do
not establish live phone, live relay, signing or Windows/Linux runtime evidence; the older evidence and incomplete
observations above remain scoped as written.
