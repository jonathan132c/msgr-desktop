# Retained attachment evidence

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

The runner archives that revision into a fresh temporary directory **inside this worktree**, overlays only the new UI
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
