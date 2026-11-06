# MSGR-14.16-DESKTOP link preview evidence

- `link-preview.json` — the shared MSGR-5.13-IOS / MSGR-5.12-ANDROID fixture, copied byte for byte from msgr-ios
  `Tests/Fixtures/link-preview.json` (commit and sha256 in `provenance.json`; `test/link-preview.test.mjs` recomputes the
  digest and runs every vector through the production codec).

Proved locally (node only, controlled seams; `npm run check`): the wire contract against the shared vectors, the fetch port's
refusals (every private / local address class, rebinding bound to the validated address, redirects to private / to http /
past three, the HTML cap, budget vs idle expiry vs explicit abort), the worker-only parse (also in a separate OS process via
`fixtures/attachments/worker-host.mjs`), the end-to-end send / receive over real libsignal, and the renderer through the
verbatim scripts.

Named gaps: no card image on desktop (sent cards omit `image`; a received image pointer is never downloaded); no link-preview
artboard in `Desktop.dc.html` (the chip and card reuse the quote vocabulary in `workspace.css`).

Deferred observations, NOT passed (recorded incomplete, never marked passed from fixtures):
- live iOS <-> desktop convergence of a card (an iOS-made card shown here, a desktop-made card shown on the phone);
- a real-network fetch of a real site (the fetch port ran only over its injected request / lookup / timer seams);
- the real Electron utilityProcess run of the `preview` purpose (the probe's media phase covers images only);
- the operator-attended release checks.
