# Manual tests

Observations that only exist outside this checkout (a live GitHub Actions run, a device, a signed
release). Each entry names its command, what to expect, and its status. A step stays **PENDING**
until someone executes it and records the run; an automated test in `test/` is never a substitute.

## MSGR-17.11-DESKTOP: nightly runs unit tests only

Status: **PENDING (post-merge; not executed).** Not required before opening the PR.

The automated proof is `test/nightly-workflow.test.mjs`: it reads `.github/workflows/nightly.yml` and
asserts schedule + workflow_dispatch triggers only, one `unit-tests` job, `npm ci --ignore-scripts`,
`npm run check` as the gate with nothing defeating its exit code, and no probe / layout / transcript
bench / Electron step. It fails against the base (origin/main had no nightly workflow), retained as
`test/fixtures/ci/retained/msgr-17-11-desktop-prefix-red.log`.

After merge to `main`, observe one completed nightly run:

1. `gh workflow run nightly.yml --ref main` (or wait for the `0 3 * * *` UTC schedule).
2. `gh run list --workflow=nightly.yml --limit 1` and note the run id.
3. `gh run view <id> --json jobs --jq '.jobs[].name'`: expect exactly `unit-tests`, no UI or
   end-to-end job.
4. `gh run view <id> --log`: expect the `npm run check` step with the `node --test` summary, and no
   Electron launch, `npm run probe`, `npm run layout` or `npm run bench:transcript` execution.
5. Confirm the run's conclusion follows the unit step (a failing unit test fails the run).

Record the run URL, date and result here, then change the status to PASSED or FAILED.

## MSGR-27.15-DESKTOP: received bubble and accent surfaces on a live window

Status: **PENDING (attended; not executed).** Not a lane criterion, and not required before opening the PR.

The automated proof is `test/received-bubble.test.mjs` (the production stylesheets resolved in all
six System / Light / Dark contexts), the measured recv fade in the layout report's `emojiOnly` rows
(re-derived by `test/workspace-layout.test.mjs`), and the unedited `test/appearance*.test.mjs` and
`test/press.test.mjs`. It cannot show a person the window switching live.

1. `npm run build`, then start the app against a linked test account with a direct chat holding a
   received text, a received emoji-only message, a received file and a sent text, and a verified contact.
2. Compare against the claude.ai artboard `6e4ee4787142` and the DesignSystemMonochrome export
   (line 116): the received bubble is the soft grey fade (dark `#4A5358` to `#3E464B`, light `#E4E8E1`
   to `#D5DAD3`) with a legible timestamp; the emoji-only row has no bubble; the sent bubble, the
   primary buttons and the verified seal are the accent fade, the seal's check on-accent and its ring
   the window background.
3. Switch Settings > Appearance between System, Light and Dark at runtime (and flip the OS scheme under
   System): every surface above updates without relaunching.
4. Turn on the OS Reduce motion setting and press a button: it does not animate its growth.

Record the date, OS and result here, then change the status to PASSED or FAILED.

## MSGR-15.9-DESKTOP — Encrypted voice media leg

Status: **PENDING (attended operator run not yet recorded).** A controller run of the same command on a darwin-arm64
desktop session wrote a `passed` report (every required check below); that is the launcher's evidence, not the operator's
recorded observation.

The automated proof of the call path is `test/calls-signaling.test.mjs` (two controlled peers over the fake relay, phone
offline), `test/calls-failures.test.mjs`, `test/call.test.mjs` and `test/calls-profile-ui.test.mjs`; the launcher's rules and
its retained report are re-derived by `test/call-media-evidence.test.mjs`.

From an interactive desktop session whose audio capture works (logged in at the machine, not over SSH or in CI), at the repo
root after `npm ci --ignore-scripts` and `node node_modules/electron/install.js`:

1. Run `npm run call:media`. It builds, writes a 440 Hz test tone where the sandboxed audio service can read it (on macOS
   inside the pinned Electron bundle, removed afterwards), and runs two real Chromium renderer peers (the production media
   host, relay-only, DTLS-SRTP, Opus) through the host-local TURN fixture on this machine's IPv4 address. Nothing plays on the
   speakers: received audio is measured only at the receiving host's synthetic analyser sink.
2. Expect the terminal to list each required check as `ok` and end with `call:media passed`. Every `requiredChecks` entry
   must pass:
   relay-to-relay pair, DTLS connected with an SRTP cipher, Opus packets with non-zero energy, tone heard, clean end.
   The report also records `toneReadable: true` (no "Failed to read ... as input to the fake device" line from the
   sandboxed audio service) and `callPlaceVisible: true` (#call-place measured visible in the 1120 x 760 launcher window).
3. Open the retained report `test/call-media/reports/<os>-<arch>.json` (for example `darwin-arm64.json`): `status` is
   `passed` and `output` is `synthetic-analyser-sink`.

A headless run, or a host whose audio capture is unavailable, writes `status: incomplete` with the missing capability named:
incomplete evidence, never a failed criterion. Record the date, host (`<os>-<arch>`), Electron version and result here, then
change the status to PASSED or FAILED.

## MSGR-15.11-DESKTOP — A call in its own window

Status: **PENDING (attended; nothing here was run on a real window manager, a real peer or a real camera).** The controlled proofs
are `test/call-window.test.mjs` (the production window controller over the REAL call state machine and fake windows),
`test/call-window-capability.test.mjs` (the dispatcher, the boundary and the second IPC sender), `test/call-window-ui.test.mjs` and
`test/calls-ui.test.mjs` (the production call window script and the return banner over the shipped markup), `test/warn-fade.test.mjs`
(the warn fade of Leave and a pressed Mute), and, with the pinned runtime (`node node_modules/electron/install.js`), `npm run layout`
(`test/layout/call-window.mjs`: BrowserWindow.getAllWindows() counted through open, a repeated open, a real minimize, restore and
close, the computed fade in both themes, the accessibility tree and the banner; re-derived by `test/call-window-layout.test.mjs` on
macOS only so far). Pre-fix red run retained in `test/fixtures/calls/retained/msgr-15-11-prefix-red.log`. Named gaps, recorded as
incomplete and never as passed: the board has no DesktopCall artboard (the window is the one-to-one subset of iPadCall.dc.html), there
is no call duration, and Raise hand has no one-to-one wire form, so the AC2 raise-hand clause (operate with synced signaling) is
**INCOMPLETE pending a spec decision**; Share screen is MSGR-15.12-DESKTOP's (enabled in a video call, disabled in a voice call).

On macOS 13+, Windows 10/11 and Linux, signed in to a phone-linked account with a peer on the msgr-ios build and a configured server:

1. Place a call. Expect exactly ONE new OS window (taskbar / Dock entry) with the peer's name, "End-to-end encrypted", Mute microphone,
   Raise hand DISABLED (and Share screen DISABLED in a voice call; enabled in a connected video call, MSGR-15.12-DESKTOP), and Leave call (the hang-up icon, no visible text); the main window shows a "Return to call" banner and no Mute or camera.
2. Switch chats, open Settings and reload the main window. Expect no second call window, no duplicated Mute / camera in the main
   window, and the banner's Return to call restores and focuses the same call window.
3. Minimize the call window from the OS (title bar, Dock / taskbar, keyboard). Expect the call and the peer's audio continue, no
   hangup reaches the phone, the banner stays, and on a video call your camera indicator goes out; restoring it leaves your camera off
   until you press Turn camera on.
4. Press Mute microphone: the peer hears silence, the name stays "Mute microphone", the control reads pressed (warn fade with a check
   glyph) and the main window's banner shows nothing extra. Press it again to unmute.
5. Press Back to chat: the main window comes forward and the call continues. Close the MAIN window while the call is up: the call and its
   window continue (and a main window reopens from the Dock / the call window's Back to chat).
6. Close the call window with its title-bar close button during a live call. Expect the peer's phone receives exactly ONE hangup and
   the main window shows "Call ended" with Close. Let a call ring unanswered for 60 s: the call window stays open saying "No answer"
   (a timeout, not a close) until you press Close.
7. Press Leave call (the hang-up icon): one hangup, the window shows "Call ended" with Close, and Close dismisses it.
8. Unlink this computer during a call: the call window disappears at once and nothing is sent. Lock the screen during a video call:
   the camera indicator goes out and the video shows nothing until unlocked.
9. Tab through the call window with a screen reader: every control has its name, Raise hand (and Share screen in a voice call) say why they are
   disabled, and each new state line is announced once. Leave is announced as "Leave call", and a video call's camera control, when
   off, is filled with the accent fade as well as showing its slash.
10. (MSGR-11.285-DESKTOP) Lock the screen BEFORE placing a video call (a call placed from a notification or a shortcut). Expect no video
   in the call window and no camera indicator until the screen is unlocked. On Linux, where nothing blocks screenshots, a call to a
   peer who requires screenshot blocking shows no video in the call window at all.

Record the date, host (`<os>-<arch>`), Electron version and result here, then change the status to PASSED or FAILED.

## MSGR-15.12-DESKTOP — Share a screen or window in a video call, with a phone

Status: **PENDING (attended) and INCOMPLETE: release stays blocked under MSGR-16.14-DESKTOP.** Nothing here was run on a real display, a
real OS screen-capture consent, a real window manager or a real peer, and no native source picker or compositor is certified. The
controlled proofs are `test/call-share.test.mjs` (the production share controller), `test/call-share-media.test.mjs` (the private media
protocol, the host's display request handler and permission, and the production page script `src/renderer/call-media.js` over a fake
platform), `test/call-share-chain.test.mjs` (the real call state machine, binding, controller, host, window factory and boundary over a fake
Electron: the screen lock, the app lock, unlink, End call, the peer's hangup and the source disappearing each stop the ACTUAL capture track and
release the controller; hide and minimize do not), `test/call-share-capability.test.mjs`, `test/call-share-protection.test.mjs` (the
MSGR-12.2 conservative policy: `certifiedRecords()` stays empty, so a display share is withheld while protected content is shown) and
`test/call-share-ui.test.mjs`; with the pinned runtime (`node node_modules/electron/install.js`), `npm run layout` measures the picker and the
sharing bar, and `npm run call:share` (`test/call-media/share-launcher.mjs`, unregistered, never a gate input) records what Electron 45 does
with `getDisplayMedia` in the private host (the permission calls, `displaySurface` and `deviceId`) and the encrypted media of a real share. A
host without the Screen Recording grant or a display writes it INCOMPLETE, never passed. Pre-fix red run retained in
`test/fixtures/calls/retained/msgr-15-12-prefix-red.log`. Named gaps: voice calls cannot share (no published wire step adds video mid-call),
the board draws only the Share screen button (no picker, sharing bar or Stop sharing), no previews, no Wayland in-app selection (the portal's
picker overrides it).

On macOS 13+ (Screen Recording consent), Windows 10/11 and Debian / Ubuntu on X11 and on Wayland (the portal picker), with a peer on the
msgr-ios and msgr-android builds:

1. In a VOICE call Share screen is disabled and says "Screen sharing works in video calls". Place a VIDEO call: it is enabled once connected.
2. Press Share screen. On macOS the FIRST time the OS asks for Screen Recording in context (never at launch); deny it: the note says access is
   off and nothing is listed. Allow it (macOS may need an app restart), press again: a list of your screens and windows (names only, no
   preview) appears, never Messenger's own windows. Press Cancel or Escape: nothing is captured, no OS capture indicator lights, focus is on
   Share screen.
3. Choose one window: the bar says "Sharing <name>" and Stop sharing, Share screen reads pressed and "Stop sharing", the camera control is
   disabled, and the peer sees ONLY that window as the call's video (a real peer on iOS and Android). The OS capture indicator is on.
4. Press Stop sharing: the indicator goes out, the peer's video stops showing the window, the call goes on.
5. Share a screen (display). Open a chat whose peer requires screenshot blocking: the share stops, saying sharing is off while protected content
   is shown (production never allows a display share while one is shown until MSGR-16.14-DESKTOP certifies). While a display share runs a
   protected chat opens as its locked card.
6. Share a window and close that window: the share ends ("the shared screen or window closed") and the call goes on.
7. Share, then lock the screen (and, separately, Lock now of the app lock): the indicator goes out at once and, on unlock, nothing restarts.
8. Share, then minimize the call window: the share continues (the peer still sees it) and the camera stays off.
9. Share, then End call, then (separately) unlink this computer and the peer's hangup: the OS capture indicator goes out in each case and
   exactly one sealed hangup is sent for End call only.
10. Linux only: a call to a peer who requires screenshot blocking never starts a display share (nothing blocks screenshots there).

Record the date, host (`<os>-<arch>`), Electron version and result here, then change the status to PASSED or FAILED. The release record stays
INCOMPLETE under MSGR-16.14-DESKTOP whatever this says.

## MSGR-15.10-DESKTOP — Video call, camera and self view

Status: **PENDING (attended; nothing here was run on real hardware).** The controlled proofs are
`test/call-video.test.mjs` (the real call-device service and the call state machine over a recording media host),
`test/call-media-host.test.mjs` (the production `call-media.js` over fake tracks and senders: switch, lock, unlink, unplug and the
self view's drag), `test/call-video-media.test.mjs`, `test/call-video-ui.test.mjs` and `test/call-video-public.test.mjs` (pre-fix
red run retained in `test/fixtures/calls/retained/msgr-15-10-prefix-red.log`). Two measured Electron proofs need the pinned runtime
(`node node_modules/electron/install.js`): `npm run layout` measures the video card's area against every control at 1120 / 767 / 480 px
and drives the self view by real pointer and key input (`test/layout/call-video.mjs`), and `npm run call:video` runs two production
call machines over the production hosts with Chromium's FAKE cameras and the loopback TURN fixture, writing
`test/call-media/reports/msgr-15-10-<os>-<arch>.json` (decoded frames at both hosts, the self view dragged inside the real view, the
camera switch's track states, a denied camera, a lock and an unlink; a host with no camera capture records it as incomplete, never
failed). Neither uses a real camera, the OS camera prompt or an OS screen lock, so everything below stays INCOMPLETE until an operator
records it.

On macOS 13+, Windows 10/11 and Linux, each with a real camera, a microphone and a second camera if available, signed in to a
phone-linked account, choose a microphone, a speaker and a camera in Settings > Calls first:

1. Select a direct chat and press Video call. The OS camera prompt appears only now (macOS: the TCC prompt), never at launch or
   when placing a voice call. Expect: the self view shows your camera, the peer sees you, Mute and End stay under the video.
2. Refuse the camera prompt (or turn the camera permission off in the system settings and place a call). Expect "Camera access
   is off", the call goes on and Mute works; unplug the camera mid-call: "Camera unavailable", the call goes on.
3. Drag the self view with the pointer to every corner and past the edges, then move it with the arrow keys. Expect it stays inside
   the video area and no control (Mute, Turn camera off, Choose camera, End) is covered.
4. Turn the camera off and on; Choose camera lists the cameras for this call with this call's camera checked (not Settings'
   choice); pick the other one. Expect the first camera's indicator light goes off the moment the second is on, and Settings > Calls
   still shows your original choice after the call ends and for the next call.
5. Lock the screen (and minimize, and hide the window) during a video call. Expect the camera indicator goes out at once, the call
   and your microphone continue, the video shows nothing while locked, and after unlock the peer's video returns but your camera
   stays off until you press Turn camera on.
6. Unlink this computer from the phone during a video call. Expect the call ends, every indicator goes out and nothing is sent.
7. With nothing chosen in Settings > Calls, press Call: expect "No microphone is chosen", nothing sent.
8. Choose a NON-default microphone and camera in Settings > Calls, quit and relaunch, and place a video call, then end it and place a
   second one without quitting. Expect both calls open exactly those devices. Chromium's device IDs are salted per profile, so the IDs
   Settings > Calls lists (partition `msgr-call-devices`) must be accepted by the call's host (partition `msgr-call-media`): a fresh
   profile's first launch and a cleared salt did NOT agree in this ticket's experiments (`npm run call:video` found that clearing the
   host's storage after a call broke it; that clear is gone), so a failure here (a call that ends "couldn't connect securely" or a
   camera that says unavailable with a device chosen) is the first thing to look for.

Record the date, OS, camera model and result here, then change the status to PASSED or FAILED. Windows, Linux, two real cameras
and a desktop <-> iOS video call (m=video interop) are not covered by anything above.

## MSGR-15.17-DESKTOP — Outgoing ringback

Status: **PENDING (attended; not executed).** Not a lane criterion, and not required before opening the PR.

The automated proof is `test/call-ringback.test.mjs` (the production call state machine over a fake media host: the tone is
requested after the offer is sent, `call.status` reports `ringback` only once the host acknowledged it, it is off before the
answer is applied and never restarts, and every exit ends it) and `test/call-ringback-host.test.mjs` (the production host script
run in a fake WebAudio realm: a looped 6 s buffer of 2 s 440 + 480 Hz then 4 s of silence into the call's own `<audio>` player,
stopped before the answer and before remote audio is attached; the Electron host is muted and destroyed synchronously). Neither
can show what is heard: audibility, the real output device and the acoustic hand-over to the call's voice are only observed here.
Known limits: the cadence (2 s on, 4 s off) is taken from msgr-ios and proposed here; the tone is not gated by Settings > Sounds.
Since MSGR-15.10-DESKTOP, Video call places a video call (step 5) and Settings > Calls' speaker choice is set on the call's one
`<audio>` player, which the tone shares, so the tone leaves through the chosen speaker like the call.

Set up: a built app (`npm run build`, `node node_modules/electron/install.js`) linked to a test account, a configured msgr-server
with TURN (MSGR-8.1-SERVER), speakers or headphones, and a second device of a linked contact that you can leave unanswered.

1. Place a voice call to the contact and leave it ringing. Expect a repeating two-tone ring (about 2 s on, 4 s off) through the
   speakers while the card says Calling.
2. Answer on the other device. Expect the tone to stop before the other person's voice is heard, and never to return while the
   call lasts (also across Mute and a brief network drop).
3. Place a call and decline it on the other device. Expect the tone to stop at once. Repeat with the caller pressing End, with
   no answer for 60 seconds (the tone stops when the card says No answer), and by closing the window while it rings.
4. Place a call to a contact who is already on a call (busy). Expect the tone to stop at once.
5. Place a video call (Video call, MSGR-15.10-DESKTOP) and leave it ringing. Expect the same tone.

Record the date, OS and result here, then change the status to PASSED or FAILED.

## MSGR-15.13-DESKTOP — Incoming call notification

Status: **PENDING (attended; not executed).** Not a lane criterion, and not required before opening the PR.

Incoming calls ring only while the app runs; there is no push wake, so a quit or crashed app cannot ring and a missed call is only
the peer's own timeout. The automated proof is `test/call-ring.test.mjs` (the production `withRinging(createCall)` over a fake
Notification class and fake windows: one notification per ring for a hidden, minimized, unfocused or closed window and none while
the card is in front, Answer surfaces the window before the one answer, Decline is one hangup, a locked chat or screen is generic,
quit latches the ringer off) and `test/call-ring-ui.test.mjs` (the shipped call card over the same ring). Neither can show what the
OS draws or plays: the real notification, its buttons, its sound, the lock-screen preview, Focus / Do Not Disturb and a really
absent process are only observed here. Known limits: the separate call window (MSGR-15.11-DESKTOP) and the tray icon
(MSGR-16.8-DESKTOP) are unbuilt, so Answer brings the workspace window forward; Windows notification buttons need an
AppUserModelID or an installed shortcut and may be absent from a development run; Linux has no notification actions.

Set up: a built app (`npm run build`, `node node_modules/electron/install.js`) linked to a test account, a configured msgr-server
with TURN (MSGR-8.1-SERVER), notifications allowed for the app in the OS, and a second device of a linked contact that can call.

macOS:
1. With the app focused, have the contact call. Expect the call card and no OS notification.
2. Hide the app (Cmd+H), then minimize it, then focus another app, then close the window (it stays in the Dock), and have the
   contact call each time. Expect ONE notification each time, reading the contact's name and "Incoming voice call" (or
   "Incoming video call"), with Answer and Decline (they may sit under an Options menu), and the default sound once.
3. Press Answer. Expect the workspace window to come to the front and focus (reopened if it was closed), the card to read
   Connecting and the call to connect with the phone offline.
4. Repeat 2 and press Decline. Expect the contact's phone to stop ringing once and the notification to go away.
5. Repeat 2 and dismiss the notification. Expect the call to keep ringing on the contact's side until the 60 second timeout.
6. Repeat 2 and let it ring out. Expect the notification to disappear at the timeout (the card says No answer).
7. Lock the screen (or a protected or locked chat) and have the contact call. Expect only "Incoming voice call" with no name.
7b. (MSGR-11.283-DESKTOP) With the window hidden, have the contact call so the named notification shows, then lock the screen while it
   still shows. Expect it to be replaced within about 1 s by the generic "Incoming voice call" notification (no name, still Answer /
   Decline on macOS and Windows), never two at once and never the name again after unlocking; the default sound may play once more.
8. Quit the app and have the contact call. Expect no notification: no push wake.

Windows: repeat 2 to 5 with the window minimized and with another app focused; note whether Answer and Decline appear (they
need an AppUserModelID or an installed shortcut: a named gap) and record what the toast offers.

Linux: repeat 2 with the window hidden. Expect one notification without buttons; clicking it should bring the window forward to
the card, whose Accept and Decline answer or decline.

Record the date, OS and result here, then change the status to PASSED or FAILED.

## MSGR-33.12-DESKTOP — Screenshot a protected chat

Status: **PENDING (attended; not executed).** Not a lane criterion, and not required before opening the PR.

The automated proof is `test/screenshot-protection.test.mjs` (the window's content protection requested
on a fake window: on when a protected chat is open, off when it is closed or an unprotected chat is
chosen, per platform) and `test/screenshot-whiteout-ui.test.mjs` (the white cover's triggers over the
production script and a fake DOM; presence and DOM order only, no measured geometry). Neither can show
what the operating system actually captures: the real capture, and the cover's painted size and colour
in a live window, are only observed here. Known limits to confirm or refute: ScreenCaptureKit-based
capturers on newer macOS may ignore the window's sharing flag; macOS system shortcuts normally never
reach the app, so content protection (not the white cover) is what covers them; Windows often delivers
only the PrintScreen key-up; Windows before 10 version 2004 shows a black window instead of excluding it.

Set up: `npm run build`, start the app against a linked test account on each OS. Use one chat whose peer
requires screenshot blocking (the peer turned on Require screenshot blocking; on Linux the same chat is
locked instead and shows the card) and one chat that does not.

macOS 13 or later:

1. Open the protected chat. Press Cmd+Shift+3 and open the saved file: the window area is captured
   without the chat's content (the window is absent or blank).
2. Press Cmd+Shift+5 and keep the toolbar focused: the chat pane (below the header) turns white while the
   window is not focused, and the composer keeps its draft. Start a screen recording: the window is
   absent or blank in the recording.
3. Click back into the window: the white cover is gone at once. Switch to the unprotected chat and repeat
   steps 1 and 2: the content is captured and the pane never turns white.

Windows 10 version 2004 or later, and Windows 11:

4. Open the protected chat. Press PrintScreen, then Win+Shift+S, then open the Snipping Tool: the window
   is excluded or shown black in each capture, and the chat pane goes white while another window has
   focus.
5. Focus the window again: the white cover is gone at once. Switch to the unprotected chat and repeat step
   4: the content is captured and the pane never turns white.

Record the date, OS and result here, then change the status to PASSED or FAILED.

## MSGR-14.14-DESKTOP — Open view-once media in a protected viewer

Status: **PENDING (attended; not executed on any OS).** Not a lane criterion. Release stays blocked on it: the certification
owner is MSGR-16.14-DESKTOP, and until its records exist `certifiedRecords()` is empty, so this build REFUSES every view-once item
(the tile's Open answers "This computer cannot confirm that view-once media is protected from screen capture, so it is not
shown."). Nothing here has been marked certified, and no weaker exception is implied.

The automated proof is `test/view-once.test.mjs` (consume-before-reveal, no reopen after close / restart / race, no plaintext copy,
over the real encrypted store and the production attachment path), `test/view-once-policy.test.mjs` (the MSGR-12.2 policy over
CONTROLLED fixture reports, hosts and records: unknown / unsupported / unprotected / uncertified / host-mismatch refuse; lock and
unlink clear the viewer in the same synchronous call), `test/view-once-ui.test.mjs` (the production script over a fake DOM) and
`test/view-once-layout.test.mjs` (the dialog measured in Electron). None can show what the operating system captures, and no
fixture here is certification evidence. This entry is the operator's checklist per target (macOS 13+, Windows 10 and 11,
Debian and Ubuntu on X11 and Wayland, x64): the macOS, Windows and Linux hosts of the MSGR-12.2 capability report
(`npm run protection:report`) stay unexecuted until an operator runs them.

For each target, with a build whose certification records for that target and both required capabilities
(`screenshot-exclusion`, `view-once-window`) were added by the MSGR-16.14-DESKTOP review, and a phone sending one view-once photo:

1. Open the tile (Open). Expect the photo in the viewer window only. Take a screenshot with the OS shortcut and start a
   screen recording: the viewer is absent or blank in both. Photograph the screen with another device and record that the photo
   IS capturable that way (documented bypass).
2. Close the viewer. The tile reads "Opened" and there is no Open button; reopening is impossible. Quit and relaunch: still
   "Opened". In the data directory (`device-store/`) no plaintext image and no thumbnail exists for it.
3. Send a second view-once photo, open it, then lock the screen (macOS Ctrl+Cmd+Q, Windows Win+L, Linux the desktop's lock):
   the picture is gone at once on unlock; the tile reads "Opened".
4. Send a third, open it, then Settings > Linked devices > Unlink: the viewer closes before the unlink completes.
5. On a target the report lists `unsupported` (Linux X11 and Wayland have no OS exclusion API) or `unknown`: the Open answer
   is the refusal sentence and nothing is consumed; the tile still reads "View once".

Record the date, OS, compositor, build and result per target here, then set the status. A target that was not run stays
incomplete; do not generalize one OS's result to another.

## MSGR-23.7-DESKTOP — Reply to and react to a story, with a phone

Status: **PENDING (attended; not executed).** Not a lane criterion, and not required before opening the PR.

The automated proof is `test/story-reply.test.mjs` (the production path to a fake relay, decrypted by a real libsignal
device: one text with `storyContext` and one reaction with `story: true`, byte-identical to the shared vectors, one
1:1 envelope to the author for a group story too), `test/story-reply-ui.test.mjs` (the viewer over the shipped markup
and script on a fake DOM, the timers on a virtual clock) and `test/story-reply-transcript-ui.test.mjs`. None of them
can show a real phone receiving the reply, the measured focus ring and Tab order in a real window, or that a real
keyboard types no `r` into the field R focuses. Needs one linked computer and one phone running an MSGR-23.5 / 23.6
build, both on the live relay, with Stories on and the two accounts in an accepted 1:1 chat.

1. Phone: post a text story ("First tomatoes of the year. Bring a bag Saturday."). Computer: open Stories, open
   that story. Press R: the field "Reply to <first name>…" takes the focus, no `r` appears in it, and the progress
   bar stops. Type "Count me in", press Enter: the phone shows ONE new 1:1 message "Count me in" quoting
   "Your story · First tomatoes of the year. Bring a bag Saturday."; the computer's chat shows the reply under
   "Story · First tomatoes of the year. Bring a bag Saturday.". Click away from the field: the bar runs again.
2. Click "React ❤️", then "React 😂" and "React 🔥" on later stories: the phone shows "<Name> reacted <emoji> to
   your story" for each, and no reaction chip on any message; the computer's chat shows "You reacted <emoji> to
   <Name>'s story".
3. Phone: reply to and react to a story the COMPUTER posted. The computer shows "Your story · <first line>" and
   "<Name> reacted <emoji> to your story" (no OS notification for the reaction). After the story expires (24 h,
   or turn Stories off) the quote reads "Story no longer available".
4. Post a story to a group (Tenants Union style), reply from the phone: the computer shows the reply only in the
   1:1 chat with that phone's account, and a group member who is not the author sees nothing.
5. Press Tab from the story's last header control: focus moves to the field, then to the three react buttons, each
   with a visible white ring; Space, the arrow keys and M typed in the field do nothing else; Esc leaves the field
   without closing the viewer.

Record the date, OS and result here, then change the status to PASSED or FAILED. Named gaps this cannot close: a
phone-posted story is not held on the computer, so a reply to the computer's own story from the phone reads "Story
no longer available" only where the computer never held it.

## MSGR-23.21-DESKTOP — Post a photo or video story, with a phone

Status: **PENDING (attended; not executed).** Not a lane criterion, and not required before opening the PR.

The automated proof is `test/story-media-pick.test.mjs` (the dialog opened by the main process, the sanitized staging,
the 30 s probe over a controlled playback host, the pinned slot), `test/story-media-post.test.mjs` (one upload, the same
pointer to every recipient device, relay refusal, 409 / 410, decrypted by real libsignal devices),
`test/story-media-compose-ui.test.mjs` (the dialog over the shipped markup and script on a fake DOM) and
`test/story-media-contract.test.mjs` (the story-photo-group vector byte for byte); the segmented control is measured in
`npm run layout`. None of them can show the real OS file dialog, Chromium decoding a real 31 s H.264 file in the
private playback host, or a real phone receiving the story. Needs one linked computer (macOS, Windows or Linux), one
phone on the live relay with Stories on, and the two accounts in an accepted 1:1 chat, a JPEG with GPS Exif (a phone
camera photo), a 20 s `.mp4` / `.mov` (H.264 + AAC) and a 31 s one.

1. Computer: Stories, New story, Photo, Choose photo. The OS dialog lists images (jpg, jpeg, png); pick the GPS photo.
   The preview shows; type a 201-character caption: 200 stay. Post: the phone shows the story with the caption.
   Save the phone's copy and inspect it: no GPS Exif (the computer sanitized it before it was sealed).
2. Computer: Video, Choose video, pick the 31 s file: the line "Videos can be up to 30 seconds" shows, nothing is
   picked and Post stays disabled. Pick the 20 s file: Post is enabled; post it; the phone plays it.
3. With the network cut, Post: "Couldn't post. Check your connection." and the picture and caption stay; restore
   the network and Post again: the dialog closes and the phone shows ONE story (never two).
4. Pick a photo, press Esc: "Discard this story?" appears; Keep editing keeps the picture and caption, Discard closes.

Record the date, OS and result here, then change the status to PASSED or FAILED. Named gaps this cannot close: no
artboard draws the Photo / Video canvas, the preview or a video poster (a picked video shows no picture), and no
`duration` is written into a video pointer (no producer vector shows where it goes).

## MSGR-6.15-DESKTOP — A group photo, with the real OS dialog and an independent decoder

Status: **PENDING (attended; not executed).** Not a lane criterion, and not required before opening the PR.

The automated proof is `test/group-avatar.test.mjs` (the production service and the real isolated worker; the relay and the
object store faked), `test/group-avatar-ui.test.mjs`, `test/group-avatar-capability.test.mjs` and
`test/image-jpeg-encode.test.mjs` (the encoder read back through this repo's own decoder). None of them can show the real OS
file dialog, a real HEIC file, the JPEG a PNG becomes opened by an INDEPENDENT decoder, the painted pixels measured in the
Electron window (`npm run layout`, which needs the Electron runtime) or the relay's real 45-day expiry. Needs one linked
computer (macOS, Windows or Linux) in a group where its account may edit info, a second linked computer or phone in the same
group, a PNG with transparency, a JPEG with GPS Exif and an iPhone HEIC photo.

1. Computer: Group info, Edit, Choose photo, pick the PNG, Save. The chat row, the header and Group info show the photo
   and the transparent areas are white. Open the uploaded copy on another computer (or Preview / Quick Look) and confirm it is
   a normal JPEG: this is the independent decoder check of the worker's encoder.
2. Choose the HEIC photo: the line "HEIC photos aren’t supported. Choose a JPEG or PNG photo." shows and nothing is picked.
3. The other member's computer shows the same photo in its chat row and header after its next group refresh (up to 30 s).
4. Remove photo, Save: the photo disappears from the row, the header and Group info on both computers (initials remain).
5. Lock the screen or hide the window: no photo is drawn while it is hidden (the avatar shows initials) and it returns after.

Record the date, OS and result here, then change the status to PASSED or FAILED. Named gaps this cannot close: no artboard
draws a group photo (it fills the avatar's own box) and the suspected 45-day expiry of the relay's attachment (an expired
blob shows initials; it is not re-uploaded).

## MSGR-15.15-DESKTOP — Call history, with a phone

Status: **PENDING (attended; not executed).** Not a lane criterion, and not required before opening the PR.

Every call is recorded exactly once on THIS computer (its own sealed record; account sync does not carry call history, so the list
is per computer and the phone keeps its own). The automated proof is `test/call-history.test.mjs` / `test/call-history-clear.test.mjs`
(the production call machine, history service, system-row writer and real encrypted store over a fake clock, timers and sealed
steps), `test/call-history-capability.test.mjs` (the production dispatcher) and `test/call-history-ui.test.mjs` (the shipped
script over a fake DOM). They cannot show a real two-party call, what the OS draws or the measured layout of the Calls column
(no measured Electron layout of the column exists yet: it needs the Electron runtime and a GUI session, so the column's box, its 64 px rows and the
centred 13 px system row are observed here, and the layout evidence stays incomplete).

Set up: a built app linked to a test account, a configured msgr-server with TURN, and a linked contact's phone (msgr-ios).
1. Place a voice call from the phone, answer it on the computer, talk for about a minute, hang up. Open the rail's Calls entry.
   Expect ONE row for the contact reading "Incoming voice call · 1:0x", and no system row in the conversation.
2. Call again and press Decline: ONE row "Incoming voice call · Declined". Call and let it ring out (60 s) or have the caller hang
   up first: ONE row "Missed voice call" and ONE centred muted "Missed voice call" row in the conversation, the chat moved up.
3. Place a call from the computer, have the phone decline or not answer: ONE row each ("Busy" / "No answer"), none duplicated.
4. Quit the app, have the phone call (it cannot ring), reopen it: a call older than a minute becomes ONE missed row once.
5. Activate a missed row: the chat opens at its "Missed voice call" row; any other row opens the conversation.
6. Set the chat's timer, miss a call, wait past it: the row and the system row go. Delete the chat: its calls go. Unlink and relink:
   the Calls column is empty.
7. Compare the phone's own history: it records its own calls separately (no convergence is claimed).

Record the date, OS and result here, then change the status to PASSED or FAILED. Named gaps this cannot close: no Calls-list artboard
(the column reuses the chat row vocabulary), the chat row preview does not show "Missed voice call" (it shows the draft only).

## MSGR-12.2-DESKTOP — Native protection and authentication probes

Status: **PENDING (attended; not executed).** Not a lane criterion, and not required before opening the PR. Release is BLOCKED until
MSGR-16.14-DESKTOP records attended certification (and any explicit operator-approved exception) for every target below.

The automated proof is `test/protection-capability.test.mjs`, `test/reauth-capability.test.mjs` and `test/protection-evidence.test.mjs`
(the production policy and adapters over controlled inputs and a fake `systemPreferences` / `safeStorage`). They prove the rules (a window
flag, a present API or a simulated adapter never counts; storage is never reauthentication; the baseline withholds protected display and
denies unlock). They cannot observe what an operating system really captures or what a person really authenticates with. Only the probes do,
and ONLY on the host they ran on: a Windows or Linux row of the retained report is `executed: false` (incomplete) until someone runs it there.

Per target, on that host, after `npm ci --ignore-scripts` and `node node_modules/electron/install.js`:

1. `npm run protection:native-evidence` records screenshot exclusion from captured pixels (a positive control first: the capturer must see
   the window with protection off) into `test/fixtures/protection/retained/<digest16>/native-<platform>-<arch>.json`; recording history and
   the view-once window are recorded `unknown` (they need an attended recorder and the protected view-once viewer of MSGR-14.14-DESKTOP; MSGR-16.2-DESKTOP
   is the app lock, which consumes only the reauthentication rows).
2. `npm run auth:native-evidence` (attended: touch the sensor when asked, within 60 seconds) records credential storage and, on macOS,
   Touch ID into `native-auth-<platform>-<arch>.json`. Without `--attended` the Touch ID row stays `unknown` (`attended-required`).
3. `npm run protection:report` rebuilds `capability-report.json` and `capability-report.md` from the files of that directory.

| Target | Host requirement |
| --- | --- |
| macOS 13+ | Electron 45 runtime; Screen Recording permission granted to the Electron process (otherwise `screen-permission-<status>`, unknown); Touch ID hardware and enrolled finger for the attended step |
| Windows 10 (version 2004+) / Windows 11 | the same commands in a desktop session; before version 2004 a window is shown black, not excluded; Windows Hello has no Electron 45 API (`unsupported`) |
| Debian x64 and Ubuntu x64, X11 and Wayland | a desktop session of that compositor with Secret Service (libsecret) running; screenshot exclusion has no OS API (`unsupported`); Wayland capture asks through a portal |

Documented bypasses to confirm or refute on each host: macOS ScreenCaptureKit capturers and an external camera; Windows Recall / history
and remote desktop; X11 framebuffer readers and Wayland compositor dependence. The macOS account password, Windows Hello and Linux
reauthentication have no Electron 45 API and answer `unavailable`; real support needs a reviewed native addon (a later ticket).

Record the date, host, retained directory and result here, then change the status to PASSED or FAILED. Named gaps this cannot close: no
Windows or Linux host was available to the lane; no certification record exists (MSGR-16.14-DESKTOP owns it).

## MSGR-16.2-DESKTOP — Lock after idle and unlock through the OS

Status: **PENDING (attended; not executed on any OS).** Not a lane criterion. Release stays blocked on it: the certification owner is
MSGR-16.14-DESKTOP, and until its records exist `certifiedRecords()` is empty, so in THIS build the lock is DORMANT: it never arms (an
unlock could never be allowed, and a lock nobody can open would lock every user out for good). The dormancy is not silent: Settings >
Privacy > This computer shows its switch DISABLED with "Unavailable on this computer: its sign-in is not yet verified" (`lock.status`
answers `armed: false`, availability `uncertified`). Nothing here has been marked certified, and no weaker exception is implied.

The automated proof is `test/app-lock.test.mjs` (idle at N and default 5, the sleep gap, Cmd/Ctrl+L, launch, unlock success / cancel / failure /
unavailable / storage / simulated / stale / replay / re-lock during the prompt / single flight, switching OFF needing a fresh evaluation, an
off-schema record, and the production defaults staying unarmed), `test/app-lock-capability.test.mjs` (the registry shapes, the credential-free
requests, and the ONE gate every renderer route reaches: every channel but `lock.*` refused while locked), `test/app-lock-ui.test.mjs` (the
production cover script over a fake DOM) and `test/app-lock-layout.test.mjs` (the cover measured in Electron, a real key event, captured
pixels). They use a FAKE `systemPreferences.promptTouchID` and a certification record that is only a fixture; none can show what a real Touch
ID sensor, a Mac without one, Windows Hello or a Linux session does. Electron 45 offers a native prompt only through macOS Touch ID: the macOS
account password, Windows Hello and Linux answer `unavailable` (a reviewed native addon would be needed; a named gap).

For each target, with a build whose certification record for that target's reauthentication row (`reauth-touch-id`) was added by the
MSGR-16.14-DESKTOP review (so the switch is enabled):

1. macOS 13+ with Touch ID: set Lock after to 1 minute, leave the computer idle. Within about 15 seconds after the minute the window is
   covered ("Messenger is locked", Unlock) and no chat, preview, draft or call video shows. Press Unlock: the OS Touch ID sheet opens;
   Cancel keeps it locked ("Unlock cancelled"); a wrong finger keeps it locked; the right finger unlocks and the composer text is still there.
2. Press Cmd+L: it locks at once. In the call window (a call in progress) Cmd+L locks too and its video hides. Lock now in Settings does the same.
3. Quit and relaunch with the lock on: it opens locked.
4. Turn the switch off: Touch ID is asked; Cancel leaves it on. A Mac without Touch ID (or with no enrolled finger): the switch stays
   disabled with the unavailable note.
5. Windows 10 / 11 and Debian / Ubuntu: the switch stays disabled ("no supported sign-in prompt"); Ctrl+L locks nothing.

Record the date, OS, build and result per target here, then set the status. A target that was not run stays incomplete; do not generalize
one OS's result to another.

## MSGR-16.6-DESKTOP — Private OS-native message notifications

Status: **PENDING (attended; not executed on any OS).** Not a lane criterion, and not required before opening the PR. INCOMPLETE until run.

The automated proof is `test/message-notify.test.mjs` (content per level, group, Photo / File, view-once, grouping, expiry, focus), `test/message-notify-lock.test.mjs`
(the app lock FIXTURE and the OS screen-lock signal close and replace every shown notification; nothing reveals again), `test/message-notify-actions.test.mjs` (the
platform option table, Reply and Mark as read once, the target chat, receipts, requests) and `test/notification-settings-*.test.mjs` (the setting's record, dispatcher,
production script and measured layout). They use a FAKE Electron `Notification` class and the events the OS would send. None can show what the OS draws, stacks,
plays or removes. The app lock is dormant in production until MSGR-16.14-DESKTOP, so its clause is proven over the armed-policy fixture only; the OS screen lock
is the live trigger. Named gaps: Electron has no cross-platform thread id, so "grouped by chat" is one live notification per chat (close and replace); whether
Electron 45 renders a Windows toast button, and a macOS reply field, is only observed here; Linux has no actions; screen lock does not hide message notifications on
Linux, because Electron emits no lock-screen event there (same gap as media-protection.ts); the Notifications settings have no artboard
(`Desktop.dc.html` has only Group details > Mentions only, MSGR-16.7).

Set up: a built app (`npm run build`, `node node_modules/electron/install.js`) linked to a test account with two contacts and a group, notifications allowed
for the app in the OS, and a phone that can send.

macOS:
1. Settings > Notifications shows Name and message (selected), Name only and No name or message. Hide the app (Cmd+H) and have a contact send a text. Expect ONE
   notification titled with the contact's name, the text as its body, a reply field and a Mark as read button (they may sit under an Options menu).
2. Have the same contact send three more texts. Expect Notification Center to show one entry for that chat (the newest), not four; a second chat is a second entry.
3. Choose Name only, then No name or message, and repeat 1. Expect "New message" under the contact's name, then "Messenger" / "New message", and never the text.
4. Send a photo, then a PDF, then a view-once item. Expect "Photo", "File" and "New message".
5. Type a reply in the field and send it. Expect exactly ONE text on the contact's phone, the notification to go away, and nothing sent to another chat.
6. Press Mark as read. Expect the chat's unread count to clear, the phone to show it read, and a read receipt on the phone ONLY with Read receipts on.
7. With a notification showing, lock the screen. Expect it to be replaced by a quiet "Messenger" / "New message" one with no field or button, and no text on the lock
   screen. Unlock: nothing reappears. A message arriving while locked is "Messenger" / "New message". Try a reply from a notification that showed before the lock.
8. A message from someone not in your chats (a request): expect their name and "New message" with no reply or button.

Windows 10 / 11: repeat 1 to 8 with the window minimized; record whether a Mark as read button appears and works (a named gap) and that no reply field is offered.
Debian / Ubuntu: repeat 1 to 4 with the window hidden (not 7: the named Linux screen-lock gap above); expect no buttons and a click to bring the window forward.

Record the date, OS, build and result per target here, then set the status. A target that was not run stays incomplete; do not generalize one OS's result to another.

## MSGR-16.7-DESKTOP — Mute a chat, and Mentions only for a group, on real OS notifications and a second computer

Status: **PENDING (attended; not executed on any OS or second computer).** Not a lane criterion, and not required before opening the PR. INCOMPLETE until run.

The automated proof is `test/chat-mute-notify.test.mjs` (every duration at the millisecond, Always past the timer limit, expiry versus explicit Unmute, the mentions-only
clauses, mute plus mentions, the lock levels, read state and duplicates, over real libsignal frames and the production notifiers with a FAKE Electron `Notification`),
`test/chat-mute.test.mjs` (the policy table, the proposed `muteSync`, persistence across a relaunch, the sealed own-device send, the fail-closed reads),
`test/chat-mute-capability.test.mjs` (registry, preload, refusals, the contract record), `test/chat-mute-ui.test.mjs` (the Notifications row, the menu, the sound
gate in a fake DOM) and `test/chat-mute-layout.test.mjs` (the measured Electron layout). None can show what an OS draws or suppresses, and none can show a
second computer or a phone converging. Named gaps: `muteSync` is desktop-PROPOSED, so a phone ignores it and a phone's own mute never reaches desktop (the
"settings sync" clause is established between this account's linked computers only); desktop never sends a mention; the Dock / launcher / tray unread badge still
counts muted chats; `Desktop.dc.html` draws only Group details > Notifications, so the mute menu, the row-menu item and the row's "Muted" word are named gaps.

Set up: a built app (`npm run build`, `node node_modules/electron/install.js`) linked to a test account with a direct chat, a group and a phone that can send
(and, for 9, a second linked computer), notifications allowed for the app in the OS, the window hidden or minimized.

1. Chat row menu > Mute notifications… > Mute for 1 hour on the direct chat. Have the contact send a text. Expect NO banner and NO sound, the chat's unread badge to
   still count, and "Muted" in the row's time column. Nothing is posted when the hour ends for what arrived during it.
2. Wait past the end (or set the system clock forward) and send again. Expect a normal banner at the current content level.
3. Mute Always, relaunch the app, send a text. Expect no banner. Choose Unmute notifications: the next text banners at once.
4. With a banner showing, mute that chat: expect the banner to be removed. On macOS and Windows check Notification Center / Action Center holds none for it.
5. A muted direct chat's contact reacts to a message of yours: expect no banner and no in-window toast while focused on another chat.
6. Group details > Notifications > Mentions only. A text without a mention: no banner. A text that @-mentions this account (from the phone): one banner titled with the
   group, "<sender>: <text>". Mute the group for 1 hour and mention: no banner. After the hour, a plain text is silent and a mention banners.
7. Lock the screen with a mention banner showing: expect ONE quiet "Messenger" / "New message" replacement with no field or button; a plain text while locked posts nothing.
8. Mark the group read in the app: the banner goes and the chat's @ clears.
9. With a second linked computer open, mute a chat on the first: expect the second to follow (its row says Muted and a text does not banner there either).

Record the date, OS, build and result per target here, then set the status. A target that was not run stays incomplete; do not generalize one OS's result to another.
Windows and Linux hosts were not available for this ticket.

## MSGR-16.8-DESKTOP — Tray / menu bar, badge and start at login

Status: **PENDING (attended; not executed on any OS).** Not a lane criterion, and not required before opening the PR. INCOMPLETE until run.

The automated proof is `test/background-state.test.mjs` (the sealed per-computer record), `test/background-presence.test.mjs` (the close policy per platform, the tray's
closed copy, Open, Quit, the dot, a hidden login launch), `test/background-signal.test.mjs` and `test/background-chats-signal.test.mjs` (each unread writer moves the badge),
`test/unread-badge.test.mjs`, `test/login-item.test.mjs` (one registration per platform, no extra service), `test/background-capability.test.mjs` /
`test/background-ui.test.mjs` / `test/background-layout.test.mjs` (the two switches: dispatcher, production script, measured layout on the host that ran
`npm run layout`) and `test/background-evidence.test.mjs` (the real Electron tray on macOS arm64, `npm run background:evidence`: a node parent saw the process alive
after the window closed and exit 0 after Quit). They use a FAKE Electron (or, for the probe, the real one without `main.ts`) and cannot show what the OS draws.
Named gaps: the board has no tray, menu bar, dock badge or login-item artboard and no Settings row for them (the switches reuse the Privacy card, the tray icon is the app
icon resized, the dot is the shared accent token, every value in `src/main/tray-theme.ts`); Windows has no `setBadgeCount`, so its only unread surface while the window is closed
is the tray dot; Linux badges only under Unity-compatible launchers; the badge follows every activity write, a window close and focus, so a request accepted or a chat blocked
corrects it at the next one of those; there is no single-instance lock, so starting the app a second time while it runs in the tray starts a second process (a pre-existing
gap that this ticket makes easier to reach); `--msgr-background` is not passed by the macOS login item (the OS signal `wasOpenedAtLogin` is used there, unverified); the
login item is not offered in a development run (`electron .`).

Set up: a built, PACKAGED app linked to a test account with two contacts and a phone that can send.

macOS 13+:
1. Settings > Notifications > "When the window is closed": turn on "Keep Messenger in the menu bar when closed". Expect a menu bar icon (the app icon) whose menu is exactly
   Open Messenger, a separator, Quit Messenger, and whose tooltip is "Messenger".
2. Close the window (the red button). Expect the app to keep running, the icon to stay, and a phone message to arrive (a notification). The icon gets a dot while a chat is unread and
   no dot when the window is open or nothing is unread. The Dock icon shows the unread count.
3. Read that chat on the phone: expect the Dock badge and the dot to clear without opening the window. Open Messenger from the menu: expect ONE window (with the app lock or the
   screenshot protection, if on, applied as at launch).
4. Quit Messenger from the menu. Expect the process to end (Activity Monitor), the menu bar icon and the Dock badge to be gone, and no stale badge on the next launch.
5. Turn on "Open Messenger when you sign in", log out and in. Expect it to start with no window while "Keep Messenger in the menu bar" is on, and with a window if that is off. Check
   System Settings > General > Login Items lists Messenger once and nothing under background items. Turn the switch off: it disappears.
6. Unlink this computer: expect the menu bar icon, the badge and the login item to go.

Windows 10 / 11 and Debian / Ubuntu: repeat 1 to 6 with the tray (notification area / status area) in place of the menu bar; on Windows check Settings > Apps > Startup lists Messenger once (the
Run key; no Task Scheduler entry) and that no count shows on the taskbar (a named gap: the dot is the surface); on Linux check `~/.config/autostart/msgr-desktop.desktop` is the only file written, that
turning the switch off removes it, and, on a Unity-compatible launcher, that the count shows. With the tray off, closing the last window must quit the app on both.

MSGR-11.292-DESKTOP (review nits of MSGR-16.8), PENDING, attended, not executed on any OS (the automated proof is `test/background-nits.test.mjs` over a fake Electron and a spec reader of the Desktop Entry format, not GLib):
7. Linux: install the packaged app at a path containing a space, a double quote and a `$` (for example `/opt/My "App"/m$x/messenger`), turn on "Open Messenger when you sign in", and log out and in.
   Expect the app to start (GLib parsed the Exec line back to that exact path) and `~/.config/autostart/msgr-desktop.desktop` to hold `\\"` for each quote and `\\$` for the dollar. A path with a line break
   cannot be installed by hand-made means here: the switch must answer "This computer didn't allow it" and write no file.
8. macOS: with the menu bar item shown and a chat unread (the dot), flip System Settings > Appearance between Light, Dark and Auto while the window stays closed. Expect the menu bar icon and its dot to re-colour
   at once, without a relaunch. Repeat with the window open (the plain icon). Windows: flip Settings > Personalization > Colors > Choose your mode and expect the same for the tray icon.

Record the date, OS, build and result per target here, then set the status. A target that was not run stays incomplete; do not generalize one OS's result to another.

## MSGR-16.3-DESKTOP — Window protection policy

Status: **PENDING (attended; not executed on any OS).** Not a lane criterion. Release stays blocked on it: the certification owner is
MSGR-16.14-DESKTOP, and until its records exist `certifiedRecords()` is empty, so in THIS build protected rendering is always WITHHELD.
No weaker exception is granted: any rule weaker than "observed and certified" (for example keeping the MSGR-33.12 flag-only shield) needs
explicit operator approval before release.

What the build does: every sensitive window (the workspace window and the call window) has the platform flag
(`setContentProtection(true)`) on before it is first shown, and nothing turns it off. A chat whose peer requires screenshot blocking (and the
call video of that peer, and view-once) renders only when the MSGR-12.2 decision allows AND the flag applied; otherwise the chat is LOCKED with
"This computer can't confirm screenshot blocking" (macOS and Windows; Linux keeps "This computer can't block screenshots"), a multi-chat
column of such a chat loses its kept content and shows the same note, and the call window says "Video is hidden because this computer can't
confirm screenshot blocking." while voice goes on. This is a deliberate change from MSGR-33.12, where macOS and Windows merely shielded it.

The automated proof is `test/window-protection.test.mjs` (flag before show, the window inventory, the floor), `test/window-protection-policy.test.mjs`
(unknown, unsupported, failed, mismatched, simulated and unprotected results all withhold; a certified FIXTURE is the positive control; missing
native evidence never becomes a claim), `test/window-protection-ui.test.mjs` and `test/window-protection-layout.test.mjs` (the card, the column
note and the call note, measured in Electron). The native observation is `npm run window-protection:native-evidence`
(`test/fixtures/window-protection/retained/<digest16>/native-<platform>-<arch>.json`): screenshot exclusion is judged only from captured pixels
after a positive control; recording and history are `requires-attended-recorder` (unknown); a missing Screen Recording permission is an
executed unknown. None of this is a certification record.

For each target (macOS 13+, Windows 10 2004+, Windows 11, Debian / Ubuntu on X11 and on Wayland):

1. Launch against a linked test account. Open a chat whose peer requires screenshot blocking: it shows the locked card with the unverified
   title and no messages. Open it in a second multi-chat column: the column shows the same note and no old content.
2. Take a screenshot (Cmd+Shift+3 / Snipping Tool / the desktop's tool) and start a screen recording of the workspace window and of a call window
   (voice call, then video call with that peer): record whether each is captured, blank or absent, and whether the call window's note appears.
3. Check the history surfaces the OS keeps (Recent items, the task switcher thumbnail, Mission Control or Alt+Tab preview) and record what they show.
4. A chat whose peer does not require it opens normally.

Record the date, OS, build and result per target here. Windows and Linux hosts were NOT available to the lane, so they stay incomplete; do not
generalize one OS's result to another, and never mark a row passed from the flag alone.

## MSGR-13.9-DESKTOP — Keyboard shortcuts and right-click alternatives, on real keyboards

Status: **PENDING (attended; not executed on any OS).** Not a lane criterion.

The automated proof is `test/shortcuts-ui.test.mjs` (every row of the shortcut table per platform, with the other platform's modifier doing
nothing), `test/shortcuts-gate-ui.test.mjs` (focused fields, IME composition by three signals, every dialog / menu / toolbar of index.html,
a locked app, held keys, the column limits), `test/context-menus-ui.test.mjs` (right-click and Shift+F10 / ContextMenu on chat rows, folder tabs,
bubbles, members and attachments), `test/shortcut-keys.test.mjs` (the main process's chord list and the lock shortcut) and
`test/shortcuts-layout.test.mjs` (a REAL Tab key's focus rings, Shift+Enter, Cmd/Ctrl+W and Cmd/Ctrl+R measured in Electron). All of them
inject keys through Chromium's own input path (`sendInputEvent`) or a fake DOM; none can show what a human's keyboard does through the OS
and the real application menu, a real input method, or a screen reader.

For each target (macOS 13+ with a US and an AZERTY layout, Windows 10 and 11, Debian / Ubuntu on X11 and on Wayland):

1. Menu precedence: with the workspace focused, press Cmd/Ctrl+R (it must show the reply chip and NOT reload the page) and Cmd/Ctrl+W (it
   must close the active Multi column and NOT close the window; with one column it does nothing). Cmd/Ctrl+Q, C, V, X, A, Z, H and M keep
   their normal menu roles. Record any chord the OS or the shell takes first.
2. Chords: Cmd/Ctrl+K (search), N, F (search in chat), comma (Settings), Cmd/Ctrl+1..4 and Cmd/Ctrl+Enter with Multi on, Ctrl+Alt (Windows /
   Linux) or Cmd+Option (macOS) with Down / Up through the chat list. Ctrl+Alt+Up / Down is taken by some desktops (GNOME workspace switch,
   Intel graphics rotation on Windows) and never reaches the app: record it; it cannot be fixed in the app.
3. On macOS, Ctrl+K, Ctrl+F and Ctrl+N inside the composer stay the text field's own Emacs keys (kill line, forward, next line); on Windows
   and Linux Cmd / Meta + K does nothing.
4. Input method: with a Japanese or Chinese IME, composing text in the composer, Enter commits the composition and sends nothing; Cmd/Ctrl+K,
   N, F, W, R and the arrows do nothing while the composition is open and work again after it ends.
5. Dialogs: with the New message picker, a context menu, the image viewer or any confirm open, no shortcut moves focus behind it.
6. Right-click alternatives: Shift+F10 (Windows / Linux) or the ContextMenu key opens the menu on a chat row, a folder tab, a bubble, a
   member row (as an admin) and an attachment's Save button; arrows move, Escape returns focus to the control.
7. Screen reader (VoiceOver on macOS, NVDA on Windows, Orca on Linux): the search field, New message, Search in chat, Settings and Close
   window announce their `aria-keyshortcuts`; the focus ring is visible on every control above in dark and light.

Record the date, OS, build and result per target here. Windows and Linux hosts were NOT available to the lane, so they stay incomplete; do not
generalize one OS's result to another. Lock now (Cmd/Ctrl+L) is dormant in production until MSGR-16.14-DESKTOP certifies an unlock path.

## MSGR-13.11-DESKTOP — Keyboard and screen-reader workspace, on real assistive technology

Status: **PENDING (attended; not executed on any OS).** Not a lane criterion. MSGR-16.14-DESKTOP owns the aggregate release accessibility
certification; this entry covers only the controls the workspace has TODAY (a later feature ticket proves the keyboard, focus, accessible
name and reduced-motion behaviour of the controls it adds).

The automated proof is `test/workspace-a11y-ui.test.mjs` (the production index.html: every control, dialog and menu has an accessible name,
every aria reference resolves, and the production `focus-trap.js` keeps focus inside each of the eighteen aria-modal dialogs on Tab and
Shift+Tab, in a fake DOM with a native-Tab model), `test/workspace-a11y-motion.test.mjs` (a static cascade: every animation stops, or fades by
opacity only, under `prefers-reduced-motion: reduce`, including the typing row's exit) and `test/workspace-a11y-contrast.test.mjs` (both token
themes >= 4.5:1, the 32 / 44 px hit-target tokens). The owners' own suites prove Escape and focus return for each non-modal popover and menu
(named in `test/fixtures/a11y/inventory.mjs`). MEASURED in the real Electron window by `test/layout/a11y.mjs` (in `npm run layout`; the
retained report is re-derived by `test/workspace-a11y-layout.test.mjs`): the scaled layout at the 16, 24 and 36 px rem bases (36 = Windows
225%) and 1280 / 800 px (no region overlap, no sideways overflow, overflowing labels ellipsize, every shown control >= 32 px and the touch
controls >= 44 px), the reduced-motion stops with a no-preference positive control, REAL Tab / Shift+Tab inside a modal dialog, and a REAL Tab
walk of the whole workspace (every rail, chat-list, column and composer control reached in document order with a painted focus ring, each
numbered Multi column reached and named "Window N: <chat>"). The scaled-layout step is therefore automated and no longer listed below. None
of these can show what a real screen reader, the OS settings themselves, another OS's host or a finger does.

For each target (macOS 13+ with VoiceOver, Windows 10 and 11 with Narrator and NVDA, Ubuntu with Orca):

1. Tab through the workspace from the rail to the list, the active column and the composer, in the light and dark themes: every control is
   reached, none is skipped or hidden, and every one shows the focus ring. Open each modal dialog (a delete / block / report / leave confirm, the
   reaction picker, the image viewer, a story dialog, Add members): Tab and Shift+Tab never leave it, Escape or Close returns focus to the
   control that opened it. The New message picker, New group, Message requests and the nickname sheet are NOT traps (anchored popovers): Escape
   returns focus to the opener.
2. Screen reader: icon-only buttons (Close, Previous / Next image, Search in chat, Details) announce their names; a dialog announces its title;
   a menu announces its name and its items; with Multi on, Cmd/Ctrl+1..3 announces "Window N: <chat>"; a chat that is typing announces "<Name>
   is typing" ONCE (a group: "Ines and Jonas are typing"), not letter by letter and not twice.
3. Reduced motion: turn on the OS setting (macOS Reduce motion, Windows Show animations off, GNOME Enable animations off). The typing shimmer and
   dots hold still, a typing row that goes away does not slide, a toast and a received message arrive without movement (a fade only), and a story
   bar does not run.
4. Touch (a Windows touch screen): New message, Search in chat, Add attachment and the quiet buttons are comfortable to hit at 44 px.

Named gaps, none claimed passed: Desktop.dc.html has no focus, reduced-motion or large-text artboard; the measured probe runs only on the
lane's host (no Windows or Linux report) and sets the rem base directly, not through the OS text-size control (macOS has none text-size.ts
reads); the accessibility tree and the painted contrast are not measured in Electron (the contrast is a token computation); controls of
undelivered tickets are not required to exist. Record the date, OS,
assistive technology, build and result per target here. Windows and Linux hosts were NOT available to the lane, so they stay incomplete.

## MSGR-16.16-DESKTOP — Performance targets on the target hosts

Status: **PENDING (attended; not executed on any target host).** Not a lane criterion. The six targets are the specification's PROPOSALS; no
engineering approval exists (`thresholdApprovals()` is empty), the memory budget is a "proposal" at `docs/product/desktop-spec.md` line 334 and a "hard
limit" at line 370 with no stated unit, and `npm run perf:release-check` REFUSES today. MSGR-16.14-DESKTOP owns the release decision. The durable
conflict record and the exact workload are in `docs/evidence/performance-msgr-16.16-desktop.md`; the generated report is
`test/fixtures/perf/retained/<digest16>/performance-report.{json,md}`.

The automated proof is `test/perf-policy.test.mjs` (the targets pinned exactly, every refusal reason by its own fixture), `test/perf-startup.test.mjs` and
`test/perf-memory.test.mjs` (the retained artifacts of `npm run bench:startup` and `npm run bench:memory`, re-derived, plus the launch and media failure
classification), `test/perf-report.test.mjs` and `test/perf-release-check.test.mjs`. They ran on ONE macOS arm64 host, so nothing below is generalized
from it. Nothing here times anything at check time.

What the lane could NOT establish, and an operator must, per host (macOS 13+, Windows 10, Windows 11, Debian x64, Ubuntu x64):

1. The reference machine: the spec says "a mid-range laptop" and defines none. Engineering names one; the startup target stays `target-host-undefined`
   until then. Run `npm run bench:startup` on it, and record cold launch AFTER A REBOOT, which the harness does not measure.
2. The same two benches (`npm run bench:startup`, `npm run bench:memory`) and the upstream three (`npm run bench:search`, `npm run bench:transcript`,
   `npm run messages:evidence`) on every required host, then `npm run perf:report`; the report must show a measured outcome for every target and host.
   Windows 10 / 11 and Debian / Ubuntu x64 hosts were NOT available, so each is `incomplete` / `host-unavailable`.
3. Delivery over a real network to a real phone: the 14.1 artifact uses an in-process relay fake, so "reaches the phone within 1 s" is `controlled-only`.
   Send from this computer to a phone on a real network ten times and record the phone's own receive time.
4. The OS keychain unwrap and the real `main.ts` link composition are not on the measured startup path; time a launch of a really linked install.
5. Memory with three media-loaded columns on a real linked install (the harness's main process also hosts its fixture), read in the OS's own monitor
   (Activity Monitor, Task Manager, `smem`) beside `app.getAppMetrics()`, and record which unit the figure is in.
6. The engineering decision: confirm or change each threshold, say whether 400 MB is a proposal or a hard limit, and in MB or MiB. Only then add the
   approval records `performanceReleaseDecision` reads; until they exist the check refuses.

Record the date, OS, build and result per target here. A target that was not run stays incomplete; do not generalize one OS's result to another, and never
mark a row passed from a controlled or undefined host.

## MSGR-16.14-DESKTOP — Signed release matrix and the fail-closed certification gate, on the native hosts

Status: **PENDING (attended; nothing below was executed by the lane).** Owner: the **MSGR operator**. Not a lane criterion. This build contains the gate, not a
certified release: `certifiedRecords()` (`src/main/protection-capability.ts`) and `thresholdApprovals()` (`src/main/performance-policy.ts`) are EMPTY, so
`npm run release:check -- --aggregate` can never exit 0 and `.github/workflows/release.yml` can never publish until the operator records every row below.
The manifest is `src/main/release-readiness.ts` (`msgr-release-readiness/1`, one row per obligation, every row `incomplete`); the durable record of the
unresolved decisions is `docs/evidence/release-readiness-msgr-16.14-desktop.md`; the retained negative-path run is
`test/fixtures/release/retained/<digest16>/release-gate-cases.json` (`npm run release:evidence`).

The automated proof is `test/release-gate.test.mjs` (every refusal by its own fixture), `test/release-check.test.mjs` (the real CLI), `test/release-readiness.test.mjs`,
`test/release-workflow.test.mjs` and `test/release-contract.test.mjs`; their pre-fix red run is `test/fixtures/release/retained/msgr-16-14-prefix-red.log`. They ran on
ONE macOS arm64 host with no signing identity, no policy and no release configuration, so every native claim below is still open.

Host and credential requirements (identifier NAMES only; never put a value in this file, a log or argv): macOS 13+ on arm64 and on x64 with `MSGR_MAC_SIGN_IDENTITY`,
`MSGR_MAC_NOTARY_PROFILE`, `MSGR_APP_ID`; Windows 10 and Windows 11 on x64 and arm64 with `MSGR_WIN_CERT_SHA1`, `MSGR_WIN_TIMESTAMP_URL`; Debian and Ubuntu x64 with
`MSGR_DEB_SIGN_KEYID`, `MSGR_DEB_MAINTAINER`. Every host also needs the operator's `msgr-release-config/1` file (`MSGR_RELEASE_CONFIG`) and the independently held
`msgr-release-policy/1` file (`MSGR_RELEASE_POLICY`: the trusted evidence issuers; it is never read from this repository).

Per installer target (`darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`, `linux-x64`), on its own native host, record each row of the manifest:

1. `sign`: `MSGR_RELEASE_CONFIG=<operator file> npm run installer -- <target>`, then the OS verification of the manifest row (`codesign --verify --deep --strict` and
   `spctl --assess` on macOS, `signtool verify /pa /all /v` on Windows, `dpkg-sig --verify` on Debian / Ubuntu).
2. `notarize` (macOS only): the same installer run submits and staples; verify with `xcrun stapler validate <dmg>`.
3. `clean-install`: install the signed artifact on a CLEAN host (Windows 10 and 11 separately, Debian and Ubuntu separately) and observe the link screen.
4. `update`: build version N and N+1, publish N+1's signed update manifest at the operator's feed, launch N, observe the signed offer and `update.install`.
5. `uninstall`: remove the app with the platform's own mechanism and observe no install tree and no Messenger process.
6. `native-crypto-storage-load`: `npm run probe` on the host (the pinned libsignal prebuild loads and the encrypted device store opens), plus the prebuild inside the
   installed app.
7. `updater-trust-feed`: `npm run release:check -- --target <target> --artifact <file> --evidence <signed evidence> --manifest <signed update manifest>`; it must
   exit 0 on the native host (it re-derives the digest, commit, version, signing identity, build-time trust root and feed, native module, and re-runs the OS tools).

Then, for the whole release: the protection rows of MSGR-12.2 / 16.2 / 16.3 / 14.14 / 15.12 on each of the seven protection targets (`npm run protection:native-evidence`,
`npm run auth:native-evidence`, `npm run protection:report`, and a certification record per row; no weaker exception without the operator's approval), the aggregate
accessibility row (VoiceOver, Narrator, Orca), every performance row of MSGR-16.16 on its hosts, and the engineering decision for the memory budget (unit MB or MiB,
classification hard-limit or proposal). Issue the signed evidence with the operator's issuer key (the issuer tool is held by the operator, not by this repository),
configure its public key in the policy, then run `npm run release:check -- --aggregate --artifacts <dir>`. Record the date, host, build and result per row here.
A row that was not run stays incomplete; the gate refuses a handwritten flag, a recording fake, evidence that carries its own trust root, and any untrusted issuer.
