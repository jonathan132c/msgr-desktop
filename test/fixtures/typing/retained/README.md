# MSGR-14.18-DESKTOP retained evidence (typing signals re-check the switch and block state at send time)

- `prefix-red-typing.log`: the pre-fix red run, written by `../prefix-red.mjs 51804b752dd487a9c032ec1cf6868292d32b6ffe`
  (origin/main, the base this ticket branched from): the base tree (git archive), overlaid with ONLY `test/typing.test.mjs`
  and `test/fixtures/messages/harness.mjs` (the `holdLane` / `laneQueued` controls), built with the base sources, running the
  tests named `MSGR-14.18`. Before this ticket a typing document is checked only when it is requested (typing.ts signal(),
  messages.ts typing() before the lane), and the 409/410 re-send re-seals it with no check at all. Retained once; not regenerated.
  What the log shows (exit 1, 3 of 4 red): AC1, a privacySync turning typing indicators off applied on the lane after the
  request and before the seal: the start is still sealed and sent (`signalled: true`); the blocked / no-longer-listed case is
  red on its first sub-case (blocked: sealed and sent), so its delisted sub-case is reported only on this ticket's sources;
  AC2, a blockSync applied between the 409 answer and the bounded re-send: the corrected re-send to devices [1, 2] reached
  the relay (`[[409, [1]], [200, [1, 2]]]`). The positive control (the same hold, the switch left on) is GREEN on the base and
  on this ticket's sources alike: the hold by itself suppresses nothing.

Not evidence of (recorded incomplete, never passed):
- a real phone's privacySync / blockSync racing a real typing signal over the live relay (the state change here is applied
  through the production account-state reducer, on the lane, from a fixture document);
- the relay's own handling of the `typing` tag (msgr-server's), any Windows or Linux run, and the attended release checks.

# MSGR-14.17-DESKTOP retained evidence (a typing indicator never outlives the sender's stop or a sent file)

- `prefix-red-typing-msgr-14-17.log`: the pre-fix red run, written by `../prefix-red.mjs 954357da MSGR-14.17` (origin/main, the
  base this ticket branched from): the same procedure, overlaid with ONLY `test/typing.test.mjs` and
  `test/fixtures/messages/harness.mjs` (adding the `holdNextSendNow` control), running the tests named `MSGR-14.17`. Retained
  once; not regenerated. What the log shows (exit 1, 3 of 3 red): AC1, a started (sentAt T) received after the same peer's
  stopped (sentAt T+1) shows the indicator again (`active: true`: typing.ts received() only ignored a start older than 15 s);
  AC2, with the started's PUT held at the relay edge, the stopped's batch reached the relay first (each typing round trip
  left as soon as it was staged, off the lane, with no order between them); AC3, an attachment message from a peer shown
  typing leaves the indicator active (messages.ts's attachment branch never stopped it; only a text did).

Not evidence of (recorded incomplete, never passed): a real phone's typing over the live relay, its real network reordering,
any Windows or Linux run, and the attended release checks.
