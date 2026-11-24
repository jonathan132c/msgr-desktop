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

## MSGR-11.112-DESKTOP (review nits of MSGR-14.7-DESKTOP)

`msgr-11-112-prefix-red.log` is the pre-fix run of the tests named `MSGR-11.112 N<k>` in `test/message-delete-sync.test.mjs` and
`test/message-delete-ui.test.mjs` on the base `dbe64f73d3b891db29479ffcc5beb20ce56768c4`, written by
`node test/fixtures/message-delete/prefix-red-msgr-11-112.mjs <base>` (the two suites and `test/fixtures/chats/chats-ui.mjs`
overlaid, built with the base sources). Every red is an assertion on the behavior:

| Case | Pre-fix | What it pins |
| --- | --- | --- |
| N1 (receive) | red | a message deleted before it arrived is not stored when the account state is unreadable after authorization (fails closed) |
| N1 (import) | red | a history import over an unreadable account state imports nothing and stays importing; readable again, it skips the deleted one |
| N2 | red | a phone deleteSync of an `<author>:<ts>` held in two chats purges neither; held in one, it goes |
| N4 | green (pin) | nit 4 declined: a duplicate's account-state read is a token-memoized cache hit (no record read) |
| N5 | red | the hovered row's bridge is one slot tall, two only when Delete sits under Reply / React |
| N6 | red | the Note to Self confirm shows its own copy, without "The other people in the chat keep their copy." |

Nit 3 is declined (source comment at message-delete.ts purgeDeleted()); nit 7 is a pure refactor (one icon-button builder in
search.js, one shared CSS block): no red is possible, the existing renderer suites are its proof.
