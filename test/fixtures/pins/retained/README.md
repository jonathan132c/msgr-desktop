# MSGR-14.8-DESKTOP retained evidence

- `prefix-red-pins.log`: the pre-fix red run (`node test/fixtures/pins/prefix-red.mjs eb31518c116d51725abbc2b5888f4bd5b84b07b2`):
  the four pin suites overlaid on the base tree, built with the base sources. The base has no pin path at all (no
  `pins.js` / `pins-boundary.js`, no `messages.pin` / `messages.pins` capability, a peer `pin` document read as `other`),
  so every suite is red at module load there. It records that the suites cannot pass without this ticket's production
  code; it is not a per-guard red run (each refusal test carries its own positive control instead: the -1 ms expiry
  control, the third pin before the limit, the pinned-before-delete banner).
- `test/fixtures/contracts/pin-receipts.json`: the contract-gate receipts (`npm run contract:pin-receipts -- --kit <gantry>
  --instance <MSGR board>`), hash-bound to `contracts/msgr-14-8-desktop.yaml`.

## Deferred observations: NOT passed

- Live phone convergence: a pin made on this computer appearing on a real iOS phone (and the reverse), including the phone's
  receiver-side "a fourth pin releases the oldest" against this computer's explicit replacement, needs an attended
  two-device run against the live relay. The fixtures here prove the transcribed wire (the published content-schema "Pin" /
  "Unpin" vectors, the retained MSGR-7.5-IOS producer bytes, a real-libsignal phone fake), not a live phone.
- The real OS pointer right-click, keyboard ContextMenu and focus behaviour in the production window (the UI suite drives the
  verbatim renderer scripts over a modelled DOM with trusted-flagged events), and the operator-attended release checks.
