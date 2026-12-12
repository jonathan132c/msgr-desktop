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
