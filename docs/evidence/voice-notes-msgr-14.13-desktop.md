# MSGR-14.13-DESKTOP voice recording evidence

Provenance is `input/desktop-2026-10-23/original-spec.md` and the ownership map is `input/desktop-2026-10-23/coverage.md`. The proposed desktop boundary is recorded in [the ticket contract](../../contracts/msgr-14-13-desktop.yaml).

The composer uses the shared desktop control tokens. The board's `design/msgr/Desktop.dc.html` supplies the composer and a voice-note list preview. The recorder and microphone picker reuse those controls because the export has no recorder or picker artboard.

The registry defines eight typed recording capabilities. Only the isolated preload can invoke recording start, after a trusted pointer or keyboard gesture on Record in a listed, unblocked direct chat. Main checks eligibility before and after the native confirmation, and invalidates an open confirmation on Cancel or media protection. The picker uses per-launch microphone references and requests no recording permission. macOS asks for microphone access after Record. The capture host uses the selected device ID exactly. Its Web Audio worklet owns PCM and its WebCodecs encoder sends bounded AAC-LC frames to main. The recorder muxes 48 kHz mono AAC into M4A in memory, seals it through MSGR-5.5-IOS, and reuses the signed attachment upload and encrypted managed store. Stop and the ten-minute limit send the note. Cancel and media protection dispose of pending capture and staged retries. The encrypted store publishes the history and outbox together. Sent playback opens managed ciphertext through the existing playback controller.

Hosts where Electron lacks the required WebCodecs AAC configuration report recording unavailable before acquiring a microphone.

## Source-readiness repair

Gantry passed 35 recorder, 19 send and 3 privacy tests in the latest repair. With concrete microphone IDs and a live track, removing the original default or changing the default before Stop discarded the note. An unchanged default sent one note. The composer displayed the permission denial after a failed picker refresh. The capture-host test invoked both handlers installed on the private session during listing, pending native authorization, capture and disposal. [Supervised results](../../test/fixtures/voice-notes/retained/recording-supervised.log)

While the conversation write was held, the send fixture observed the original encoded document. Cancel erased its bytes before the write resumed, and the document underwent zero base64 conversions. Lock also erased the pending document. After a successful commit, both devices in a server-corrected recipient set decrypted the same note.

The supervised build and launch probe passed. After the final source change, `node test/fixtures/voice-notes/write-retained.mjs` regenerated the playback and recording TAP reports (54 of 54 recording cases passed), `electron test/probe/voice-record.mjs` regenerated the macOS arm64 Electron recording UI report, and `node test/fixtures/messages/write-retained.mjs` regenerated the message latency report. The voice evidence and latency freshness checks then passed against the current sources.

The recorder keeps its sealed retry until the outbox accepts the peer envelope and the history write succeeds. Gantry exercised rejection after a successful object PUT, failure of the history write, and a retry with one microphone acquisition and one delivered note. The playback checks query the transcript and try the attachment reference while the activity write is still held, including after Cancel and after lock followed by unlock.

The Electron recording probe and the production window now bind the same IPC handler. The controlled handler test observed zero acquisitions on native Cancel and while a second dialog was pending, then one acquisition after Record. The picker returns all bounded device views in one reply, reports enumeration failure, and coalesces device-change events during capture.

The earlier controlled producers recorded 122 passing playback tests with one skip and 46 passing recording tests. The retained Electron recording report describes that earlier macOS arm64 build.

## Encrypted-store restart

The earlier implementation exposed a pending envelope to a fresh mailbox during a cancelled history write. The store now prepares the encrypted media separately and collects the attachment pointer, conversation activity, outbox and history writes while their owners hold their write queues. It seals those records in a journal and checks recording eligibility immediately before promoting it. Recovery removes abandoned temporary files and replays a promoted journal before opening the mailbox.

The recovery fixtures take copies of the actual encrypted profile at named filesystem and history boundaries. One opens the copy with the manifest write held after Cancel. Another opens a copy after promotion and before the managed blob rename, then flushes the recovered mailbox twice and compares the envelope, transcript and attachment with the original.

Gantry passed all 30 recorder cases, 19 recording-send cases and the filesystem privacy case. Cancel at the final journal write left zero messages and zero managed attachments after reopening. Reopening after promotion yielded one original envelope across two flushes. [Supervised check output](../../test/fixtures/voice-notes/retained/recording-supervised.log)

The voice evidence, recording UI, layout, transcript benchmark and message latency reports were regenerated on macOS arm64. The affected evidence and recording suites then passed 96 tests.

## Microphone selection and chat eligibility

Two recorder instances enumerated the same synthetic inputs. Passing the first instance's microphone reference to the second left its own selection intact. Only Record acquired that input.

With the phone fixture's synced chat list in encrypted storage, Record opened zero native confirmations for a pending request, a group, Note to Self and an unknown chat. Blocking an accepted contact while its confirmation was open prevented acquisition even after the fixture answered Record. A subsequent attempt while blocked opened zero additional confirmations. Gantry passed both cases and the filesystem privacy case. [Supervised privacy results](../../test/fixtures/voice-notes/retained/recording-privacy.log)

## Permission in context and the chosen microphone, end to end

[The device suite](../../test/voice-record-device.test.mjs) and [the UI suite](../../test/voice-record-ui.test.mjs) run one production chain ([fixture](../../test/fixtures/voice-notes/record-chain.mjs)): the shipped composer and preload over the shipped markup, the workspace IPC binding with its native Record prompt, the recorder, the private capture host and its capture and worklet scripts. Electron's runtime objects, the OS answers, the AAC encoder, time and the upload port are controlled. Nothing asked for the microphone before a trusted Record. The prompt was parented to the workspace window and never shown for a group chat, an unfocused window or the generic channel. A dismissal or an OS denial opened no track, staged nothing and left only Record, with the denial said. Every capture asked for the chosen input exactly. Stop sent one M4A and stopped that track, Cancel sent nothing, and an unplugged choice failed as unavailable with no other input requested. This is not native OS permission or phone playback evidence; those rows below stay incomplete.

## Earlier controlled observations

- The host supervisor rebuilt the candidate and passed all 38 cases across the recording, send and privacy suites. The capability suite also passed its request and reply checks for opaque chat and microphone references, revision and index bounds, and rejection of private fields or malformed device labels. [Dispatcher tests](../../test/capabilities.test.mjs)
- The regenerated Gantry TAP covers a pending device check racing with Stop, messages arriving before microphone authorization, PCM erasure during a normal Stop, and simultaneous recording and playback on confirmed unlink. The ticket refusal case verifies a fresh ticket and identical sealed bytes across PUT attempts, with one microphone acquisition. [Recording TAP](../../test/fixtures/voice-notes/retained/recording.tap) · [Case report](../../test/fixtures/voice-notes/retained/recording-cases.json) · [Playback TAP](../../test/fixtures/voice-notes/retained/playback.tap)
- The send fixture verifies ciphertext with an independent peer parser, reopens the encrypted store and plays from managed ciphertext with the object store disconnected. The 600-second case supplies 28,125 AAC packets and checks the delivered sample table and the isolated playback host's container validation. It substitutes the Web Audio decoder.
- The recording privacy test detected a planted file that had already been deleted, observed zero writes during capture, and inspected the bytes written to the attachment store's temporary file before its atomic rename. After an interrupted upload and retry, the synthetic peer recovered the marked audio. The observed writes and transport contained none of the media marker, microphone ID, microphone label, M4A signature, attachment key or nonce. The recording, failure and retry paths made zero console calls. [Privacy test](../../test/voice-record-privacy.test.mjs) · [Gantry result](../../test/fixtures/voice-notes/retained/recording-privacy.log)
- The rebuilt baseline produced five independent failures for the bundled Record control, capability registry, sent-row projection, offline sent playback and outgoing duration. [Baseline TAP](../../test/fixtures/voice-notes/retained/msgr-14-13-prefix-red.log)
- The Electron 45 macOS arm64 probe measured hit targets and ancestor clipping at 480, 800 and 1600 px, then encoded and played a short note with synthetic input. It paused an active capture renderer with the debugger, exercised the screen-lock protection path and observed that main called Electron's renderer termination and destroyed the private window in the same call. This reclaims the stalled process's media resources through teardown. Normal Stop explicitly zeroes the PCM transferred from the worklet to the encoder. [Electron report](../../test/fixtures/voice-notes/retained/record-ui-darwin-arm64.json)
- The macOS installer test verifies the microphone usage string and hardened-runtime audio-input entitlement in the packaging plan.

## Attended release observations

On each available host, install the signed build and use a linked test account, two physical inputs and a synthetic spoken note. Exercise both first-use permission decisions, switch input between notes, remove the selected input during capture, and check Stop, Cancel, lock and unlink during capture and audible playback. Use the configured relay and object store for the desktop-to-phone playback check. Record the OS, app builds, package digest, scenario and redacted outcome.

| Scenario | Status |
| --- | --- |
| macOS 13+ installed signed app, OS first-use allow and deny, physical input selection, change and loss, physical lock and unlink while recording or playing | Incomplete |
| Windows 10/11 installed signed app, native permission, physical input and protection | Incomplete |
| Supported Debian/Ubuntu x64 installed signed app, encoder support, native permission, physical input and protection | Incomplete |
| Real MSGR-5.5-IOS recipient plays a note sent by an installed signed desktop over the configured relay and object store | Incomplete |
| MSGR operator observes the above and records the OS and app builds, package digest and redacted outcome | Incomplete |

The earlier macOS layout run passed 75 checks, and its layout and transcript evidence suites passed 37 tests. The delivery workflow owns the full repository gate and the D20 board contract check.
