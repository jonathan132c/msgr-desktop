# Recording voice notes — MSGR-14.13-DESKTOP

status: incomplete (controlled production-path and controller-run Electron evidence retained; native observations pending)

Provenance: `input/desktop-2026-10-23/original-spec.md`; ownership map `input/desktop-2026-10-23/coverage.md`. MSGR-14.24-DESKTOP
owns received playback, the shared attachment wire encode/decode and encrypted storage; this ticket owns recording and reuses
that implementation (attachments.ts sealer, upload and pointer; the playback controller) rather than adding a second one. The
phone keeps registration, link authorization and recovery keys.

## Decision gate: the producer (retained probe fact)

`test/probe/voice-record-codecs.mjs` (`npm run voice-record:codecs`) measured the pinned Electron 45.0.0 / Chrome 156 in a
sandboxed hidden window and retained `test/fixtures/voice-record/retained/codecs-darwin-arm64.json`: WebCodecs `AudioEncoder`
supports `mp4a.40.2` (it emitted AAC frames and a 2-byte AudioSpecificConfig), `MediaStreamTrackProcessor` exists, and
MediaRecorder claims `audio/mp4`. MediaRecorder's MP4 is fragmented (`moof`), which the shared playback reader
(`voice-media.js` boundedM4a) and the phone's stts/stsz reading refuse, so it is never the producer. Choice
`webcodecs-aac-main-mux`: the capture host encodes AAC-LC; main muxes ONE unfragmented M4A in `voice-mux.ts`. No PCM encoder
of our own was written. Hosts other than darwin-arm64 were not probed.

## What runs where

- Capture: a hidden sandboxed window in its own in-memory partition `msgr-voice-record` (`voice-record-electron.ts`), only its
  page and script loadable, its session's ONE permission exception (`security.ts recordPermission`: `media`, audio only, its
  own entrypoint, while the recorder permits it); the default session stays deny-all (`permissionDecision()`).
- The OS permission is asked in context only (a trusted Record -> `microphoneAccess()`; macOS `askForMediaAccess`), a denial
  leaves recording off. Packaging inputs: `com.apple.security.device.audio-input` and `NSMicrophoneUsageDescription`.
- The chosen microphone exactly (`deviceId: { exact }`), never a fall-back, never switched mid-note; unavailable / unplugged
  is `device`.
- PCM stays in the capture host; AAC frames cross the private port `msgr-voice-record/1`; main holds them in memory, muxes,
  stages through `attachments.stageVoice` (the existing chunked AEAD sealer), zeroes every copy and the plaintext, then sends
  through `attachments.send` (POST upload-url + signed PUT + `messages.ts sendAttachment`). A failed upload stays `unsent`
  for Send again; cancel discards; the 600 000 ms limit keeps and sends (`limit`).
- Lock / hide / minimize / unlink / revocation / idle expiry / quit stop capture and playback, zero buffers and drop an unsent
  staged note at once (main.ts calls `recorder.protect()` beside `voice.protect()`).
- This computer's own sent note is a voice row and plays through the MSGR-14.24 controller (named regression below).
- Design: Desktop.dc.html has no recording artboard (named gap). The record and microphone buttons are the composer's 48 px
  Add attachment button, the chip (the group named "Voice message") the quote chip's 44 px surface row showing the elapsed
  m:ss beside "Recording" / "Recording · <microphone>", the menu the timer menu's panel; every value is a tokens.css var or an
  existing --ws- name. Below 900 px the microphone chooser is not shown, so the message field keeps its width in the
  slide-over and stacked layouts (measured at 480 / 800 px; the chosen microphone stays in effect; it is chosen again from a wider window).

## Retained evidence (darwin-arm64, source digest `2998f017…` of `test/fixtures/voice-record/evidence.mjs digest()`)

| Proof | Producer | Result |
| --- | --- | --- |
| Behaviour suites over the production path (scripted capture edge emitting genuine AAC frames of the retained fixture; controlled clock, timer, relay / object store) | `npm run voice-record:evidence` -> `cases.json` + `recording.tap` | 46 / 46 passed, exit 0 |
| Real Electron: production workspace + capture host + Chromium's fake capture device (a generated tone) -> WebCodecs AAC -> mux -> seal -> send -> phone-side open -> real playback decode; MEASURED layout | `npm run voice-record:ui-evidence` -> `ui-darwin-arm64.json` + screenshots | 14 / 14 checks, `observed-controlled`: 44 px targets at 480 / 800 / 1600 (the chooser not shown below 900 px, the field 165 px wide there instead of 107), the recording chip 48 px with the transcript 56 px shorter, a separate sandboxed capture process in its own partition, 55 AAC frames (1173 ms) decoded back to 1173 ms by the playback host, a denial opening no capture host |
| Pre-fix red | `node test/fixtures/voice-record/prefix-red-msgr-14-13.mjs 91a44127` -> `msgr-14-13-prefix-red.log` | red on the base: (a) the own note was an attachment row and `voice.play` refused it (assertion); (b) no capture-session permission exception existed (no recordPermission / channel module); (c) no recorder reached the wire (no voice-mux / stageVoice) |
| Codec decision | `npm run voice-record:codecs` -> `codecs-darwin-arm64.json` | observed |
| Native OS permission, physical microphone, physical lock, phone playback, attended release | `npm run voice-record:native-evidence -- --scenario <name>` -> `native-darwin-arm64-*.json` | incomplete (not observed) |

Also refreshed through their own producers because this change touched their digested sources: the playback cases
(`npm run voice:evidence`, 117 pass / 1 skipped as incomplete), the launch probe (`npm run probe`, 86 / 86), the layout report
(`npm run layout`) and the transcript bench (`npm run bench:transcript`). The layout probe's real-pointer hover scenes flaked on
three of four runs on this host (a different pointer step each time; the fourth run passed every check). The launch probe failed
twice with `UnknownVizError` while capturing a page and then passed 86 / 86. Neither involves recording.

## Not observed (stays incomplete, never passed)

The native macOS / Windows / Linux microphone prompt on a signed build, a physical microphone (choice, unplug), a physical OS
lock while recording, playback of a desktop-recorded note on a real MSGR-5.5-IOS phone, assistive technology and the MSGR
operator's attended release checks. `docs/manual-tests.md` holds the attended procedure; `retained/pending.json` lists the gaps.
