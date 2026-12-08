# Received voice notes — MSGR-14.24-DESKTOP

Current-source status (darwin-arm64, Electron 45.0.0, Node 24 in the lane's sandbox): typecheck, `npm run lint`
(which syntax-checks the voice files) and fresh builds passed. The voice suites ran 84 tests: 83 passed, 0 failed, and 1 skipped as
incomplete (the real-phone capture, below). The retained reports were regenerated through their producers in this
checkout for the current sources, voice source digest `809388ee308dab469c7893a0801aa49e5965ec7fc76649a6d6671e99ae55094f`
(`test/fixtures/voice-notes/evidence.mjs` `digest()`; both retained reports record it as `sourceDigest`): `cases.json` +
`playback.tap` (`voice:evidence`, exit 0, 111 named cases), `ui-darwin-arm64.json` + its three screenshots
(`voice:ui-evidence`, 16/16 checks, status `observed-controlled`), `test/probe/reports/darwin-arm64.json`
(`probe`, 86/86) and `test/fixtures/viewer/retained/viewer-cases.json` (`viewer:evidence`). `test/lint-coverage.test.mjs`
requires every shipped `.mjs`/`.cjs` file, including the voice files and `scripts/source-evidence.mjs`, to be in
`npm run lint`, which the gate plan's lint phase runs. The workflow still
owns `npm run check`.

What the current sources cover, all exercised by the runs above: native buffer cleanup, playback cancellation, shared target
authorization and capability value validation. Private media commands and replies are validated, with regressions for
output-state mismatches and disposal. Conversation navigation cancels the target recorded at trusted activation, even when
the play/status replies have not reached the renderer yet. UI regressions hold the real managed ciphertext read and the
loading-state reply, switch chats or remove the voice row, wait for the production stop acknowledgement, then release
both late results and check that no decoder or output starts. Concurrent status consumers share one bounded revision wait,
so one caller cannot wake another with unchanged state and start a polling loop. Dispatcher/controller regressions cover
broadcasting a loading transition, two successive deadline rounds with output-clock positions, and the immediate
protected reset to every waiting caller.

The private decoder checks the declared audio sample rate as well as the container timescale when bounding sample-table
duration. It rejects a projected 48 kHz PCM allocation above 128 MiB before creating AudioContext, and it refuses
duplicate sample descriptions. `test/voice-isolation.test.mjs` drives the shipped private decoder script with a counted
decoder edge: low-rate over-duration input, stereo and timeline allocation overflow, and duplicate descriptions must
return `decode`, erase the compressed handoff and close the port without calling the decoder. The retained genuine AAC
fixture and a bounded differing-timescale fixture are admitted to that edge. Those Node checks do not establish real AAC
decoding. Real decoding was observed separately in Electron (`ui-darwin-arm64.json`).

Phone snapshots can change a playing chat's authorization. `sync.ts` sends the same revalidation signal as history and
account-state writes, before progress persistence and chunk cleanup. A refused snapshot write rechecks the still-readable
state too. `test/voice-lifecycle.test.mjs` has real-receive cases for both active and paused notes when a snapshot makes the
chat pending or blocked. Those cases hold the later progress persistence, wait for the snapshot signal and check that the
output is already disposed without a status poll. A separate store-refusal case keeps authorized playback.

The retained controlled evidence is under `test/fixtures/voice-notes/retained/`: `cases.json` + `playback.tap`
(`npm run voice:evidence`, named TAP cases, exit 0, source digest), `fixture.json` + `received.m4a` (`npm run voice:fixture`,
system afconvert AAC) and `ui-darwin-arm64.json` + screenshots (`npm run voice:ui-evidence`, status `observed-controlled`).
Native audibility, a physical OS lock, Windows/Linux hosts, a real phone send and the attended release checks remain
**unverified**. `pending.json` lists those gaps. It is a pending inventory, not a passed proof artifact.

Provenance: `input/desktop-2026-10-23/original-spec.md` and the ownership map
`input/desktop-2026-10-23/coverage.md`. The effective ticket splits the historical combined voice row:
MSGR-14.24-DESKTOP owns received playback, the desktop shared attachment wire encode/decode, and encrypted storage;
MSGR-14.13-DESKTOP owns recording. The existing attachment transfer remains MSGR-14.10-DESKTOP.
No registration or recovery-key authority moves from the phone.

The only wire codec is still `attachments-codec.ts`: MSGR-5.5-IOS attachment documents, `audio/mp4` AAC in M4A,
duration in milliseconds, SHA-256 of the ciphertext checked before chunked native AES-256-GCM opening. The existing phone
JSON vector establishes wire compatibility only. It is not playable audio and does not establish real phone interoperability.
`msgr-attachment/1` records now keep duration and viewOnce, including durationMs from imported history. Older records
without a duration remain readable. An older pointer with no known viewOnce value fails closed for ordinary playback.
Playback uses the duration the decoder derives. Ordinary playback accepts one received, live, non-view-once note in a
chat that is listed now and not blocked. Pending requests and outgoing files have no playback controls in this ticket.
`findVoiceTarget` in `voice-boundary.ts` is the shared production lookup that main and the receive/playback fixtures use.
The authorization tests send real synced block/delete/snapshot changes and advance the expiry deadline the receive created.
The fixture wires the production history, account-state and initial-snapshot revalidation callbacks exactly as main does.
Revoking authorization through a snapshot does not depend on the one-second renderer status wait.

Cached playback verifies the exact sealed length and the ciphertext digest before a single native chunk-opening pass.
Digest work checks the playback abort signal between slices. The opening pass owns one bounded plaintext allocation;
an abort erases that allocation and its temporary key/nonce copies at once. Each native decipher's provisional
`update()` buffer is erased on success and on a tag/key failure, including when `final()` throws. No unauthenticated
partial plaintext reaches the isolated output. The tests observe the real crypto calls and allocations, then wait for
the digest or output acknowledgement's own named signal to exercise cancellation. They do not replace the cryptography.

Desktop.dc.html has a `Voice message · 0:42` list preview but no playback-controls artboard. The controls reuse native
buttons/select and the existing file-control vocabulary, `--size-control`, spacing, surface, text and focus tokens.
The generated tokens.css is unchanged. New message rows use kind `voice`; the rest of the existing messages.list schema is
unchanged. Five capabilities carry only opaque refs and bounded state: voice.play, voice.pause, voice.setSpeed,
voice.stop and voice.status. The revision wait gets immediate protection resets independently of transcript polling.
Concurrent callers share that wait and its single one-second timer; a state change or the deadline answers all of them.
The dispatcher rejects malformed refs, unsupported or non-finite rates and invalid revisions before calling any handler.
Replies require schema version 1, a known state word, an empty or opaque ref, integer position/duration between 0 and
600,000 ms with position no greater than duration, a supported rate, and a nonnegative safe-integer revision.

Compressed audio goes from main memory through a private port to a separate sandboxed Chromium host. That host has an
in-memory session, cache disabled, no account preload and no network or permission authority. Its request filter admits
exactly its page and script. It validates unfragmented single-track mp4a sample tables before decodeAudioData, within
16 MiB compressed, 600 seconds, two channels, 48 kHz, 128 MiB of PCM and a 15-second request deadline. Unsupported
containers fail closed. Before posting, main checks that offsets are finite and rates supported, allows one load per host,
requires an initial position of zero, and refuses a speed acknowledgement that changes the host's last acknowledged
playing/paused state. Such a reply disposes the host at once, so the controller and the audio output never disagree.
A disposed request settles at once; its late replies, completion events and crash notifications cannot restart output.
PCM and Web Audio output stay in that host. It creates no media URL and no plaintext playback file. On protection, main
mutes and destroys the host synchronously, invalidates generations, aborts and zeroes owned plaintext and clears state. The
existing media-protection.ts policy and the image/GIF worker are unchanged. Durable encrypted conversation attachments
remain after a lock; the existing shared wipe removes them on unlink. Unlock never resumes audio automatically.

| Proof group | Production path and controlled edge | Current-source evidence |
| --- | --- | --- |
| Wire/storage/reopen | Codec, live libsignal receive, sealed device store, history import | Passed (cases.json, controlled) |
| Play/pause/rates/completion | Dispatcher, controller and injected output clock | Passed (controlled sink); real output clock measured at 1/1.5/2x in ui-darwin-arm64.json |
| Keyboard and conversation reachability | Shipped search.js/voice.js and dispatcher; trusted Enter/Space/Tab/type-ahead in Electron | Passed on darwin-arm64: focus ring, Tab to speed, keyboard speed, shared-token hit targets at 480/800/1600 |
| Transport/integrity/decrypt | Real attachment routes/transfer/AEAD over controlled ticket, socket, truncation, digest, tag/key faults | Passed (cases.json, controlled) |
| Decode refusal, crash, deadline | Private protocol, timeout seam, malformed authenticated media | Passed (controlled) plus a real isolated Chromium decode refusal (ui-darwin-arm64.json) |
| Lock/unlink/expiry/stale replies | Existing lock binding, unchanged policy, unlink service, production controller | Passed (controlled signals); physical OS lock remains pending |
| Privacy/isolation | Canary-validated store scan, ciphertext egress, source boundary checks | Passed (controlled); separate sandboxed media process measured; native crash/profile scan remains pending |
| Genuine AAC/backend/UI | System-generated AAC fixture, shipped renderer/preload/dispatcher and real isolated Chromium output | Observed-controlled on darwin-arm64; no human listened; Windows/Linux unobserved |
| Phone-sent note playback | `test/voice-phone.test.mjs`: a retained MSGR-5.5-IOS capture (the phone's attachment document and its uploaded ciphertext, format in `test/fixtures/voice-notes/phone/README.md`) goes through real receive, `attachments.voice` and `voice.play`. The driver is proven on a desktop-built self-check capture. | Incomplete: no phone capture is retained yet, so the phone case is skipped as incomplete, not passed |
| Phone, native OS, signing, release | Real phone/service credentials and operator observation on supported hosts | Incomplete; inherited deferred observations remain pending |

How to refresh, from this worktree after its dependency setup:

1. Build a fresh dist before the compiled-output suites. `npm run voice:evidence` retains the named TAP cases, terminal exit
   status, command, host/runtime and source digest. It includes the phone-capture driver and its explicitly skipped,
   incomplete phone case when no capture exists. The other adjacent regression suites remain the approved plan's groups.
2. `npm run voice:fixture` generates a synthetic tone with the system AAC encoder (macOS afconvert, otherwise an installed
   ffmpeg AAC encoder). It retains the fixture's real digest/provenance and removes its source WAV. A missing encoder is a
   missing prerequisite; never substitute a WAV-only pass. The generated tone is test input, not decrypted user media.
3. `npm run voice:ui-evidence` runs real AAC decoding, the production controls, Enter/Space/Tab and speed selection,
   output-clock timing and computed geometry at 480/800/1600 widths, and retains JSON/screenshots. The Chromium behavior it
   reports is controlled evidence, not a human hearing sound or a phone send. A missing or unsupported runtime/backend stays
   incomplete.
4. Refresh affected existing artifacts through their producers when their gates name them stale (attachments:evidence,
   viewer:evidence, gif:evidence, probe, layout, bench:search, bench:transcript). Never just replace a digest.
   The gate's setup phase (`scripts/source-evidence.mjs`) heals every stale digest-keyed set (probe, layout, voice, profile,
   transcript, search, messages) by running its producers; a set it does not cover fails its freshness test. The workflow runs `npm run check`.
5. `npm run voice:native-evidence -- --scenario os-lock` (also unlink, phone-received, attended-release) writes an
   incomplete prerequisites record and cannot certify an observation. The MSGR operator must retain real per-host
   OS/device/signing reports separately after observing each scenario. macOS 13+, Windows 10/11 and supported Linux hosts,
   real phone credentials, signed packages and native assistive technology remain unobserved here.

Red observations captured while producing this evidence (each first failed in `ui-darwin-arm64.json`, then was fixed):
the play button was `disabled` while loading, which dropped keyboard focus so Space paused nothing (now `aria-disabled`;
test/voice-ui.test.mjs records every `disabled` write); the fixture re-paired Alice for each receive, so a second note never
landed (test/voice-contract.test.mjs pins two distinct rows); the evidence writer read spec output, so `cases.json` named
no cases (now TAP). No pre-fix red run of the original metadata gap was retained. This implementation does not upgrade the
existing deferred phone, native lock/audio, Windows/Linux or operator-attended release observations.
