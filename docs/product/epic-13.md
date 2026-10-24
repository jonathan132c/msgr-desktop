## **MSGR-13.1-DESKTOP — Render the responsive four-column desktop workspace**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.3-DESKTOP, MSGR-12.7-DESKTOP |
| Relates To | MSGR-4.1-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
72 px app rail, about 320 px chat list, flexible conversation and about 300 px collapsible details. Rail has Chats, Calls, conditional Stories, theme toggle, Settings and avatar.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* At >=900 px the four regions obey the specified proportions and details toggle; below 900 details becomes a slide-over; below 640 list/conversation stack and Back returns to list without losing selection.
* Rail and details controls use shared tokens and accessible labels; Stories is hidden when disabled, while chat header exposes name/avatar/verified state/timer/call/search and the pinned banner/composer retain their places.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.2-DESKTOP — Browse and start desktop conversations**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.1-DESKTOP |
| Relates To | MSGR-4.5-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Pinned first then newest; unread/@ badges, draft preview, Pinned label, Note to Self, New message and message-request row.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given pinned, unread, mentioned, drafted and self-chat fixtures, list ordering and every named row state match the iOS behavior; newest changes preserve the selected conversation.
* New message opens a keyboard-operable recipient picker and starts an existing/new conversation without duplicate threads or a network search query.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.3-DESKTOP — Search encrypted history on this device**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.2-DESKTOP, MSGR-12.4-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Chat-list and in-chat search are on-device only, over up to 100,000 messages. Search target is <500 ms, proposed and unmeasured.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given seeded encrypted history, chat and in-chat searches find matching results and navigate to the selected message without any query leaving the device; indexes are encrypted at rest.
* A reproducible 100,000-message benchmark records device/build, dataset, timing and artifact against the proposed 500 ms target; disappearing/deleted messages no longer appear.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.4-DESKTOP — Create and organize chat folders**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.2-DESKTOP, MSGR-12.11-DESKTOP |
| Relates To | MSGR-4.5-IOS, MSGR-4.16-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
All, user folders and Unread tabs; Settings > Chat folders creates, renames and drags to reorder. Chat right-click can Move to folder.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given user folders, create/rename/reorder/move operations persist and sync; All and Unread remain fixed and every chat stays reachable in All.
* Right-click/hold on a user tab opens Edit, Reorder and Delete; keyboard focus and Delete menu behavior match desktop interaction without interpreting text entry as a destructive shortcut.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.5-DESKTOP — Delete a chat folder with five-second Undo**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.4-DESKTOP |
| Relates To | MSGR-4.15-IOS, MSGR-4.16-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Delete from Settings or folder tab confirms; chats stay in All; 5 s Undo.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given a user folder, Cancel leaves it intact and Confirm removes only the folder; messages and chats remain in All and selection/focus recover safely.
* Undo before 5 seconds restores name/order/membership and sync state; after expiry it is unavailable. All and Unread cannot be removed through pointer, hold or keyboard paths.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.6-DESKTOP — Accept a private message request**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.2-DESKTOP, MSGR-12.11-DESKTOP |
| Relates To | MSGR-5.7-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Separate requests list; accept before the sender learns anything. Block and report are separate capability slices.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given an unknown sender, their conversation appears in requests and sends no read receipt, typing signal or acceptance metadata before an explicit accept.
* Accept moves the request to normal chats once, persists and syncs the decision, and handles replay/restart without repeated acceptance events.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.7-DESKTOP — Apply desktop conversation actions**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.2-DESKTOP, MSGR-12.11-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Chat right-click: Pin/Unpin, Mark as read, Open in new window and Delete (this device only); mute/folders owned by their dedicated slices.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given a selected chat, pin/unpin and mark-read update ordering/read badges and account sync once; context-menu keyboard activation targets the correct chat.
* Delete confirms and removes local conversation data only, keeps the phone copy intact and does not send an account-wide delete; Open in new window delegates to multi-chat limits.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.8-DESKTOP — Open and manage numbered multi-chat columns**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.2-DESKTOP, MSGR-12.3-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Multi starts with active chat as 1; unopened rows show +N; badge opens the next column, row replaces the active column, already-open chat focuses its existing column. Missing DesktopMultiChat artboard must be exported first.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given Multi on, badge/row clicks and clicks inside columns obey all selection rules; active column has accent line and filled number, no chat appears twice, closing never removes the last column and turning off keeps only active chat.
* At widths below 1600 px limit is 3; at >=1600 it is 4. At limit badges hide and explanatory copy appears; each column remains at least 320 px and a resize handles the 4-to-3 constraint without losing conversation state.
* Column order, open chats and active column restore on launch; inaccessible/unlinked conversations are removed safely and no stale account state survives unlink.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.9-DESKTOP — Navigate the complete desktop workspace with shortcuts**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.8-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Platform shortcut table from the supplied spec: Cmd/Ctrl+K,N,Enter,W,R,F,comma,L; Cmd+Option or Ctrl+Alt+Up/Down; Cmd/Ctrl+1..4; Up in empty composer edits last own message.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Table-driven macOS and Windows/Linux keyboard tests exercise every supplied mapping, active-column focus, selected-chat new column, reply/edit and Lock now; Shift+Enter inserts a newline and Enter sends.
* Shortcuts respect focused inputs, IME composition, dialogs and column limits; right-click alternatives and visible keyboard focus reach chat rows, folders, bubbles, members and attachments.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.10-DESKTOP — Preserve each transcript position during relayout**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.8-DESKTOP |
| Relates To | MSGR-4.11-IOS, MSGR-4.12-IOS, MSGR-4.13-IOS, MSGR-4.14-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Newest-on-send/receive with New messages jump pill when reading older content; stable layout while composer grows, window resizes and messages relayout; same spacing tokens in every column.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given a transcript at bottom, sends/receives reveal newest; when scrolled up a receive preserves the anchored message and shows a jump pill that moves to newest.
* Before/after measurements across composer growth, window resize, image load and multi-chat layout preserve the same visible message anchor and bubble spacing; independently scrolled columns do not affect each other.
* A 10,000-message fixture records chat-open paint against proposed 300 ms and scrolling against 60 fps, with device/build and trace rather than an unmeasured assertion.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-13.11-DESKTOP — Make the desktop workspace keyboard and screen-reader accessible**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.9-DESKTOP, MSGR-12.3-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Every control reachable by Tab with focus ring; menus/dialogs/columns announce; icon labels; typing reads as one phrase; OS text scaling and reduced motion.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Keyboard and accessible-tree proofs traverse all workspace controls, menu/dialog focus traps and numbered columns with meaningful labels; typing is announced as one phrase.
* OS text scaling preserves usable layout and hit targets >=32 px (44 px for touch controls); reduced motion stops shimmer, dots and transitions, and both token themes retain >=4.5:1 text contrast.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.
