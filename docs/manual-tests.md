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
   host, relay-only, DTLS-SRTP, Opus) through the loopback TURN fixture on this machine's IPv4 address. Nothing plays on the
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
