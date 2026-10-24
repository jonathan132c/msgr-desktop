## **MSGR-15.1-DESKTOP — Resolve and edit encrypted private profiles**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.7-DESKTOP, MSGR-14.10-DESKTOP |
| Relates To | MSGR-2.9-IOS, MSGR-2.12-IOS, MSGR-2.15-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Profile name then username then contact name, never Unknown when a value exists; edit name/about/picture with a file picker and show pictures everywhere.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Table-driven profile/username/contact fixtures produce the specified fallback in chat list, header, details, members and call UI; contact discovery uses only phone-synced matches.
* Name/about/picture edits persist encrypted and sync, with file validation and metadata stripping; lists/headers/details refresh consistently without leaking private profile data to the relay.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.2-DESKTOP — Compare and verify a contact safety number**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.4-DESKTOP, MSGR-14.1-DESKTOP |
| Relates To | MSGR-2.7-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Show 12 groups of 5 digits and QR; phone may scan desktop QR, no desktop camera required. Changed identity blocks sending for previously verified contacts until accepted.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Known protocol fixtures render exactly 60 digits in 12 groups and a matching QR; Mark as verified persists and syncs the intended identity without camera access.
* When a previously verified identity changes, all send entry points hold messages pending explicit acceptance and show a warning; accepting the correct identity unblocks without silently trusting a different key.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.3-DESKTOP — Create a group and edit its information**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP, MSGR-15.1-DESKTOP |
| Relates To | MSGR-6.3-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Create and info/details panel follow encrypted group protocol and existing permissions.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Create with selected members yields one authenticated encrypted group and details panel; duplicate/offline retry does not create a second group.
* Authorized name/avatar/info edits sync to members and unauthorized requests fail at the privileged/protocol boundary, not only by hidden buttons.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.4-DESKTOP — Enforce group member and administrator actions**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.3-DESKTOP |
| Relates To | MSGR-6.3-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Members list, admin permissions and leave group in the right details panel.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Admin-only member/permission actions are reflected consistently and rejected for a non-admin even through forged IPC; permission changes sync with signed group state.
* Leave group confirms, cancels safely, stops subsequent group sends and updates local/phone state without exposing prior private member data.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.5-DESKTOP — Join groups through approval-aware invite links**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.3-DESKTOP, MSGR-15.4-DESKTOP |
| Relates To | MSGR-6.3-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Manage group invite links and approval according to the existing encrypted group contract.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Authorized admins create/reset/disable invite links; old/disabled links fail and joining honors approval before exposing group content.
* Approve/refuse/replay scenarios converge once across linked devices; unauthorized changes cannot bypass permission checks.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.6-DESKTOP — Add group members from recent chats or synced contacts**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.4-DESKTOP, MSGR-12.3-DESKTOP |
| Relates To | MSGR-6.5-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
DesktopAddMembers dialog: Recent chats/Contacts, one selection across tabs, existing members disabled, confirm and You added system row; missing artboard must be exported.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Tab switches preserve one selected set, existing members remain disabled, Cancel changes nothing and Confirm adds each allowed new member once with "You added …" system text.
* When caller lacks add permission the action is hidden and forged requests are refused; permission revocation while dialog is open cannot add members.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.7-DESKTOP — Block or unblock a person without request leakage**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.6-DESKTOP, MSGR-12.11-DESKTOP |
| Relates To | MSGR-5.7-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Details/chat menu/request controls block/unblock with synced privacy state.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Blocking stops unauthorized message/call/typing/receipt disclosure and syncs to phone; it works on a pending request without acknowledging it to the sender.
* Unblock requires an explicit user action and restores allowed future delivery without resurrecting rejected request content or duplicating system events.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.8-DESKTOP — Report a message request with explicit consent**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.6-DESKTOP |
| Relates To | MSGR-5.7-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Report behavior follows the iOS contract, preserving what the unknown sender is allowed to learn.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Report presents the same disclosed payload and consent as iOS, Cancel sends nothing, Confirm creates one report through the existing contract and never silently uploads extra history.
* Duplicate retry is safe and receipt/typing/acceptance metadata remains hidden from the reported request sender.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.9-DESKTOP — Place independent encrypted desktop voice calls**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.12-DESKTOP, MSGR-12.4-DESKTOP, MSGR-8.1-SERVER |
| Relates To | MSGR-8.3-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
1:1 voice through shared encrypted signaling/relay rules; computer mic/speakers and Always relay calls honored; phone may be offline.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* With phone offline and desktop linked, two controlled peers establish encrypted voice with the computer mic/speakers and end cleanly; signaling contains no plaintext message or secret logging.
* Always relay restricts the media path to relay as specified; denied microphone permission, unavailable TURN, reconnect and unlink yield explicit recoverable call states without unencrypted fallback.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.10-DESKTOP — Enable video controls and camera selection**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.9-DESKTOP |
| Relates To | MSGR-8.4-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Video with camera picker and draggable self view.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Camera permission is asked in context; selected camera and toggle affect only this call, a denied/unavailable camera leaves voice usable and self view is draggable without hiding controls.
* Video follows the existing encrypted media/relay policy; switching camera, locking or unlinking stops the correct capture tracks without leaking frames.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.11-DESKTOP — Manage a call in its own desktop window**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.9-DESKTOP, MSGR-12.3-DESKTOP |
| Relates To | MSGR-8.6-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Separate call window with mute, camera, screen share, raise hand and leave; main-window return banner; missing DesktopCall artboard exported first.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* A call opens one separate OS window; minimize/close/return-banner behavior preserves or ends the call explicitly and main-window navigation never duplicates call state.
* Mute/camera/raise-hand/leave operate on the active call with accessible labels and synced signaling; screen share delegates to its separately tested permission flow.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.12-DESKTOP — Share a selected screen during a call**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.11-DESKTOP, MSGR-12.2-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Desktop-only screen sharing uses contextual OS permission and the call-window controls.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Explicit source selection starts encrypted screen share only for the chosen display/window; Cancel/denial starts no capture and capture is visibly stoppable.
* Lock, unlink, end call and source disappearance stop sharing and release resources; protected content follows the feasibility-approved policy without disabling privacy protection silently.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.13-DESKTOP — Answer incoming calls while running or in the tray**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.11-DESKTOP |
| Relates To | MSGR-8.5-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
No push wake; OS call notification offers Answer/Decline while window/tray process is running.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Running/window-hidden/tray fixtures ring once and offer functional Answer/Decline; answering opens the existing call window and declining signals once.
* With app exited there is no claim of ringing/push wake; duplicate invites, expired calls and locked notification previews cannot reveal protected content.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.14-DESKTOP — Choose the microphone, speaker and camera for calls**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.10-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Settings > Calls device pickers; permissions asked in context.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Device pickers enumerate permitted devices, use the chosen mic/speaker/camera for a call and persist per-device preference; unplugging selects a safe explicit fallback.
* Permission denial or device disappearance is announced accessibly and never activates a different capture device without the approved user-visible policy.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.15-DESKTOP — Record call history exactly once**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.13-DESKTOP, MSGR-13.2-DESKTOP |
| Relates To | MSGR-8.8-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Calls in rail, missed calls as system rows, once per call.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Completed/declined/missed fixtures yield one history entry per call and one missed-call system row; duplicated invites, restart and multi-device sync do not duplicate records.
* History opens the correct conversation/call detail and stays encrypted; disappearing/local deletion and unlink clear associated secondary state as required.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-15.16-DESKTOP — Deliver the desktop group-call layout when the shared contract is ready**

| **Field** | **Value** |
| --- | --- |
| Phase | Future |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-15.11-DESKTOP, MSGR-10.4-XREPO |
| Design | design/msgr/Desktop.dc.html |

### **Story**
DesktopCall group layout ships when group calls do; remains deferred behind MSGR-10.4-XREPO discovery.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* After the shared group-call protocol is accepted, participant grid, active speaker, controls and join/leave events match the exported DesktopCall reference and encrypted signaling.
* Before the shared contract and artboard exist, the UI does not present a functional group-call control; independent voice/video requirements remain available.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.
