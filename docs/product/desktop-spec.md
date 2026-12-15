Messenger Desktop App Spec
Oct 23, 2026 · @Someone
Overview
The desktop app is a linked device for macOS, Windows and Linux that gives a phone user every iOS messaging feature on a big screen, except the few that only make sense on the phone that owns the account. It never registers an account of its own: the phone links it by QR code (MSGR-7.3-IOS's contract) and it then sends and receives as one more device on that account.
Goals
• Parity: every user-facing iOS capability on the MSGR board is either available on desktop or listed as a deliberate omission with a reason (see iOS parity).
• Same guarantees: end-to-end encryption, sealed delivery, encrypted local store, no plaintext on the relay, no third-party analytics.
• Built for a keyboard and a large window: multi-chat windows, right-click menus that mirror press-and-hold, full keyboard navigation.
• One design system with the phone and tablet: same tokens, light and dark mode.
Non-goals
• Standalone desktop registration (no phone).
• A web client in a browser tab.
• Creating, restoring or holding the backup recovery key.
Design reference: the Desktop and Design system pages of the Private Messenger UI canvas. Source of iOS scope: the MSGR board spec, iOS tickets as of today.
Platforms, linking and device lifecycle
Desktop ships on three operating systems and lives or dies with its link to the phone.
Area
Requirement
Operating systems
macOS 13+, Windows 10 and 11, Linux (Debian/Ubuntu x64 first). One Electron app for all three, recorded in the MSGR-10.1-XREPO ADR.
Distribution
Signed installers per OS, auto-update with signature check, release notes in the app.
First run
Shows Link desktop to phone (DesktopLink artboard): a QR of msgr://link?address=<provisioning address>&key=<base64url public key>, the three steps, "Show a new code".
Provisioning
The phone scans and sends the provisioning envelope (MSGR-7.3-IOS contract, MSGR-7.1-SERVER relay). Desktop receives identity, profile key and its device credential; nothing is typed on the computer.
Initial sync
Contacts, groups, conversation list and synced settings. If the user agrees on the phone, all text history plus the last 45 days of media, in an end-to-end encrypted archive. Older media stays on the phone.
Device cap
Counts toward the 5-device limit; refused cleanly with "This account already has 5 linked devices".
Idle unlink
After 45 days without use the relay unlinks it. Desktop warns from day 38 in the chat list footer and on launch.
Unlink from phone
Linked devices on the phone removes it at once: desktop wipes its local store and returns to the link screen.
Unlink from desktop
Settings > Linked devices > Unlink this computer, with confirm; same wipe.
Multi-device sync
Sent messages, read state, reactions, edits, deletes, pins, folders, blocks, timers and privacy toggles sync to and from the phone through the account's own encrypted sync messages.
iOS parity
All 41 user-facing iOS tickets on the board are covered: 35 carry over as-is or adapted, 6 are phone-only by design. Review-nit fast follows are left out because they change no behavior.
iOS ticket
Capability
Desktop
Desktop behavior
MSGR-4.1-IOS
Four-tab shell over design tokens
Adapted
App rail: Chats, Calls, Stories, theme toggle, Settings
MSGR-4.2-IOS
Registration and registration-lock PIN
Phone only
Desktop links instead of registering
MSGR-4.3-IOS
Signal protocol stores in an encrypted database
Same
Own stores and device key; DB key in macOS Keychain, Windows DPAPI, Linux Secret Service
MSGR-4.4-IOS
Prekey generation and rotation
Same
Signed prekey every 2 days, one-time pool refilled below 10, PQ keys
MSGR-4.5-IOS
Chat list, folders, message requests, new message
Same
Left column; Ctrl/Cmd+N for new message
MSGR-4.6-IOS
Send and receive, receipts, typing, quoted replies
Same
Enter sends, Shift+Enter new line; reply from right-click or swipe on trackpad
MSGR-4.7-IOS
WebSocket delivery, reconnect, APNs wake
Adapted
Persistent WebSocket while running; no push service. Optional start at login and run in tray/menu bar
MSGR-4.8-IOS
Privacy: app lock, screenshot block, receipts, typing, number visibility
Adapted
Lock after idle with OS password or Touch ID/Windows Hello; screen-capture block via OS protected-content flags
MSGR-4.9-IOS
Username, link and QR
Same
Settings > Username; copy link, reset link
MSGR-4.10-IOS
Message text in notifications, with a setting
Same
OS notifications; previews off while locked
MSGR-4.11-IOS
Scroll to newest on send and receive
Same
Plus a "New messages" jump pill when scrolled up
MSGR-4.12-IOS
Stable scroll while keyboard and composer change
Adapted
Stable scroll while the composer grows or the window resizes
MSGR-4.13-IOS
Messages stay visible after relayout
Same
Applies to every multi-chat window
MSGR-4.14-IOS
Bubble spacing
Same
Same spacing tokens
MSGR-4.15-IOS
Delete a folder from Chat folders
Same
Settings > Chat folders, confirm and Undo
MSGR-4.16-IOS
Press and hold a folder chip
Adapted
Right-click or press and hold a folder tab; Delete key in the menu
MSGR-4.17-IOS
Typing shimmer and bouncing dots
Same
Respects reduced motion
MSGR-2.7-IOS
Safety numbers, QR compare, verify
Adapted
Show digits and QR for the phone to scan; compare by reading digits; no camera scan required
MSGR-2.9-IOS
Private profiles, contact discovery, names
Adapted
Profile edit and name resolution same; contact discovery runs on the phone, matches sync to desktop
MSGR-2.12-IOS
Name fallback: profile, username, contact name
Same
Same chain everywhere
MSGR-2.15-IOS
Profile pictures
Same
Set from a file picker; shown in list, headers, details
MSGR-5.3-IOS
Disappearing messages and the deletion job
Same
Timer from the chat header; deletion job runs while the app is open and on launch
MSGR-5.5-IOS
Attachments, view-once, voice messages
Adapted
Drag and drop, paste images, file picker; voice notes recorded with the computer mic; view-once opens once in a protected viewer
MSGR-5.7-IOS
Reactions, edits, pins, requests, block, report
Same
Right-click menu and hover toolbar on each bubble
MSGR-5.9-IOS
Zoomable image viewer
Same
Scroll or pinch to zoom, arrow keys between images, Esc closes
MSGR-5.11-IOS
Clickable links
Same
Opens the default browser
MSGR-5.13-IOS
Private link previews
Same
Generated on the sending device only
MSGR-5.15-IOS
Send and play GIFs
Same
Plays inline; pauses when the window is hidden
MSGR-6.3-IOS
Groups: create, info, permissions, invite links
Same
Group details panel to the right of the chat
MSGR-6.5-IOS
Add people from recent chats or contacts
Adapted
Add members dialog (DesktopAddMembers artboard)
MSGR-7.3-IOS
Link a new device by scanning its QR
Phone only
Desktop is the device being linked; Settings shows the device list read-only, plus Unlink this computer
MSGR-8.3-IOS
Encrypted voice calls
Same
Uses the computer's mic and speakers; device picker in call settings
MSGR-8.4-IOS
Video controls
Same
Camera picker; draggable self view
MSGR-8.5-IOS
CallKit ringing and PushKit wake
Adapted
Rings only while the app is running (window or tray); OS notification with Answer and Decline
MSGR-8.6-IOS
Minimize and return to a call
Adapted
Calls open in their own window; a banner in the main window returns to it
MSGR-8.8-IOS
Call history
Same
Calls in the app rail
MSGR-9.3-IOS
Recovery key setup
Phone only
The key never touches the computer
MSGR-9.4-IOS
Create and upload a free backup
Phone only
Backups run on the phone; desktop shows status
MSGR-9.5-IOS
Media in the paid tier
Phone only
Desktop shows the plan
MSGR-9.6-IOS
Restore on a fresh install
Phone only
Not applicable to a linked device
MSGR-9.7-IOS
Schedule and manage backups
Adapted
Read-only status: on or off, plan, last backup time
Canvas-only features with no iOS ticket yet are added on desktop too: multi-chat windows and the Appearance setting (light, dark, system).
Layout and navigation
The main window has four columns that wrap to fewer as the window narrows: app rail (72 px), chat list (about 320 px), conversation area (flexible), group or contact details (about 300 px, collapsible).
• App rail: Chats, Calls, Stories (hidden when stories are off), theme toggle, Settings, own avatar.
• Chat list: title, Multi button, New message, search (on-device only), folder tabs with an Edit folders button, the message-request row, conversation rows, and the linked-to-phone footer.
• Conversation area: header (avatar, name, verified badge, timer line, call buttons, search), pinned banner, transcript, composer.
• Details panel: members, permissions, invite link, timer, shared media, safety number; toggled from the header.
• Narrow windows: below 900 px the details panel becomes a slide-over; below 640 px the list and conversation stack and Back returns to the list.
Multi-chat (DesktopMultiChat artboard)
1. The Multi button in the chat list header turns it on; it starts with the active chat as window 1.
2. Every chat not yet open shows a +N badge in its corner, where N is the next window number. Clicking the badge opens that chat as window N and makes it active.
3. Clicking a chat row itself replaces the active window. If the chat is already open, its window becomes active instead.
4. Clicking anywhere in a window makes it active; the active window has an accent line on top and its number filled in.
5. Windows close from their header; the last one cannot be closed. Turning Multi off keeps only the active chat.
6. Default limit is 3 windows; a 4th is allowed when the window is at least 1,600 px wide. At the limit the badges hide and the list explains how to free one.
7. Open windows, their order and the active one are restored on the next launch.
Keyboard
Action
macOS
Windows and Linux
Search chats
Cmd+K
Ctrl+K
New message
Cmd+N
Ctrl+N
Next or previous chat
Cmd+Option+Down/Up
Ctrl+Alt+Down/Up
Focus window 1 to 4 (Multi)
Cmd+1 to 4
Ctrl+1 to 4
Open selected chat in a new window
Cmd+Enter
Ctrl+Enter
Close active window
Cmd+W
Ctrl+W
Reply to last message
Cmd+R
Ctrl+R
Edit last sent message
Up arrow in an empty composer
Up arrow in an empty composer
Search in chat
Cmd+F
Ctrl+F
Settings
Cmd+,
Ctrl+,
Lock now
Cmd+L
Ctrl+L
Right-click is the desktop form of press-and-hold everywhere: chat rows, folder tabs, bubbles, members, attachments.
Functional requirements
Each requirement keeps the iOS behavior and wire contracts unless it says otherwise; ticket keys point to the iOS source.
Chats and folders
• Chat list ordered pinned first, then newest; unread badge, @ badge for mentions, draft preview, "Pinned" label, Note to Self (MSGR-4.5-IOS).
• Folder tabs All, user folders, Unread. Right-click or hold a user folder: Edit folder, Reorder folders, Delete folder; All and Unread cannot be removed. Delete confirms, chats stay in All, 5 s Undo (MSGR-4.15-IOS, MSGR-4.16-IOS).
• Settings > Chat folders: create, rename, drag to reorder, delete.
• Message requests: separate list; accept, block or report before the sender learns anything (MSGR-5.7-IOS).
• Right-click a chat: Pin or Unpin, Mute, Mark as read, Move to folder, Open in new window, Delete (this device only).
Messaging
• Encrypted 1:1 and group text, delivery and read receipts, typing indicator with shimmer and dots, quoted replies (MSGR-4.6-IOS, MSGR-4.17-IOS).
• Reactions (six-emoji row plus picker), edit own messages within 24 h, delete for me, pin up to 3 per chat (MSGR-5.7-IOS).
• Disappearing timers per chat and a default for new chats; timer-change system rows; the deletion job also clears search index and notifications (MSGR-5.3-IOS).
• Links clickable and opened in the default browser; private link previews built on the sender's device (MSGR-5.11-IOS, MSGR-5.13-IOS).
• Composer: Enter sends, Shift+Enter new line, paste images, drafts saved per chat and synced to the phone.
Media
• Send files up to 100 MiB through the encrypted attachment store, by picker, drag and drop or paste (MSGR-5.5-IOS).
• Images: EXIF and location stripped before sending; inline thumbnails; zoomable viewer (MSGR-5.9-IOS).
• GIFs play inline and loop (MSGR-5.15-IOS). Voice notes record from the selected microphone and play with speed control.
• View-once media opens once in a protected viewer and is never saved to disk unencrypted.
• Save attachment: explicit user action only, never automatic.
People and groups
• Display names resolve profile name, then username, then contact name, never "Unknown" when any is known (MSGR-2.9-IOS, MSGR-2.12-IOS).
• Profile: edit name, about and picture; pictures shown wherever a person appears (MSGR-2.15-IOS).
• Safety number: 12 groups of 5 digits and a QR in the details panel; Mark as verified; change warning that blocks sending for previously verified contacts until accepted (MSGR-2.7-IOS).
• Groups: create, edit info, permissions, invite link with approval, members list with admin actions, leave group (MSGR-6.3-IOS).
• Add members dialog: Recent chats and Contacts tabs, one selection across both, existing members disabled, confirm, "You added …" system row; hidden when the caller lacks the add permission (MSGR-6.5-IOS).
• Block and unblock from the details panel or the chat menu.
Calls
• 1:1 voice and video over the shared encrypted signaling and relay rules; "Always relay calls" honored (MSGR-8.3-IOS, MSGR-8.4-IOS).
• Calls open in their own window with mute, camera, screen share, raise hand and leave; the main window shows a return-to-call banner (MSGR-8.6-IOS).
• Incoming calls ring while the app runs, including from the tray, with an OS notification offering Answer and Decline (MSGR-8.5-IOS).
• Microphone, speaker and camera pickers; permission is asked in context.
• Call history in Calls, missed calls as system rows, recorded once per call (MSGR-8.8-IOS).
• Group call layout from the DesktopCall artboard ships when group calls do (MSGR-10.4-XREPO).
Privacy and security
• Read receipts, typing indicators, who can see my number, who can find me by number: the same settings as the phone, synced (MSGR-4.8-IOS).
• Lock after N minutes idle (default 5), unlocked with the OS password, Touch ID or Windows Hello.
• Block screen capture: on by default; uses the OS protected-content window flag so screenshots and screen-history features record nothing.
• Notification content: name and message, name only, or nothing; never message text while locked (MSGR-4.10-IOS).
• Username: view, change, copy link, reset link and QR (MSGR-4.9-IOS).
Settings
Appearance (System, Light, Dark), Privacy, Username, Disappearing messages, Chat folders, Notifications, Calls (devices), Secure backups (read-only status), Linked devices (list plus Unlink this computer), Help and About (version, open-source licenses).
Notifications
• OS-native notifications per message, grouped per chat; Reply and Mark as read actions where the OS supports them.
• Per-chat mute (1 h, 8 h, 1 day, 7 days, always) and mentions-only for groups.
• Dock or taskbar badge with the unread count; tray icon dot when the window is closed.
Design system and accessibility
Desktop uses the shared token set from the canvas Design system page, the same names and values as phone and tablet, in light and dark.
• Theme: Settings > Appearance offers System, Light and Dark, plus the rail toggle. The choice is per device and does not sync to the phone.
• Color: 24 tokens (for example --bg, --surface, --accent, --warn). Dark uses a lime accent on ink; light uses an olive accent with white text on paper. No raw hex values in components.
• Type: Bricolage Grotesque for display and titles (28 px desktop display), Hanken Grotesk for body (15 to 16 px), JetBrains Mono for usernames, keys and codes. All scale with the OS text size.
• Shape and space: radii 12, 14, 16, 18, 22, 28; spacing 4 to 24 in steps of 4.
• Contrast: every text pair is at least 4.5:1 in both modes (ratios listed on the Design system page).
• Keyboard and screen readers: every control reachable by Tab with a visible focus ring; menus, dialogs and the multi-chat windows announce themselves; icon buttons have labels; the typing indicator reads as one phrase.
• Reduced motion: shimmer, bouncing dots and transitions stop when the OS asks for less motion.
• Hit targets: at least 32 px on desktop for pointer use, 44 px where the control also serves touchscreens.
Non-functional requirements
Targets are proposals to confirm with engineering; none has been measured yet.
Area
Requirement
Startup
Chat list visible within 1.5 s of launch on a mid-range laptop.
Responsiveness
Opening a chat with 10,000 messages paints within 300 ms; scrolling holds 60 fps in every multi-chat window.
Search
On-device search over 100,000 messages returns within 500 ms; no query leaves the device.
Delivery
A message sent while both devices are online reaches the phone within 1 s.
Local storage
All messages, keys and attachments encrypted at rest; the database key lives in the OS keychain, never in a file.
Memory
Under 400 MB with 3 windows open and media loaded.
Offline
Read history and compose while offline; queued sends show Pending and go out on reconnect.
Updates
Signed auto-update; a client too old for the protocol is blocked with an update prompt, never silently degraded.
Crash reporting
Off by default, opt-in, never includes message content, names or attachments.
Logs
No secrets, SDP, ICE or message text in logs.
Sandbox
Renderer or UI process sandboxed with no direct file or network access; attachment decoders isolated.
Differences from iOS
Six iOS capabilities stay on the phone because the phone owns the account; everything else is equal or adapted to a keyboard and window.
Phone only, by design
• Registration and the registration-lock PIN (MSGR-4.2-IOS): desktop is always a linked device.
• Linking other devices (MSGR-7.3-IOS): desktop can be linked, but cannot link a further device.
• Secure backups: recovery key, creating, uploading and restoring backups (MSGR-9.3-IOS to MSGR-9.6-IOS). Desktop only shows status (MSGR-9.7-IOS adapted).
• Contact discovery from the address book runs on the phone; desktop uses the synced matches.
Desktop only
• Multi-chat windows.
• Right-click menus, hover actions on bubbles and keyboard shortcuts.
• Calls in a separate window; screen sharing.
• Tray or menu-bar presence, start at login, dock or taskbar badge.
• Drag and drop and paste for attachments.
Adapted
• App lock becomes lock after idle, unlocked with the computer's own sign-in.
• Screenshot blocking uses the OS protected-content flag instead of the iOS secure layer.
• Ringing works only while the app runs; there is no push wake on desktop.
Open questions and next steps
All six open questions are answered: the stack is decided as one Electron app for every platform, and the other five follow current industry practice.
Decisions
Question
Decision
Why
Stack
Decided: one Electron app for macOS, Windows and Linux. Protocol and storage crypto run in a native module, never in the UI process; the renderer runs with context isolation, sandbox on and no Node access.
You asked for a single app on every platform, and Electron gives that from one codebase. Chromium's WebRTC behaves the same on all three systems, which calls and screen share depend on. Tauri uses each OS's own web view, so codecs and WebRTC differ per OS, worst on Linux. Main trade-off is memory: WhatsApp's move from a native Windows app to a Chromium wrapper used about 30% more RAM (Notebookcheck), so the 400 MB budget above stays a hard limit.
History at link time
Ask on the phone while linking: transfer all text history plus the last 45 days of media, or start fresh. Transfer is the default. The archive is end-to-end encrypted with a one-time key sent inside the provisioning message; older media stays on the phone.
This is the model Signal shipped for linked devices in January 2025 (Signal blog). It gives a useful desktop on day one without the relay ever reading history.
Multi-chat windows
3 by default. Allow a 4th only when the window is at least 1,600 px wide, keeping each window at least 320 px.
Below about 320 px a conversation column wraps most lines and squeezes the composer; a width rule keeps every window readable.
Calls with the phone offline
Yes. Desktop places and receives calls on its own.
A linked device holds its own keys and sessions (MSGR-7.1-SERVER), so the phone is never a relay. Requiring the phone would make desktop calls fail for no security gain.
Appearance sync
Per device; does not sync. Default is Match system.
A dark laptop and a light phone is a common setup, and messaging apps keep theme as a device setting.
Stories on desktop
Phase 1: view, reply and turn stories off. Phase 2: post text and image stories.
Signal's own help describes posting only from the phone and puts the desktop control under Privacy (Signal support). Viewing covers most desktop use; posting follows later.
Screenshot requirement (MSGR-33.11-DESKTOP)
Decided: desktop can require screenshot blocking in a direct chat (a switch in the contact details; later texts restate it) and in a group (the same switch in the group details, group admins only, re-checked in the main process against the stored roster). It honours other people's requirement: a chat whose requirement applies is LOCKED on a computer that cannot block screenshots (Linux, and any platform but macOS and Windows; MSGR-33.12-DESKTOP applies content protection on macOS and Windows, below): the header stays, the main process sends the renderer no message, preview, search hit, media or notification text for it (the chat list row reads "Locked: screenshots allowed", notifications "New message"), and the chat shows a card instead of messages and composer. A locked direct chat tells the peer once with a screenshotLock document, and a peer's report shows a banner above the composer, which still sends.
The rule must hold on every device of the account, and a device that cannot honour it must not show the content. Named gaps: a group's flag is unknown (treated as off) until the group has been fetched from the relay; no desktop artboard draws the card, the banner or the switches (they reuse existing surfaces), and none was measured in Electron; the screenshotLock vector is the ticket's own (no msgr-ios vector yet); another own device's group screenshotPolicy sentSync is neither sent nor applied here.
Screenshot protection on macOS and Windows (MSGR-33.12-DESKTOP)
Decided: on macOS and Windows a chat whose requirement applies (the peer's requirement for a direct chat, the group's flag for a group, an unreadable record counts as applying; never this account's own switch) is PROTECTED, not locked: its messages show as usual, while the main window's content protection (Electron setContentProtection: macOS sharing type none, Windows display affinity excluded from capture) is on for as long as ANY protected chat is shown, in the active column or another one. The renderer reports the chats it shows with screenshots.status {ref, open} and main decides from the stored rule; protection is also requested before a protected chat's content is first answered and never turns off before a status report says no protected chat is shown. The window is one capture surface, so a protected chat in one column protects every column. A chat that was locked on this computer before the upgrade tells its peer once that it is unlocked. Surfaces the window's protection may not cover stay redacted as for a locked chat: search keeps a protected chat's hits out, its chat-list draft preview is withheld and its notifications say "New message". A window whose protection cannot be applied fails closed: the chat locks (card, no content) until protection holds. While the white cover is on, the full-window image viewer is hidden too.
The renderer adds a white cover as a second layer: while a protected chat is shown and the window is not focused, or a screenshot key is held (PrintScreen, Cmd or Win with Shift and 3, 4, 5 or S), each open column is covered opaque white below its header (the header, composer text and draft are only covered, never moved or cleared); it ends only on window focus, a key release or a switch to an unprotected chat, never on a timer. The cover takes the generated mode-fixed light surface token (`--light-color-surface`, #FFFFFF whatever the active theme, the token Settings' appearance preview uses), and it is a layer of its column only: the details slide-over, toasts, menus, the viewer and dialogs paint above it, while every layer inside the column is under it (MSGR-11.271-DESKTOP).
Named gaps: macOS system screenshot shortcuts normally never reach the app and Cmd+Shift+3 does not take focus, so content protection is what covers them; ScreenCaptureKit-based capturers on newer macOS may ignore the sharing flag, which only an attended capture can show; Windows usually delivers only the PrintScreen key-up (the key-down cover is best effort), and Windows before 10 version 2004 shows a black window instead of excluding it; no artboard draws the cover and its box, colour and stacking order were not measured in Electron (the colour and z-index are proved from the declared stylesheets and the document order only); the real capture outcome is PENDING in docs/manual-tests.md.
Next steps
[ ] Record the Electron decision in the MSGR-10.1-XREPO ADR.
[ ] Add a DESKTOP repo tag and repo description to the MSGR board config.
[ ] Turn each section of this spec into DESKTOP tickets through the board flow, each citing the canvas and its desktop design file.
[ ] Export the design tokens as a file the desktop and mobile apps can import.
