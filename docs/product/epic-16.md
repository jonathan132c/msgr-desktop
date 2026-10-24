## **MSGR-16.1-DESKTOP — Sync the phone privacy toggles on desktop**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.2-DESKTOP, MSGR-14.3-DESKTOP, MSGR-12.11-DESKTOP |
| Relates To | MSGR-4.8-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Read receipts, typing indicators, who can see my number and who can find me by number; same rules as phone.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Each toggle persists encrypted, syncs both directions and is enforced by production send/discovery paths; offline/concurrent changes converge without transient disclosure.
* Privacy screen keyboard/screen-reader controls expose current effective state and blocked/request contexts never bypass disabled receipts or typing.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.2-DESKTOP — Lock the app after idle and authenticate through the OS**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.2-DESKTOP, MSGR-12.4-DESKTOP |
| Relates To | MSGR-4.8-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Default idle 5 minutes, configurable N, Lock now, OS password/Touch ID/Windows Hello; no OS password typed into UI. Capability study decides Linux/native support.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Controlled idle time locks every chat/call window at configured N (default 5); Cmd/Ctrl+L locks immediately and all previews, composer state and sensitive content are hidden.
* Only successful native OS authentication unlocks; Cancel/failure/unavailable service stays locked, no credential is captured by renderer, and renderer IPC cannot bypass the lock.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.3-DESKTOP — Apply the proven screen-capture protection policy**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.2-DESKTOP, MSGR-13.8-DESKTOP |
| Relates To | MSGR-4.8-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
On by default for sensitive app windows, including multi-chat and view-once; use platform protected-content flag where effective.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Every sensitive top-level/child window enables the platform-approved protection before showing content, and actual screenshot/recording/history probes demonstrate the recorded guarantee on supported OSs.
* Unsupported OS/compositor capture behavior is surfaced according to the operator-approved feasibility resolution; protection is never claimed by a flag value alone.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.4-DESKTOP — Manage the account username and share its link**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.7-DESKTOP, MSGR-2.1-SERVER |
| Relates To | MSGR-4.9-IOS |
| Design | design/msgr/Username.dc.html |

### **Story**
Settings > Username view/change/copy/reset link and QR follows phone.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Authorized username change follows server contract and refreshes account-synced state; unavailable/invalid names produce the same error behavior as phone.
* Copy link, reset link and QR use the current opaque link; reset invalidates the prior link and copy actions never expose device credentials.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.5-DESKTOP — Choose System, Light or Dark appearance per device**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.3-DESKTOP, MSGR-13.1-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Settings and rail toggle; default Match system; shared token names and values.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Fresh install follows OS theme; explicit Light/Dark and rail toggle persist locally and repaint every window with shared tokens, reacting to OS changes only in System mode.
* Appearance never syncs to phone and no component raw hex overrides bypass shared tokens; fonts scale with OS text size and both themes meet the specified contrast.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.6-DESKTOP — Show private OS-native message notifications**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP, MSGR-16.2-DESKTOP |
| Relates To | MSGR-4.10-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Group by chat; content levels name+message/name/nothing, never text while locked. Reply and Mark as read where supported.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Each content mode produces correct native payloads grouped by chat; locked state removes message text from existing and newly posted notifications and prevents protected replies before unlock.
* Supported OS Reply/Mark as read actions target the correct chat once and respect requests/receipts privacy; unsupported actions are omitted rather than nonfunctional.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.7-DESKTOP — Mute a conversation or notify only for group mentions**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-16.6-DESKTOP, MSGR-12.11-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Mute 1h/8h/1day/7days/always; group mentions-only.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Controlled time tests every duration and forever; muted messages do not alert, expiry restores effective notification behavior and settings persist/sync.
* Mentions-only alerts only valid mentions for that group and combines safely with mute, lock content levels and read state without duplicate alerts.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.8-DESKTOP — Keep the desktop available in the tray or menu bar**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.12-DESKTOP, MSGR-16.6-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Optional start at login, run in tray/menu bar, dock/taskbar unread badge and tray dot when window closed; no push service.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Opting into background presence keeps delivery/calls alive after closing the main window and gives explicit Open/Quit controls; Quit actually stops the process and clears stale badges.
* Unread counts/dot reflect synchronized read state on supported OS surfaces; optional start-at-login is user-controlled, persists and is removable without registering extra background services.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.9-DESKTOP — Show phone backup status without recovery-key authority**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.7-DESKTOP |
| Relates To | MSGR-9.3-IOS, MSGR-9.4-IOS, MSGR-9.5-IOS, MSGR-9.6-IOS, MSGR-9.7-IOS |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Read-only on/off, plan and last backup time. Desktop never creates/uploads/restores backups, holds recovery key or purchases phone media tier.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Settings shows phone-synced backup status, plan and last-success time; missing/stale status is identified without guessing success.
* UI and privileged APIs expose no recovery-key input/export, archive create/upload/restore or backup schedule mutation; fixtures verify MSGR-9.3..9.6 remain phone-only and 9.7 is read-only.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.10-DESKTOP — View and reply to stories on desktop**

| **Field** | **Value** |
| --- | --- |
| Phase | Future |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-14.1-DESKTOP, MSGR-10.4-XREPO |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Phase 1 stories: view, reply and turn off; rail hidden when stories are disabled. Shared story contract originates in discovery.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Given supported shared story messages, desktop renders authorized stories, sends encrypted replies and respects expiry/privacy without uploading plaintext.
* Turning stories off removes the rail entry and content from display; until the shared contract is ready the app does not claim a functional stories implementation.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.11-DESKTOP — Post desktop text and image stories in phase two**

| **Field** | **Value** |
| --- | --- |
| Phase | Future |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-16.10-DESKTOP, MSGR-14.11-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Phase 2 desktop posting, deferred behind story viewing and shared protocol.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Explicit text/image story posts encrypt to the authorized audience, use sanitized attachments and share the common expiry/privacy contract.
* Preview/Cancel and failed/offline sends preserve intended audience and do not publish content unexpectedly; desktop phase-one UI exposes no premature posting action.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.12-DESKTOP — Expose desktop settings navigation and release information**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-13.1-DESKTOP, MSGR-14.15-DESKTOP |
| Design | design/msgr/Desktop.dc.html |

### **Story**
Settings sections: Appearance, Privacy, Username, Disappearing messages, Chat folders, Notifications, Calls, Secure backups, Linked devices, Help and About.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Every listed section is keyboard/screen-reader reachable and links to its owning feature; unimplemented sections display an honest unavailable state without false success actions.
* Help/About shows app version, release notes and open-source licenses including AGPL dependencies; links use the validated external-browser path and contain no account/device secrets.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.13-DESKTOP — Verify signed desktop updates and block incompatible clients**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.1-DESKTOP |

### **Story**
Signed installers for each OS; auto-update validates signatures; release notes; too-old protocol gets explicit update prompt.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* Controlled update fixtures accept only trusted signed metadata/artifacts, reject tampered/wrong-signer/rollback artifacts and preserve the current install on failed download or verification.
* A protocol-incompatible client stops messaging with an actionable update prompt, never silently downgrades; release notes identify the offered version and update operations never expose message/store keys.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.14-DESKTOP — Build and attest cross-platform signed installers**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-16.13-DESKTOP |

### **Story**
macOS, Windows and Linux distribution with native module packaging and platform signing. Signing credentials are external prerequisites; unattended success may not be claimed without artifacts.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* A CI matrix builds platform installers with the native crypto/storage module and records platform/version/digests; signing/notarization checks prove the configured trusted identity and no secret enters artifacts/logs.
* MSGR operator owns attended install/update/uninstall checks on macOS13+, Windows10/11 and Debian/Ubuntu x64; missing certificates, hosts or proof keep release readiness explicitly incomplete rather than skipping.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.15-DESKTOP — Keep diagnostics private with opt-in crash reporting**

| **Field** | **Value** |
| --- | --- |
| Phase | P1 |
| Repo | DESKTOP |
| Issue Type | Story |
| Blocked By | MSGR-12.1-DESKTOP |

### **Story**
No third-party analytics; crash reporting off by default and opt-in, never message content/names/attachments. Logs exclude secrets, SDP, ICE and message text.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* With default settings no analytics/crash request is sent; opt-in and subsequent opt-out take effect for every process and survive restart without automatically uploading old reports.
* Canary fixtures containing names, content, credentials, SDP/ICE and attachments are absent from logs, crash payloads and artifacts across errors; redaction preserves useful event/error identifiers only.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.

## **MSGR-16.16-DESKTOP — Measure desktop startup, multi-chat memory and responsiveness**

| **Field** | **Value** |
| --- | --- |
| Phase | P2 |
| Repo | DESKTOP |
| Issue Type | Spike |
| Blocked By | MSGR-13.10-DESKTOP, MSGR-13.3-DESKTOP, MSGR-14.1-DESKTOP, MSGR-14.11-DESKTOP |

### **Story**
Targets are unmeasured proposals: startup<=1.5s, chat10k<=300ms, 60fps, search100k<=500ms, delivery<=1s, memory<400MB with3 columns/media. Spec also calls memory a hard limit; record this conflict for engineering confirmation.

### **Tasks**
* Implement the stated behavior through the production UI, encrypted state and shared wire contract.
* Add controlled fixtures for the acceptance cases and failures below; retain their proof artifacts.

### **Acceptance Criteria**
* A reproducible mid-range-laptop benchmark records device/OS/build/dataset and raw traces for every supplied target with three media-loaded columns; failures are reported individually and never converted into pass by widening thresholds.
* Engineering confirms proposed versus release-blocking thresholds, explicitly resolving the 400 MB wording; no benchmark is reported measured without artifacts or claimed for untested operating systems.

### **Security invariants**
All affected paths retain end-to-end encryption, encrypted local storage and no plaintext relay/analytics; renderer stays sandboxed with no direct filesystem/network access, native protocol/storage crypto and isolated media decoding. Phone owns registration and recovery keys. Do not log secrets, SDP/ICE, names, attachments or message content.

### **Proof and provenance**
* Source: input/desktop-2026-10-23/original-spec.md; ownership map: input/desktop-2026-10-23/coverage.md.
* Run `npm run check`; the behavior-specific suite must exercise the actual production path with controlled time/network/state, not a duplicate implementation. Retain output and UI/native evidence for the named cases.
* OS/device/signing proofs require the stated native hosts and credentials. MSGR operator owns attended release checks; unavailable evidence remains incomplete and must not be marked passed.
