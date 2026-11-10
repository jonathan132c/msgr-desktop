# MSGR-14.5-DESKTOP retained evidence

- `prefix-red-reactions.log`: the pre-fix red run (`node test/fixtures/reactions/prefix-red.mjs <base>`): the four reaction
  suites overlaid on the base tree, built with the base sources. The base has no reaction path at all (no
  `reactions-boundary.js`, no `messages.react` capability, a `reaction` document read as `other`), so every suite is red at
  module load there. It records that the suites cannot pass without this ticket's production code; it is not a per-guard
  red run (each refusal test carries its own positive control instead: the -1 ms expiry control, the accepted-chat control).

## MSGR-11.132-DESKTOP implementation handoff

The three reaction review repairs use the existing reducer and renderer paths:

- Invalid non-removal emoji returns no reducer change before account-state LWW selection, including when the text has not
  arrived. Removal still ignores its wire emoji and retains a dated tombstone. The phone-sync regressions compare history
  and account-state bytes and cover a valid older reaction after a newer invalid one, replay and stale additions after removal.
- On rows with adjacent Reply and React actions, React sits level with Reply in the first slot, one slot gap further from
  the bubble, so both controls stay within the shortest row without any row or painted bubble growing (review round 1: a
  min-height had stretched short bubbles from 60 to 90 px, and preview-column rows with both actions hidden). Delete takes
  the second slot below Reply, as on rows with only one of them. Such a row's width cap keeps room for both columns and its
  hover bridge spans them; preview columns keep the single-action cap. Control sizes, the transcript gap, hidden pointer
  suppression and the other rows' geometry keep their existing rules.
- A bubbling Escape closes an open reaction bar even when focus remains in the Edit or Reply menu and that menu already
  prevented the default. Four named renderer regressions use exactly one Escape from the focused menu item. The Reply menu
  has no hold opener; its hold regression keeps the menu open from a preceding right-click while the reaction hold fires.
  Separate cancellation cases stop the production hold callbacks on pointerup, pointerleave and pointercancel.

Pre-fix red (darwin-arm64, each production edit reverted in the working tree alone, rebuilt, then restored): the reducer
contract test and the four phone-sync regressions fail because the invalid key wins LWW (for example `[R + 100, '👍👍']`
recorded before its text, `[R + 3, 'invalid']` over a dated removal); the four `<menu>/<opener>` regressions fail with
the bar still `open-context` / `open-hold`, `aria-expanded` `true` and focus not on React after the one Escape; the
layout probe fails only `MSGR-11.132: short incoming and own rows contain Reply and React ...` (54/55) with React at
y 541-585 in a row ending at 554 and the next row starting at 566 (the pointer and idle-action checks already passed
before the repair). With the repairs, `npm run layout` (55/55) and `npm run bench:transcript` regenerated the
digest-bound layout report/screenshots and transcript benchmark; those producer runs, not edits, replaced them. The
module-load red log above is unrelated to these three repairs.

## Deferred observations: NOT passed

- Live phone convergence: a reaction made on this computer appearing on a real iOS phone (and the reverse) needs an
  attended two-device run against the live relay. The fixtures here prove the transcribed wire (the published
  content-schema vectors, the retained MSGR-7.5-IOS producer bytes, a real-libsignal phone fake), not a live phone.
- The real OS pointer press-and-hold and right-click in the production window (the UI suites drive the verbatim renderer
  scripts over a modelled DOM with trusted-flagged events).
