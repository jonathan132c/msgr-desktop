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
