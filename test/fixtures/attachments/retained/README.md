# MSGR-14.20-DESKTOP retained attachment evidence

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
