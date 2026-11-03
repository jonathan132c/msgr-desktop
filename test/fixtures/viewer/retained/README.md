# MSGR-14.11-DESKTOP retained image viewer evidence

- `prefix-red-viewer.log`: the two new suites (`test/media-viewer-ui.test.mjs`, `test/attachments-image.test.mjs`) run
  against the UNMODIFIED base production code (git archive of the base commit, overlaid with only the new suites and test
  fixtures), written by `../prefix-red.mjs`. Retained once; not regenerated.
- `viewer-cases.json`: written by `npm run viewer:evidence` (`../write-retained.mjs`): every named case (an 8 x 4 PNG, a
  16 x 16 JPEG, a 2000 x 10 PNG past viewEdge, an interlaced PNG, a truncated JPEG, a TIFF, a PDF) through the media worker's
  production code with purpose `view` and the main process's reply check, stamped with a digest over the sanitizer, decoder,
  worker, client, fixtures and writer. `test/attachments-image.test.mjs` gates it (digest + case-for-case re-derivation).
- Native macOS evidence lives in the retained launch report `test/probe/reports/darwin-arm64.json` (`npm run probe`, its media
  phase `test/probe/media.mjs`, digest-gated by `test/probe-evidence.test.mjs`): inside the real Electron main process the
  viewer rendition of the fixture JPEG comes back from the real utilityProcess worker (16 x 16, no image bytes), and
  `attachments.image` answers `protected` through the production bridge only while the production window is minimized,
  from the same protection object the thumbnails use.

Not evidence of (recorded incomplete, never passed):
- a real OS screen lock on macOS (the probe emits `lock-screen` / `unlock-screen` on the real powerMonitor in-process; it does
  not lock the session), and occlusion by another window (not an Electron signal);
- a literal trackpad pinch gesture: zoom is proven on Chromium's desktop pinch encoding (a `wheel` event with `ctrlKey`) in
  the fixture DOM; the real gesture in the real window is not driven here;
- full-resolution zoom past the 1600 px rendition (by design the viewer zooms the bounded rendition);
- progressive JPEG, interlaced PNG and pictures over 24 MP (no thumbnail, so no viewer entry; `attachments.image` answers
  `none`: the image-decode.ts named gap);
- Windows and Linux runs of any of the above, and their `npm run layout` / `npm run bench:transcript` artifacts;
- OS/device/signing proofs and the attended release checks, owned by the MSGR operator.
