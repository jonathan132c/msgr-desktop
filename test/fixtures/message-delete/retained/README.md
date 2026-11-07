# MSGR-14.7-DESKTOP retained evidence

`prefix-red-message-delete.log` is the pre-fix run of `test/message-delete-sync.test.mjs` (tests named `MSGR-14.7 R<n>`)
on the base `93a8e35b6547e5f9b161068063c5118b8b54d2e1`, written by `node test/fixtures/message-delete/prefix-red.mjs <base>`
(the suite overlaid alone, built with the base sources; it imports nothing this ticket adds). Every red is an assertion on
the behavior, never a module-load failure:

| Case | Pre-fix | What it pins |
| --- | --- | --- |
| R1 | green (pin) | a phone-deleted peer message redelivered under a new guid stays deleted (the search tombstone already held) |
| R2 | red | a deleteSync that arrives before its message keeps the later envelope out (messages.ts record() consults delete:) |
| R3 | red | a deleteSync of this account's Note to Self / group message is placed and purged (deleteCandidates) |
| R4 | red | a deleteSync of an attachment message removes the row and nulls its attachment pointer record |
| R5 | red | a history import skips a message this account deleted (deletedIds) |
| R6 | red | a deleteSync of an unread incoming message takes its unread count off the chat |

All six are green after the fix in `npm run check`. Deferred observations, NOT passed here: live phone convergence of the
deleteSync both ways (MSGR-5.7-IOS), any real OS notification dismissal (desktop has no notification code), and the
operator-attended release checks.
