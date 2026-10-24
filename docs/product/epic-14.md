## **MSGR-14.1-DESKTOP — Send and receive encrypted desktop messages**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.12-DESKTOP, MSGR-13.2-DESKTOP, MSGR-12.11-DESKTOP |
| Relates To | MSGR-4.6-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Encrypted 1:1 and group text using the shared Signal wire contracts, with per-chat drafts that sync to the phone.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given linked desktop/phone/group fixtures, sends and receives decrypt only on authorized devices, persist encrypted and render once; the relay holds no plaintext or decrypting key.
* Per-chat drafts survive restart and account sync; Enter sends and Shift+Enter adds a line without losing IME input. Online delivery is measured against proposed <=1 s with timestamps and controlled network evidence.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.2-DESKTOP — Sync delivery and read receipts**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-4.6-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Delivery/read state follows iOS contracts and synced privacy toggles.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Delivered/read events update the matching message once under duplicate/out-of-order delivery; reading another column does not mark unseen transcripts read.
* With read receipts off, a peer and captured relay traffic receive no read signal; re-enable/offline sync converges without leaking prior protected reads.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.3-DESKTOP — Show privacy-aware typing shimmer and dots**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-4.17-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Typing indicator follows phone behavior, shimmer/bouncing dots and reduced motion.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given controlled typing start/expiry/stop and reconnect events, only the active chat recipients see the correct indicator; expiry advances time through the production expiry path.
* With typing disabled no signal leaves the device; reduced motion stops animation and screen readers announce one phrase.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.4-DESKTOP — Reply to a quoted message**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-4.6-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Quoted replies from right-click, hover action, trackpad swipe or keyboard.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Each interaction quotes the intended message in composer, supports Cancel and sends the protocol-valid reference; clicking a received quote locates its original when available.
* Deleted/disappeared/view-once originals do not reappear through quote snapshots or plaintext caches; group attribution matches the sender.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.5-DESKTOP — React with the six-emoji row and picker**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-5.7-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Right-click and hover bubble actions expose six-emoji reactions plus full picker.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Add/change/remove reactions update the correct message across desktop and phone, persist encrypted and converge under duplicate or out-of-order sync.
* The picker is keyboard accessible and stale/deleted message targets cannot gain reactions; privacy rules for pending requests remain enforced.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.6-DESKTOP — Edit an own message within 24 hours**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-5.7-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Own-message edit from context/hover and Up in empty composer.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given controlled time, an own message can be edited before 24 h and is refused at/after 24 h; someone else's message cannot be edited through UI or forged IPC.
* Edits sync and render once with retained reply/message identity; Cancel and offline retry do not duplicate sends or expose old plaintext in logs.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.7-DESKTOP — Delete a message for me**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-5.7-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Delete for me follows the phone behavior and encrypted own-account deletion sync; peers retain their copies. Conversation deletion remains separately device-local.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Confirmed Delete for me removes the selected message, search entry, quote cache and notification and syncs the deletion to own linked devices, without deleting another message or the peer copy.
* Restart/replayed delivery cannot resurrect a locally deleted message; context-menu Cancel leaves it intact.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.8-DESKTOP — Pin up to three messages in each chat**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-5.7-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Pin controls and pinned banner follow synced account state.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Pin/unpin syncs across linked devices and updates the header banner; a fourth pin is refused or requires explicit replacement without silently losing an existing pin.
* Banner selection navigates to the correct message and deletion/expiry removes stale pins without revealing deleted content.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.9-DESKTOP — Expire disappearing messages and their secondary copies**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-5.3-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Per-chat timer from header and default for new chats; timer-change system rows; deletion while running and on launch clears search and notifications.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Controlled time through the production expiry scheduler removes expired messages, attachments, search entries, quotes and notifications while running and before display on next launch.
* Changing chat/default timer syncs and emits one timer-change system row; a new chat inherits the default and out-of-order changes converge without extending expired content.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.10-DESKTOP — Transfer encrypted attachments up to 100 MiB**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-5.5-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Picker, drag/drop and pasted images through encrypted attachment store; explicit user action is required to save.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Each input path sends/receives authenticated encrypted attachments up to 100 MiB, rejects larger files cleanly and removes interrupted plaintext temporary artifacts.
* Explicit Save writes only the selected user-chosen file; receive/playback never saves unencrypted media automatically. Controlled failed transport retry reissues encrypted transport, not merely local decryption.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.11-DESKTOP — Strip image metadata and open the zoomable viewer**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.10-DESKTOP |
| Relates To | MSGR-5.9-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Strip EXIF/location before sending; inline thumbnails; scroll/pinch zoom, arrow navigation and Esc close.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* A fixture containing GPS/EXIF is sanitized before encryption/upload and the received file contains neither; thumbnails and dimensions do not expose original metadata.
* Viewer supports scroll/pinch zoom, previous/next via arrows and Esc/focus return; hidden/locked/unlinked windows reveal no protected image.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.12-DESKTOP — Send and play inline GIF attachments**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.10-DESKTOP |
| Relates To | MSGR-5.15-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
GIFs play inline and loop, pausing when their window is hidden.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Picker/drop/paste of valid GIFs produces encrypted attachments that play inline and loop; invalid/malicious media is handled in the isolated decoder.
* Hidden windows pause playback and resume safely; reduced motion follows the accessibility policy without unintended autoplay.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.13-DESKTOP — Record and play encrypted voice notes**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.10-DESKTOP |
| Relates To | MSGR-5.5-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Record using selected computer microphone and play with speed control.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Permission is requested in context and denial leaves recording off; start/stop/cancel use the chosen mic and persist/upload encrypted audio without plaintext temporary files.
* Received voice notes support playback/speed controls and keyboard interaction; lock/unlink stops recording/playback and removes protected resources.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.14-DESKTOP — Open view-once media in a protected viewer**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.10-DESKTOP, MSGR-12.2-DESKTOP |
| Relates To | MSGR-5.5-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Open once, protected display, never unencrypted on disk; platform guarantees must be supported by the capability study.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* An authenticated view-once item transitions atomically to consumed on first open, cannot be reopened after close/restart/race, and leaves no unencrypted disk/cache/thumbnail copy.
* The viewer uses the proven platform protection path and refuses unsupported protection according to the operator-approved capability resolution; lock/unlink immediately clears it.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.15-DESKTOP — Open message links in the default browser**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP |
| Relates To | MSGR-5.11-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Clickable links follow iOS link behavior and use an explicitly validated privileged capability.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Only user-activated allowed web links reach the OS default browser; javascript/file/custom hostile URLs and forged renderer IPC cannot navigate the app or launch arbitrary commands.
* Keyboard activation and visible focus work, malformed links remain harmless text and no automatic link-open occurs on receive.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-14.16-DESKTOP — Build private link previews on the sending desktop**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.15-DESKTOP |
| Relates To | MSGR-5.13-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Preview generation runs only on the sending device, matching iOS behavior.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given a drafted web link, the sender builds/sanitizes a preview through an isolated validated fetch; the relay and receiving device never fetch the URL to generate it.
* Private/local addresses, redirects to private networks, hostile content and timeouts are refused safely; optional preview failures do not block plain-text send or leak message text in logs.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.
