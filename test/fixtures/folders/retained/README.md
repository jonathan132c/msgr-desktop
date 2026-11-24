# MSGR-13.5-DESKTOP retained evidence (chat folder delete confirm + five-second Undo)

- `prefix-red-folders.log`: the pre-fix red run, written by `../prefix-red.mjs 88d8b0eddeb54ed136e457a38d6692f4b833e332`
  (origin/main, the base this ticket branched from): the base tree (git archive), overlaid with ONLY the three folder suites
  and their test fixtures (`test/chat-folders.test.mjs`, `test/chat-folders-capability.test.mjs`, `test/folders-ui.test.mjs`,
  `test/fixtures/folders/folders-ui.mjs`, `test/fixtures/folders/state.mjs`, `test/fixtures/chats/chats-ui.mjs`), built with
  the base sources, running the tests named `MSGR-13.5`. Before this ticket `chats.folderUndo` is not in the capability
  registry (the dispatcher refuses it) and folders.js deletes a folder at once from the tab menu (no confirm, no Settings
  Delete, no Undo toast), so those tests are red there; they are green on this ticket's sources. Retained once; not regenerated.
  What the log shows (exit 1, 9 of 10 reported tests red): every chats.folderUndo test fails on `capability refused` (the
  channel does not exist) or the missing registry entry; the fixed-ref capability test is red only at its final
  chats.folderUndo call (its `all` / `unread` refusals are 13.4 behaviour, re-pinned here); "delete removes only the folder"
  is GREEN on the base: it re-pins the existing 13.4 delete semantics as a named regression and proves nothing new by
  itself. `test/folders-ui.test.mjs` fails as a whole file (no per-test lines: the base renderer has no confirm dialog, so
  the suite's bounded waits on #folder-delete-confirm / #folder-undo signals expire and the file fails before reporting).

- `prefix-red-msgr-11-98.log` (MSGR-11.98-DESKTOP, the MSGR-13.5 review nits): written by
  `../prefix-red.mjs e334a88 MSGR-11.98` (origin/main, this ticket's base), the same overlay,
  running the tests named `MSGR-11.98`. Exit 1, 7 of 10 red, each on its own assertion: R1 (an Undo 7 s after the delete applied
  still restored, the window stamped after the slow send), R2 (the toast still shown under the open confirm), R3 (focus left on
  the hidden Undo), R4 (Tab / Escape dead after a press off the buttons), R5 (the toast expired while focused), R7 (no
  Ctrl/Cmd+Z: a keyboard user had to Tab to the document's last node within 5 s), R6 (no #folder-note in the base markup).
  GREEN on the base, as positive controls claiming no red: R1's 4 s-latency control, R5's main-clock control and the
  capability suite (no MSGR-11.98 test). Retained once; not regenerated.

- `prefix-red-msgr-11-77.log` (MSGR-11.77-DESKTOP, the MSGR-13.4 review nits): written by
  `../prefix-red.mjs 5883168 MSGR-11.77` (origin/main, this ticket's base), the same overlay, running the tests named
  `MSGR-11.77`. Exit 1, 8 of 10 red, each on its own assertion: N1 main (5 polls parsed the stored folder list 5 times), N1
  renderer (11 chats.folders polls across 10 s hidden), N2 (3 linear member scans in one tabs()), N3 (3 live-folder reads for
  a 3-ref reorder), N5 move (nothing said or shown), N5 reorder (#folders-status empty), N6 (no title on the 256-character
  pill, no truncation rule), N7 (#row-menu in flow above the rows). GREEN on the base, as positive controls claiming no red:
  N4 (the row menu's MSGR-13.7 actions already take focus, so it closes by keyboard; declined) and the N5 delete control
  (MSGR-11.98 R6 already says and shows a refused delete; declined). Retained once; not regenerated.

Not evidence of (recorded incomplete, never passed):
- live phone convergence of the delete's and the Undo's folderSync with a real MSGR-7.5-IOS phone (the real-libsignal phone
  fixture's decryption is the ceiling of the local proof);
- the confirm dialog and the Undo toast measured in the production Electron window (only the verbatim-script fixture DOM
  drives them), and any Windows or Linux run;
- OS/device/signing proofs and the attended release checks, owned by the MSGR operator.
