# MSGR-14.5-DESKTOP retained evidence

- `prefix-red-reactions.log`: the pre-fix red run (`node test/fixtures/reactions/prefix-red.mjs <base>`): the four reaction
  suites overlaid on the base tree, built with the base sources. The base has no reaction path at all (no
  `reactions-boundary.js`, no `messages.react` capability, a `reaction` document read as `other`), so every suite is red at
  module load there. It records that the suites cannot pass without this ticket's production code; it is not a per-guard
  red run (each refusal test carries its own positive control instead: the -1 ms expiry control, the accepted-chat control).

## Deferred observations: NOT passed

- Live phone convergence: a reaction made on this computer appearing on a real iOS phone (and the reverse) needs an
  attended two-device run against the live relay. The fixtures here prove the transcribed wire (the published
  content-schema vectors, the retained MSGR-7.5-IOS producer bytes, a real-libsignal phone fake), not a live phone.
- The real OS pointer press-and-hold and right-click in the production window (the UI suites drive the verbatim renderer
  scripts over a modelled DOM with trusted-flagged events).
