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
