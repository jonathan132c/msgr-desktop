# Desktop requirement ownership

Original source: desktop-spec.md (preserved exactly). All 41 supplied iOS parity rows are retained by implementation slices or explicit phone-only exclusions.

| Ticket | Owned requirement | Source iOS tickets |
| --- | --- | --- |
| MSGR-12.1-DESKTOP | One Electron app on macOS 13+, Windows 10/11 and Debian/Ubuntu x64; protocol and storage crypto in a native module, outside the renderer. Registration and backup recovery keys belong to the phone. | MSGR-10.1-XREPO |
| MSGR-12.2-DESKTOP | The supplied screen-capture and OS authentication promises need evidence on all three operating systems before implementation claims. Keep product requirements intact; record unavailable capability explicitly. | Desktop-only / cross-cutting |
| MSGR-12.3-DESKTOP | Use Private Messenger UI Desktop and Design system pages. Desktop.dc.html and DesktopLink.dc.html exist locally; DesktopMultiChat, DesktopAddMembers, DesktopCall and the canonical light/dark token export are missing. | MSGR-4.1-IOS |
| MSGR-12.4-DESKTOP | Own Signal stores and device key; all messages, keys and attachments encrypted at rest. Database key in macOS Keychain, Windows DPAPI or Linux Secret Service, never a file. | MSGR-4.3-IOS |
| MSGR-12.5-DESKTOP | Use the existing libsignal contracts, including PQ keys. Rotate signed prekeys every 2 days and refill the one-time pool below 10. | MSGR-4.4-IOS |
| MSGR-12.6-DESKTOP | First run shows Link desktop to phone, three steps and Show a new code. QR payload is msgr://link?address=<provisioning address>&key=<base64url public key>. Phone sends identity, profile key and device credential via existing encrypted relay. | MSGR-7.3-IOS |
| MSGR-12.7-DESKTOP | Sync contacts, groups, conversation list and synced settings after provisioning; address-book contact discovery remains on the phone. | MSGR-2.9-IOS |
| MSGR-12.8-DESKTOP | The phone offers all text history plus the last 45 days of media, or Start fresh; transfer is the default. One-time archive key arrives inside provisioning; older media stays on the phone. | Desktop-only / cross-cutting |
| MSGR-12.9-DESKTOP | Phone removal is immediate. Desktop Settings > Linked devices > Unlink this computer confirms, revokes this device, wipes local state and returns to link screen; device list is otherwise read-only. | MSGR-7.3-IOS |
| MSGR-12.10-DESKTOP | Warn from day 38 in chat-list footer and on launch; relay unlinks after 45 days without use. | Desktop-only / cross-cutting |
| MSGR-12.11-DESKTOP | Sent messages, read state, reactions, edits, deletes, pins, folders, blocks, timers and privacy toggles sync both ways through account-encrypted sync messages. | Desktop-only / cross-cutting |
| MSGR-12.12-DESKTOP | Persistent authenticated WebSocket while running, including tray; desktop has no push service. Read history and compose offline; queued sends show Pending and flush on reconnect. | MSGR-4.7-IOS |
| MSGR-13.1-DESKTOP | 72 px app rail, about 320 px chat list, flexible conversation and about 300 px collapsible details. Rail has Chats, Calls, conditional Stories, theme toggle, Settings and avatar. | MSGR-4.1-IOS |
| MSGR-13.2-DESKTOP | Pinned first then newest; unread/@ badges, draft preview, Pinned label, Note to Self, New message and message-request row. | MSGR-4.5-IOS |
| MSGR-13.3-DESKTOP | Chat-list and in-chat search are on-device only, over up to 100,000 messages. Search target is <500 ms, proposed and unmeasured. | Desktop-only / cross-cutting |
| MSGR-13.4-DESKTOP | All, user folders and Unread tabs; Settings > Chat folders creates, renames and drags to reorder. Chat right-click can Move to folder. | MSGR-4.5-IOS, MSGR-4.16-IOS |
| MSGR-13.5-DESKTOP | Delete from Settings or folder tab confirms; chats stay in All; 5 s Undo. | MSGR-4.15-IOS, MSGR-4.16-IOS |
| MSGR-13.6-DESKTOP | Separate requests list; accept before the sender learns anything. Block and report are separate capability slices. | MSGR-5.7-IOS |
| MSGR-13.7-DESKTOP | Chat right-click: Pin/Unpin, Mark as read, Open in new window and Delete (this device only); mute/folders owned by their dedicated slices. | Desktop-only / cross-cutting |
| MSGR-13.8-DESKTOP | Multi starts with active chat as 1; unopened rows show +N; badge opens the next column, row replaces the active column, already-open chat focuses its existing column. Missing DesktopMultiChat artboard must be exported first. | Desktop-only / cross-cutting |
| MSGR-13.9-DESKTOP | Platform shortcut table from the supplied spec: Cmd/Ctrl+K,N,Enter,W,R,F,comma,L; Cmd+Option or Ctrl+Alt+Up/Down; Cmd/Ctrl+1..4; Up in empty composer edits last own message. | Desktop-only / cross-cutting |
| MSGR-13.10-DESKTOP | Newest-on-send/receive with New messages jump pill when reading older content; stable layout while composer grows, window resizes and messages relayout; same spacing tokens in every column. | MSGR-4.11-IOS, MSGR-4.12-IOS, MSGR-4.13-IOS, MSGR-4.14-IOS |
| MSGR-13.11-DESKTOP | Every control reachable by Tab with focus ring; menus/dialogs/columns announce; icon labels; typing reads as one phrase; OS text scaling and reduced motion. | Desktop-only / cross-cutting |
| MSGR-14.1-DESKTOP | Encrypted 1:1 and group text using the shared Signal wire contracts, with per-chat drafts that sync to the phone. | MSGR-4.6-IOS |
| MSGR-14.2-DESKTOP | Delivery/read state follows iOS contracts and synced privacy toggles. | MSGR-4.6-IOS |
| MSGR-14.3-DESKTOP | Typing indicator follows phone behavior, shimmer/bouncing dots and reduced motion. | MSGR-4.17-IOS |
| MSGR-14.4-DESKTOP | Quoted replies from right-click, hover action, trackpad swipe or keyboard. | MSGR-4.6-IOS |
| MSGR-14.5-DESKTOP | Right-click and hover bubble actions expose six-emoji reactions plus full picker. | MSGR-5.7-IOS |
| MSGR-14.6-DESKTOP | Own-message edit from context/hover and Up in empty composer. | MSGR-5.7-IOS |
| MSGR-14.7-DESKTOP | Delete for me follows the phone behavior and encrypted own-account deletion sync; peers retain their copies. Conversation deletion remains separately device-local. | MSGR-5.7-IOS |
| MSGR-14.8-DESKTOP | Pin controls and pinned banner follow synced account state. | MSGR-5.7-IOS |
| MSGR-14.9-DESKTOP | Per-chat timer from header and default for new chats; timer-change system rows; deletion while running and on launch clears search and notifications. | MSGR-5.3-IOS |
| MSGR-14.10-DESKTOP | Picker, drag/drop and pasted images through encrypted attachment store; explicit user action is required to save. | MSGR-5.5-IOS |
| MSGR-14.11-DESKTOP | Strip EXIF/location before sending; inline thumbnails; scroll/pinch zoom, arrow navigation and Esc close. | MSGR-5.9-IOS |
| MSGR-14.12-DESKTOP | GIFs play inline and loop, pausing when their window is hidden. | MSGR-5.15-IOS |
| MSGR-14.13-DESKTOP | Record using selected computer microphone and play with speed control. | MSGR-5.5-IOS |
| MSGR-14.14-DESKTOP | Open once, protected display, never unencrypted on disk; platform guarantees must be supported by the capability study. | MSGR-5.5-IOS |
| MSGR-14.15-DESKTOP | Clickable links follow iOS link behavior and use an explicitly validated privileged capability. | MSGR-5.11-IOS |
| MSGR-14.16-DESKTOP | Preview generation runs only on the sending device, matching iOS behavior. | MSGR-5.13-IOS |
| MSGR-15.1-DESKTOP | Profile name then username then contact name, never Unknown when a value exists; edit name/about/picture with a file picker and show pictures everywhere. | MSGR-2.9-IOS, MSGR-2.12-IOS, MSGR-2.15-IOS |
| MSGR-15.2-DESKTOP | Show 12 groups of 5 digits and QR; phone may scan desktop QR, no desktop camera required. Changed identity blocks sending for previously verified contacts until accepted. | MSGR-2.7-IOS |
| MSGR-15.3-DESKTOP | Create and info/details panel follow encrypted group protocol and existing permissions. | MSGR-6.3-IOS |
| MSGR-15.4-DESKTOP | Members list, admin permissions and leave group in the right details panel. | MSGR-6.3-IOS |
| MSGR-15.5-DESKTOP | Manage group invite links and approval according to the existing encrypted group contract. | MSGR-6.3-IOS |
| MSGR-15.6-DESKTOP | DesktopAddMembers dialog: Recent chats/Contacts, one selection across tabs, existing members disabled, confirm and You added system row; missing artboard must be exported. | MSGR-6.5-IOS |
| MSGR-15.7-DESKTOP | Details/chat menu/request controls block/unblock with synced privacy state. | MSGR-5.7-IOS |
| MSGR-15.8-DESKTOP | Report behavior follows the iOS contract, preserving what the unknown sender is allowed to learn. | MSGR-5.7-IOS |
| MSGR-15.9-DESKTOP | 1:1 voice through shared encrypted signaling/relay rules; computer mic/speakers and Always relay calls honored; phone may be offline. | MSGR-8.3-IOS |
| MSGR-15.10-DESKTOP | Video with camera picker and draggable self view. | MSGR-8.4-IOS |
| MSGR-15.11-DESKTOP | Separate call window with mute, camera, screen share, raise hand and leave; main-window return banner; missing DesktopCall artboard exported first. | MSGR-8.6-IOS |
| MSGR-15.12-DESKTOP | Desktop-only screen sharing uses contextual OS permission and the call-window controls. | Desktop-only / cross-cutting |
| MSGR-15.13-DESKTOP | No push wake; OS call notification offers Answer/Decline while window/tray process is running. | MSGR-8.5-IOS |
| MSGR-15.14-DESKTOP | Settings > Calls device pickers; permissions asked in context. | Desktop-only / cross-cutting |
| MSGR-15.15-DESKTOP | Calls in rail, missed calls as system rows, once per call. | MSGR-8.8-IOS |
| MSGR-15.16-DESKTOP | DesktopCall group layout ships when group calls do; remains deferred behind MSGR-10.4-XREPO discovery. | Desktop-only / cross-cutting |
| MSGR-16.1-DESKTOP | Read receipts, typing indicators, who can see my number and who can find me by number; same rules as phone. | MSGR-4.8-IOS |
| MSGR-16.2-DESKTOP | Default idle 5 minutes, configurable N, Lock now, OS password/Touch ID/Windows Hello; no OS password typed into UI. Capability study decides Linux/native support. | MSGR-4.8-IOS |
| MSGR-16.3-DESKTOP | On by default for sensitive app windows, including multi-chat and view-once; use platform protected-content flag where effective. | MSGR-4.8-IOS |
| MSGR-16.4-DESKTOP | Settings > Username view/change/copy/reset link and QR follows phone. | MSGR-4.9-IOS |
| MSGR-16.5-DESKTOP | Settings and rail toggle; default Match system; shared token names and values. | Desktop-only / cross-cutting |
| MSGR-16.6-DESKTOP | Group by chat; content levels name+message/name/nothing, never text while locked. Reply and Mark as read where supported. | MSGR-4.10-IOS |
| MSGR-16.7-DESKTOP | Mute 1h/8h/1day/7days/always; group mentions-only. | Desktop-only / cross-cutting |
| MSGR-16.8-DESKTOP | Optional start at login, run in tray/menu bar, dock/taskbar unread badge and tray dot when window closed; no push service. | Desktop-only / cross-cutting |
| MSGR-16.9-DESKTOP | Read-only on/off, plan and last backup time. Desktop never creates/uploads/restores backups, holds recovery key or purchases phone media tier. | MSGR-9.3-IOS, MSGR-9.4-IOS, MSGR-9.5-IOS, MSGR-9.6-IOS, MSGR-9.7-IOS |
| MSGR-16.10-DESKTOP | Phase 1 stories: view, reply and turn off; rail hidden when stories are disabled. Shared story contract originates in discovery. | Desktop-only / cross-cutting |
| MSGR-16.11-DESKTOP | Phase 2 desktop posting, deferred behind story viewing and shared protocol. | Desktop-only / cross-cutting |
| MSGR-16.12-DESKTOP | Settings sections: Appearance, Privacy, Username, Disappearing messages, Chat folders, Notifications, Calls, Secure backups, Linked devices, Help and About. | Desktop-only / cross-cutting |
| MSGR-16.13-DESKTOP | Signed installers for each OS; auto-update validates signatures; release notes; too-old protocol gets explicit update prompt. | Desktop-only / cross-cutting |
| MSGR-16.14-DESKTOP | macOS, Windows and Linux distribution with native module packaging and platform signing. Signing credentials are external prerequisites; unattended success may not be claimed without artifacts. | Desktop-only / cross-cutting |
| MSGR-16.15-DESKTOP | No third-party analytics; crash reporting off by default and opt-in, never message content/names/attachments. Logs exclude secrets, SDP, ICE and message text. | Desktop-only / cross-cutting |
| MSGR-16.16-DESKTOP | Targets are unmeasured proposals: startup<=1.5s, chat10k<=300ms, 60fps, search100k<=500ms, delivery<=1s, memory<400MB with3 columns/media. Spec also calls memory a hard limit; record this conflict for engineering confirmation. | Desktop-only / cross-cutting |
| MSGR-21.3-DESKTOP | Message send and receive motion (MessageMotion.dc.html): a taken send lifts out of the composer (send-in), a new incoming row rises in (recv-in) after the typing row leaves (typing-out), the row opens (row-grow), bursts 70 ms apart; only arrivals at the bottom of the live active transcript animate (never a load, navigation, hand-back, hidden page or scrolled-up reader, never a preview column); reduced motion is a 150 ms fade. Refused sends add no arrival; hand-back clears interrupted entrances so they cannot replay. | MSGR-21.1-ANDROID, MSGR-21.2-IOS (siblings) |

Phone-only exclusions: MSGR-4.2-IOS registration/PIN; MSGR-7.3-IOS linking another device (desktop receiving side is 12.6); MSGR-9.3-IOS recovery key, 9.4 backup creation/upload, 9.5 paid-media backup and 9.6 restore. MSGR-2.9-IOS contact discovery remains on phone with synced matches, while profile/name behavior is owned by 15.1. MSGR-9.7-IOS is read-only desktop status. The 41-row supplied parity table is the authoritative supplied snapshot; review-nit fast follows are excluded.

Missing design inputs are explicit work under 12.3; Desktop/Link references do not assert those missing artboards exist. Performance targets remain proposals pending 16.16. Desktop tickets deliberately lack desktop-ready until onboarding review is complete. Existing MSGR tickets are preserved byte-for-byte in the combined import.
