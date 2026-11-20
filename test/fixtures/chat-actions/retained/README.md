# MSGR-11.99-DESKTOP retained evidence (the MSGR-13.7-DESKTOP review nits)

- `prefix-red-msgr-11-99.log`: the pre-fix red run, written by `../prefix-red.mjs f30ab9d` (origin/main, the base this
  ticket branched from): the base tree (git archive), overlaid with ONLY `test/chat-actions.test.mjs`,
  `test/chat-actions-ui.test.mjs`, `test/fixtures/chat-actions/state.mjs` and `test/fixtures/chats/chats-ui.mjs`, built with
  the base sources, running the tests named `MSGR-11.99`. Exit 1, 7 of 7 red, each on its own assertion:
  N1 x4 (a delete failing at search.ts deleteConversation, at the attachment pointer's null or at the draft clear hides the
  chat, but neither the next action nor a relaunch completes the purge: the history is still found / the pointer is still
  stored / the draft is still there), N1 off-schema (the base has no pending-purge record: the delete is not refused),
  N3 (Open in new window leaves focus on the hidden menu item), N4 (deleting the only chat visible in a folder tab leaves
  focus on the hidden confirm's Cancel). Green on this ticket's sources. Retained once; not regenerated.

Not evidence of (recorded incomplete, never passed):
- focus measured in the production Electron window (only the verbatim-script fixture DOM drives it), and any Windows or
  Linux run;
- a real disk failure part-way through a delete (the failures are injected at the ports' boundaries).
