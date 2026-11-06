# MSGR-14.12-DESKTOP retained GIF evidence

- `prefix-red-gif.log`: the two GIF suites (`test/image-gif.test.mjs`, `test/attachments-gif.test.mjs`) run against the
  UNMODIFIED base production code with only the new test files overlaid (`../prefix-red.mjs`): R1 `imageKind()` of a GIF is
  null (a GIF went around the isolated worker as a plain file) and R2 the peer-side AEAD (written independently in
  `../../attachments/harness.mjs`) opened every metadata canary of the byte-built GIF (`../../attachments/gif-fixtures.mjs`:
  comment, XMP, ICC, plain text, bytes after the trailer) out of the captured upload. Retained once; not regenerated.
- `gif-cases.json`: written by `npm run gif:evidence` (`../write-retained.mjs`): every named GIF case (the animated GIF with
  every metadata block, a finite loop, GIF87a, interlaced rows, transparency over a disposal-to-background frame, and the
  failure boundary: truncated, no trailer, corrupt LZW, a frame outside the screen, no colour table, too few pixels, an
  oversized canvas, too many frames) through the media worker's production code and the main process's reply checks,
  stamped with a digest over the GIF sanitizer/decoder, worker, client, fixtures and writer. `test/image-gif.test.mjs` gates
  it (digest + case-for-case re-derivation), so a change to any of those sources needs a fresh run.
- Separate-process evidence under plain node: `test/media-isolation.test.mjs` sanitizes the GIF and derives its player
  frames in the compiled worker running in its own process with the production marker-only environment.
- Through the production UI (`test/gif-ui.test.mjs`, the verbatim renderer scripts over the real attachment path): measured
  frame advance at the GIF's own delays, the loop wrap, a finite loop count, trusted-only Play / Pause, the hidden-page stop
  and clear vs the protection tick's clear (separate paths), the fresh ask on becoming visible, reduced-motion no-autoplay
  and the mid-play stop, preview-column inertness, and drop / paste of a GIF arriving sanitized.

Not evidence of (recorded incomplete, never passed):
- the real OS reduced-motion switch (macOS Accessibility > Display > Reduce motion, Windows animation effects, GNOME): the
  suites play the `(prefers-reduced-motion: reduce)` media query both ways; the OS actually delivering it to Electron is
  unproven here;
- a real OS screen lock and the real window hide/minimize driving the GIF player: the probe's media phase drives the shared
  protection (`src/main/media-protection.ts`, unchanged) for the thumbnail and viewer channels, not for
  `attachments.animation`, and it does not lock the session;
- a GIF through the REAL Electron utilityProcess (the probe's media phase forks it for a JPEG only; the GIF path runs the
  same compiled worker in a separate Node process);
- live phone GIF convergence (a GIF sent to and received from the MSGR-5.15-IOS client over the live relay and object store);
- Windows and Linux runs of any of the above, and the operator-owned OS/device/signing release checks.
