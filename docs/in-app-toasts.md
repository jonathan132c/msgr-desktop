MSGR-19.3-DESKTOP adds an in-app notification surface to the development shell. It uses the supplied
`design/exports/DesktopInAppNotification.dc.html` app pane; prototype controls and OS notifications are outside its scope
(MSGR-19.6-DESKTOP below adds OS notifications for reactions only).
The export is retained verbatim with provenance. Component values join the existing token importer without changing
shared palette names or radius/spacing scales. `npm run tokens:import` and `npm run tokens` reproduce the committed tokens.

`chats.list` rows carry an opaque per-launch `activity` token (never a time): it takes the next number whenever the row's
latest activity time moves, rows that moved together numbered oldest first. So a message that leaves a row looking the
same between two polls (the same minute, an unread count read back to where it was) is still seen, and a new day, which
relabels rows with no message, moves no token.
`chats.js` signals only successfully applied row snapshots. `search.js` serializes every `messages.open` and its complete
`messages.list` batch with transcript navigation and refresh; `toasts.js` takes that one lane (and the bubble reconciler)
from `search.js` once, by a synchronous `msgr:arrivals-lane` event on `#transcript`. The scan reads a chat only when its row's activity (token,
unread count, mention) moved or its last read failed; launch, focus changes and midnight open no other chat. A read never
rewrites the chat list (its preview stays the draft), so an expired or deleted message cannot linger there. The active transcript
keeps its existing visible-only refresh cadence. Idle preview columns do not poll their histories, avoiding repeated
cache eviction and row fetches; hidden idle columns read nothing. The main process keeps the last few chats derived by id,
so an arrival read of another chat neither evicts the open chat's derive nor moves its revision. A chat first
read announces at most its unread increase; after that, an immutable per-chat append-sequence frontier is tracked
independently of visible cards. The existing `messages.list` response carries a typed, validated `sequence` number and no
timestamp: the rows' activity tokens order batched chats across pinned/unpinned rows, and the append position (derived
from the existing history slot) distinguishes later receives from older window backfill, including equal or out-of-order
timestamps.
`messages.open` also supplies the whole-chat sequence frontier, so append identities outside the first read window are
consumed as history too.
The frontier never retreats when messages expire. A row newly listed after the launch baseline can announce its unread
messages, including the message that restores a locally deleted chat; its older transcript history is excluded.
A focus or visibility change asks `chats.js` for a
snapshot at once, and every snapshot asked up to then is consumed without announcing (arrivals while hidden/blurred and
the focus catch-up). A failed status or row-list read leaves catch-up armed until an applied snapshot succeeds. A failed
message read retains both its baseline and its suppression until a successful retry consumes that window.
An outstanding read cannot announce across a focus/visibility transition. Initial history, own sends, timer rows and
updates to existing message refs do not create notifications. The existing 200-row newest transcript window bounds each
scan; arrivals outside that window cannot be reconstructed by this renderer surface. No new privileged capability exists.

An open inactive column reuses search's bubble reconciliation, with multichat retaining its ref/liveness and inert
controls and transcript retaining its scroll position; activating that column hands the same nodes back (a row click
reloads the chat, as before). Open uses the same row action as the list. Quick reply calls the
existing `messages.send` with the toast's opaque ref and `quoteRef: ''`; it accepts queued/waiting/held like the composer
(a held one clears the field but keeps the card with the composer's held copy), and retains text plus a polite failure
message otherwise. It never selects a column or writes a composer draft. The placeholder cuts only a direct chat's name to
its first word. Escape skips an event another surface already handled; the stack (z-index 3, first in body) sits above the
details slide-over and a column's screenshot cover (z-index 2; MSGR-11.271-DESKTOP) and below the viewer, menus and modal confirms.

Cards aggregate by chat, newest first, with a three-chat cap. A scan publishes its batched arrivals oldest first so
prepending, eviction and Escape keep the newest-message order even when several chats arrive between polls. Each has six
seconds of active lifetime, independently paused by pointer hover, reply focus/text and an in-flight send.
While the window is blurred or hidden the cards are hidden (`#toasts[data-away="true"]`) and paused, never dropped: a typed
reply, a send in flight and the remaining lifetime come back with the window. Type sizes render as rem of the authored px
(the OS text size is the rem base, MSGR-16.5-DESKTOP AC2). Dismiss and Escape cancel its deadline; stale callbacks
cannot remove a replacement card. User strings use text nodes. The sandbox, CSP, encrypted storage and native crypto
boundaries stay in place, with no renderer network/filesystem authority or notification settings.

MSGR-19.6-DESKTOP adds reaction notifications on top. A peer's applied reaction to a message this account authored is
composed in the main process (`src/main/reaction-notify.ts`, after authorize-before-decrypt, the target re-derived from
the encrypted history): title = the reactor's name, body "<name> liked your comment | photo | file". With the window
unfocused it is ONE OS notification sent by the main process (Electron `Notification`; the renderer's permission handlers
stay deny-all); focused, it is ONE pending item `toasts.js` takes over the read-only `notify.next` capability once a
second and shows on the chat's card (`data-toast-kind="reaction"`), or drops when that chat is selected or in a column
(the reaction chip is on screen). An item goes to exactly one surface, so nothing is replayed on focus return. A remove,
a replay, an older or dropped reaction, a reaction to someone else's message and this account's own reactions notify
nothing. Coverage: `test/reaction-notify.test.mjs`, `test/reaction-toast-ui.test.mjs`, `test/notify-capability.test.mjs`
(pre-fix red run: `test/fixtures/notifications/retained/msgr-19-6-prefix-red.log`). A real OS banner on macOS, Windows or
Linux is not observed here (the tests assert the notification call and its title and body at the injected seam).

MSGR-11.196-DESKTOP looks up the reaction target by its message ref in the encrypted history index. An applied reaction
in another chat leaves the open chat's cached transcript in place. If the target's sealed attachment metadata fails
validation, the reaction is still applied and neither notification surface is used.
The [transcript benchmark investigation](../test/fixtures/transcript/retained/msgr-11-196-investigation.md) records the
macOS rerun and the historical scroll timings.

Coverage: `test/toasts-ui.test.mjs` (receive/send through real libsignal peers, the encrypted store and the production
dispatcher; a production `held` answer is driven, `waiting` is not), the pre-fix red run retained in
`test/fixtures/toasts/retained/prefix-red.json`, and the darwin-arm64 layout report's toast geometry, Tab order and
emulated-media motion. The retained native reports predate the latest arrival fixes and do not prove these sources.
This implementation step runs no build, tests or native probes: the controller must build, run the targeted tests,
refresh layout/launch/search and transcript benchmark evidence through its producers, and validate the reports before the full gate.
The gate-repair log also names stale search, transcript and layout digests. After the final source changes, the controller
must run `npm run bench:search`, `npm run bench:transcript` and `npm run layout`, then validate
`test/search-bench.test.mjs`, `test/transcript-bench.test.mjs` and `test/workspace-layout.test.mjs` alongside the repaired tests.
Their retained measurements and hashes have not been edited to bypass freshness checks.
The source-readiness repair adds between-poll ordering/eviction/Escape regressions, 201/301-message expiry/backfill coverage,
idle/hidden multi-column cost checks and transcript ordering-metadata boundary checks. These checks have not been run here.
See `test/fixtures/toasts/retained/README.md` for pending observations: Windows/Linux, real OS focus/minimise, accessibility
and reduced motion, live phone/relay convergence. The full `npm run check` runs in CI.
