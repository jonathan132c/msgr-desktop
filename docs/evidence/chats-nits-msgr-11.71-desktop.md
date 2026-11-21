# MSGR-11.71-DESKTOP: the six MSGR-13.2-DESKTOP review nits

Five nits are **addressed in the diff**; one (N3) is **declined**, with the reason below. This file is the in-repo
record of each disposition, so a reviewer can check it from the source alone.

| Nit | Disposition | Where |
|---|---|---|
| N1: chats.list / chats.contact kept serving the cached snapshot after an unlink or wipe | Addressed | `src/main/chats-boundary.ts` drops a linked snapshot once `Chats.linked()` reads false; `test/chats-nits.test.mjs` N1 |
| N2: chats.status polled every 1 s with no back-off | Addressed | `src/renderer/chats.js` `schedule()`: 1 s visible, 5 s hidden, re-armed at 1 s on showing; `test/chats-nits.test.mjs` N2 |
| N3: one IPC round trip per row / contact index | **Declined** | reason below; `src/renderer/chats.js` `batch()` comment |
| N4: the applied sync status line repeated the request count | Addressed | `src/renderer/workspace.css` hides `#sync[data-state="applied"] #sync-status` in the workspace view; `test/workspace-ui.test.mjs` N4 |
| N5: "No matching contact" with zero offerable contacts | Addressed | `src/renderer/chats.js` `show()`; `test/chats-nits.test.mjs` N5 |
| N6: invented `--ws-badge` / `--ws-picker-max` values | Addressed | `src/renderer/workspace.css`: each value is now the literal of a retained board export; `test/workspace-ui.test.mjs` N6 |

## N6: the sources

- `--ws-badge: 20px` and `--ws-badge-pad: 6px` come from the unread badge in the chat row of
  `design/exports/DesktopInAppNotification.dc.html`: `min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px`,
  12 px / 600 on the accent pair. `.chat-row-badge` now uses that padding (before: `--space-1`) and a radius of
  `--ws-badge / 2` (10 px, the same rendering as before). The @ badge is that badge's 20 px circle.
- `--ws-picker-max: 440px` comes from the contact picker list in `design/exports/DesktopAddMembers.dc.html`
  (`max-height: 440px; overflow-y: auto`), which is the board's only contact picker list. The New message picker and
  the requests list scroll past it. Before, this was an invented 320 px. The picker itself still has no artboard.
- The N6 test reads both exports and the shipped CSS, so a change to either the value or the source turns it red.

## N3: why it is declined

The nit: a revision change sends up to 500 `chats.list {index}` calls, and opening the picker up to 1000
`chats.contact {index}` calls.

1. **The main process is not doing repeated work.** `chats.status` derives the snapshot once. Each index call is an
   O(1) read of that snapshot (`src/main/chats-boundary.ts`, `current().rows[index]`), with no re-derivation. The
   remaining cost is IPC framing only.
2. **The fan-out is rare.** Rows are fetched only when `chats.status`'s revision moves (an unchanged poll fetches
   nothing; `test/chats-capability.test.mjs` pins this). Contacts are fetched only when the picker opens. The calls are
   issued in parallel (`Promise.all`), not one after another.
3. **A collection call is a new capability, so it is its own thesis.** The fix would add reviewed IPC channels: registry
   entries and response schemas in `security.ts` (a dense, closed row-array validator), the preload allow-list, the
   ADR channel ownership and the channel-order pins across the capability suites. It would also need a contract record,
   because `chats.list` / `chats.contact` belong to the published `contracts/msgr-13-2-desktop.yaml` that this ticket
   does not own. `sync.conversations` made the same change for the Conversations region as its own ticket with its own
   record (MSGR-11.126-DESKTOP). This nit ticket declares no contract record, and it may change no behavior beyond the
   listed nits.

Recommended follow-up: a separate ticket that adds `chats.rows` / `chats.contacts` collection channels, modeled on
MSGR-11.126-DESKTOP's `sync.conversations`, with its own contract record.
