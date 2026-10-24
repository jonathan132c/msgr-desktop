## **MSGR-12.1-DESKTOP — Record the Electron architecture and enforce the process boundary**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Relates To | MSGR-10.1-XREPO |

### **Story**
One Electron app on macOS 13+, Windows 10/11 and Debian/Ubuntu x64; protocol and storage crypto in a native module, outside the renderer. Registration and backup recovery keys belong to the phone.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given an application launch, renderer sandbox and context isolation are enabled, Node integration is disabled, arbitrary navigation/new windows are denied, and renderer file/network access is unavailable; hostile renderer probes cannot reach privileged operations.
* Given a reviewed privileged request, only an explicitly typed, validated IPC capability reaches the native protocol/storage boundary; unknown requests fail closed and no protocol keys reach the UI process.
* The MSGR-10.1-XREPO decision output records Electron as chosen, Tauri/native alternatives, OS floors, AGPL implications, native module boundary and the unresolved 400 MB budget; no standalone registration or recovery-key API is exposed.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.2-DESKTOP — Prove cross-platform protected-content and unlock feasibility**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Spike |
| Blocked By | MSGR-12.1-DESKTOP |

### **Story**
The supplied screen-capture and OS authentication promises need evidence on all three operating systems before implementation claims. Keep product requirements intact; record unavailable capability explicitly.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Controlled native probes on macOS 13+, Windows 10/11 and Debian/Ubuntu x64 record whether screenshots, screen recording/history and view-once windows are protected, including documented bypasses; unsupported platforms are not reported protected.
* OS password, Touch ID, Windows Hello and Linux authentication/Secret Service paths are probed without collecting OS passwords in the renderer; unavailable credentials/services fail closed.
* A capability matrix and proposed resolution are attached for operator review; release proof ownership is recorded as the MSGR operator for attended OS/device checks, with host requirements and exact probe commands.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.3-DESKTOP — Export the shared desktop design system and missing artboards**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Relates To | MSGR-4.1-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Use Private Messenger UI Desktop and Design system pages. Desktop.dc.html and DesktopLink.dc.html exist locally; DesktopMultiChat, DesktopAddMembers, DesktopCall and the canonical light/dark token export are missing.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* A versioned importable token artifact preserves the canvas token names and all 24 color values in both modes, the three font families, radii 12/14/16/18/22/28 and spacing 4..24 in steps of 4; no values are guessed from screenshots.
* Exported DesktopMultiChat, DesktopAddMembers and DesktopCall artboards and their provenance are recorded alongside the existing Desktop and DesktopLink exports; missing exports remain named prerequisites.
* Automated validation checks token references, text contrast >=4.5:1 in both themes and desktop/touch hit-target minima of 32/44 px; the same artifact is consumable by desktop and mobile.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.4-DESKTOP — Persist device state in an encrypted native store**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.1-DESKTOP |
| Relates To | MSGR-4.3-IOS |

### **Story**
Own Signal stores and device key; all messages, keys and attachments encrypted at rest. Database key in macOS Keychain, Windows DPAPI or Linux Secret Service, never a file.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given a linked-device fixture, restart restores its protocol/session/profile state from encrypted storage; scanning database, journals, attachment files and crash paths does not reveal fixture plaintext or key material.
* Given a missing, locked or unavailable OS secret store, opening the database fails closed with a recoverable state; no plaintext or file-key fallback is created.
* Given an unlinked installation, no recovery key is accepted or persisted and no primary-device registration endpoint is called.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.5-DESKTOP — Publish and rotate linked-device prekeys**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.4-DESKTOP |
| Relates To | MSGR-4.4-IOS |

### **Story**
Use the existing libsignal contracts, including PQ keys. Rotate signed prekeys every 2 days and refill the one-time pool below 10.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given controlled time crossing 48 hours, the signed prekey rotates and is published through the authenticated device API; an interrupted publication retries without losing existing valid sessions.
* Given pool counts 10 and 9, refill occurs only below 10, generates protocol-valid one-time and PQ keys, and persists the matching private keys encrypted before publication.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.6-DESKTOP — Link the desktop through the phone QR provisioning contract**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.4-DESKTOP, MSGR-7.1-SERVER, MSGR-7.3-IOS |
| Relates To | MSGR-7.3-IOS |
| Design | design/msgr/DesktopLink.dc.html |

### **Story**
First run shows Link desktop to phone, three steps and Show a new code. QR payload is msgr://link?address=<provisioning address>&key=<base64url public key>. Phone sends identity, profile key and device credential via existing encrypted relay.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given an unlinked desktop, a fresh QR uses the specified URI and real ephemeral provisioning state; Show a new code invalidates the old code and no secret or credential is typed on the computer.
* Given an authentic MSGR-7.3-IOS envelope relayed by MSGR-7.1-SERVER, native decryption persists the linked identity/profile key/device credential encrypted and transitions to initial sync; tampered, expired and replayed envelopes cannot link.
* Given an account at the 5-device limit, linking is refused with "This account already has 5 linked devices" and no partially linked store remains.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.7-DESKTOP — Apply the initial linked-device state sync**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.6-DESKTOP |
| Relates To | MSGR-2.9-IOS |

### **Story**
Sync contacts, groups, conversation list and synced settings after provisioning; address-book contact discovery remains on the phone.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given successful provisioning, the desktop applies contacts, groups, conversation list and settings from authenticated encrypted sync messages without sending plaintext to the relay.
* Given interrupted/replayed/out-of-order sync, retry converges without duplicate contacts or conversations; contact matching uses phone-synced discovery results and does not upload a desktop address book.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.8-DESKTOP — Import phone-approved encrypted history at link time**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.7-DESKTOP |

### **Story**
The phone offers all text history plus the last 45 days of media, or Start fresh; transfer is the default. One-time archive key arrives inside provisioning; older media stays on the phone.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given phone consent for transfer, all text and media dated within the last 45 days import from an end-to-end encrypted archive; older media remains unavailable locally and no archive plaintext reaches relay or temporary disk.
* Given Start fresh, rejection, interruption or a corrupt archive, no unapproved history imports; authenticated retry resumes safely without duplicate messages, and the one-time archive key is disposed after use.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.9-DESKTOP — Wipe the desktop when either side unlinks it**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.6-DESKTOP |
| Relates To | MSGR-7.3-IOS |
| Design | design/msgr/DesktopLink.dc.html |

### **Story**
Phone removal is immediate. Desktop Settings > Linked devices > Unlink this computer confirms, revokes this device, wipes local state and returns to link screen; device list is otherwise read-only.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given phone revocation while running, every chat/call window closes its account state, database keys and encrypted local store are removed, and the desktop returns to linking without an authenticated reconnect.
* Given desktop Unlink this computer, Cancel preserves the link and Confirm produces the same wipe; restart after an interrupted wipe completes it before revealing history.
* The settings list cannot link another device; network-unavailable unlink never restores local credentials and records any remaining remote revocation work without holding plaintext.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.10-DESKTOP — Warn before the relay idle-unlinks this desktop**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.9-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Warn from day 38 in chat-list footer and on launch; relay unlinks after 45 days without use.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given controlled last-use timestamps, no early warning is shown before day 38; day 38 through expiry shows the warning in footer and launch UI.
* Given relay expiry at 45 days, desktop enters the same wipe-and-relink flow as revocation; clock changes or reconnects cannot fabricate renewed authorization.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.11-DESKTOP — Converge encrypted account sync changes across devices**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.7-DESKTOP |

### **Story**
Sent messages, read state, reactions, edits, deletes, pins, folders, blocks, timers and privacy toggles sync both ways through account-encrypted sync messages.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* A table-driven phone/desktop fixture exercises each named state type in both directions, including replay, concurrent edits, offline catch-up and duplicate delivery, and converges without duplicate visible events.
* Appearance is excluded from account sync and remains per-device; local-only conversation deletion is not promoted into an account-wide delete; plaintext state never enters relay storage or logs.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-12.12-DESKTOP — Reconnect delivery and flush the offline outbox**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.6-DESKTOP, MSGR-12.5-DESKTOP |
| Relates To | MSGR-4.7-IOS |

### **Story**
Persistent authenticated WebSocket while running, including tray; desktop has no push service. Read history and compose offline; queued sends show Pending and flush on reconnect.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given loss and restoration of connectivity, authenticated reconnect resumes mailbox acknowledgements and idempotently flushes queued ciphertext; pending messages stay visible and duplicate server delivery creates one message.
* Given an offline restart, encrypted history and drafts remain readable after local unlock; no APNs/FCM dependency or plaintext network fallback is introduced.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.
