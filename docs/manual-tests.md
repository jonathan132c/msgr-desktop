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

## MSGR-14.13-DESKTOP: recording a voice note with the native microphone permission

Status: **PENDING (attended; not executed).** The MSGR operator runs it on each native host with a signed build and
linked test credentials; `npm run voice-record:native-evidence -- --scenario <name>` only records the unmet prerequisite.

The automated proofs are the controlled production-path suites (`test/voice-record*.test.mjs`, retained by
`npm run voice-record:evidence`) and the controller-run Electron probe (`npm run voice-record:ui-evidence`: Chromium's fake
capture device, the real capture host, AAC encoder, sealer and playback decoder). Neither observes the OS prompt, a physical
microphone, a physical lock or a phone.

On a signed build (macOS 13+, Windows 10/11, supported Linux), with a test account linked and a direct chat open:

1. First Record: the OS asks for the microphone with the app's reason ("…uses the microphone you choose to record voice
   messages."). Choose Don't Allow: the chip says microphone access is off and nothing records; no capture process starts.
2. Allow it in system settings, Record again: recording starts; the elapsed time counts; Stop and send delivers the note.
3. With a built-in and a USB microphone: Choose microphone lists both; pick the USB one, record, and confirm (speaking into
   each) that only the USB one is heard on playback. Unplug it mid-recording: the note ends as unavailable, nothing is sent,
   no other microphone takes over.
4. Lock the screen (and separately minimize the window) while recording: recording stops at once, nothing is sent, unlock
   resumes nothing. Unlink while recording: the same, before any network wait.
5. Play the sent note on this computer and on the linked phone (MSGR-5.5-IOS): both play the same audio.
6. Keyboard only, then with VoiceOver / Narrator / Orca: reach Choose microphone and Record, hear the state changes.

Record per host: OS + version, build, date, operator and each step's result, then change the status to PASSED or FAILED.
