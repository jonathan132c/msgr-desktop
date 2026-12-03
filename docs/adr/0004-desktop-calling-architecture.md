# ADR 0004: Desktop 1:1 voice calls: sealed signaling on the one socket, a relay-only renderer media peer

- Status: proposed (needs electron-security-reviewer sign-off on decisions 2 and 4 before release)
- Date: 2026-10-29
- Ticket: MSGR-15.9-DESKTOP (blocked by MSGR-12.12-DESKTOP, MSGR-12.4-DESKTOP, MSGR-8.1-SERVER; relates to MSGR-8.3-IOS)
- Scope: msgr-desktop main process, preload channel list, renderer call region. New typed boundary: the six call.* capabilities.

## Context

The ticket asks for independent encrypted 1:1 voice calls on a linked desktop (phone may be offline) with the
computer's microphone and speakers, Always-relay media, and explicit recoverable states for a denied microphone,
unavailable TURN, reconnect and unlink, with no unencrypted fallback and no plaintext or secret in signaling or logs.

The interop format is fixed by the producers, transcribed here, never invented:

- msgr-android (MSGR-8.2-ANDROID) sends every call message as a `Content.Call` document
  (`v, kind, callId, type, sdp?, candidates?, video, reason?`; docs/content-schema.md vectors), zero-padded to 160-byte
  blocks, encrypted per peer device by libsignal `SessionCipher` and tagged envelope type `call` whatever libsignal's
  message type; the receiver tells a PreKeySignalMessage from a SignalMessage by parsing. Signaling is never queued.
- msgr-server (MSGR-8.1-SERVER) serves `GET /v1/calling/turn` -> `{username, password, uris (turn: + turns:), ttl}` or
  503 `UNAVAILABLE`, and accepts an optional per-item `callOffer: true` on `call` envelopes of `PUT /v1/messages/:aci`
  (it drives the VoIP wake only and is never stored). `call` envelopes themselves are stored and delivered like any
  other until acknowledged.

The desktop had no Signal session layer (only provisioning and prekey generation used libsignal) and no media stack.

## Decision

1. **Signaling** is sealed by a minimal libsignal 1:1 session (`src/main/call-native.ts`, the second and only other
   module that loads `@signalapp/libsignal-client`, main process only): outbound sessions from `GET /v1/keys/:aci/*`
   bundles (PQXDH), inbound PreKeySignalMessages opened with the MSGR-12.5 prekeys (read-only; consumed one-time EC/Kyber
   ids remembered), trust-on-first-use peer identity. Records live only in the encrypted device store (`session`
   namespace, `call/...`, `msgr-call-*/1`); a closed store refuses everything. Out: `PUT /v1/messages/:aci` with 409/410
   repair-and-retry-once (`call-ports.ts`). In: the delivery session's optional call sink on the watcher's ONE socket
   (`delivery.ts`): a `call` envelope is handled, then acknowledged, never written to the inbox. No second socket.
2. **Media** is Chromium WebRTC in the sandboxed renderer: the only media stack available without adding a dependency
   (a pure-TS main-process WebRTC would still need the renderer to capture the microphone). The main process stays the
   owner: it fetches TURN, decides every state, and hands the renderer exactly one task at a time over
   `call.mediaTask` / `call.mediaReport` (`call-media.ts`). The peer is built only from the task's configuration:
   `iceTransportPolicy: 'relay'` and exactly the TURN URIs the server returned. Every candidate and every SDP
   `a=candidate` line is re-filtered to `typ relay` in the main process (`relayOnly`, `relayOnlySdp`) before signaling and
   before applying a remote one. Honest limit: the renderer's RTCPeerConnection traffic to the TURN relay is network that
   `mayRequest()` and the CSP `connect-src 'none'` do not govern; it is bounded by the relay-only policy and the
   main-owned configuration, not by the request filter.
3. **Microphone permission**: `permissionDecision()` stays the deny-all default; the new pure
   `callMediaPermission()` admits only `media` with exactly audio, only from the exact entrypoint, only while the media
   bridge is between `capture()` and `stop()`; it answers the permission REQUEST, the only grant of a capture. The
   permission CHECK handler uses `callMediaCheck()`, the same three scopes for a check whose mediaType is `audio` or
   unspecified (Chromium's microphone status query during getUserMedia carries none). Video, screen capture, notifications and everything else stay refused. The renderer bounds
   getUserMedia (20 s, inside the 30 s media-task bound) so a capture that never settles ends as mic-denied.
   The signed macOS build gains `com.apple.security.device.audio-input` (hardened runtime refuses audio without it).
4. **The TURN credential crosses IPC** inside one reviewed string field, `call.mediaTask.relay` (the serialized
   relay-only RTCConfiguration), because the renderer's peer must authenticate to the relay. The credential is
   short-lived (coturn use-auth-secret, 1 hour) and grants relay use only; it is never logged, rendered or stored.
5. **States** (`call.ts`): idle, requesting-mic, mic-denied, fetching-relay, relay-unavailable, calling, ringing,
   connecting, in-call, signaling-reconnecting, ended(hangup | timeout | peer-hangup | busy | unlinked | failed-signal |
   failed-media), plus `unlinked` while not linked. Explicit `end()` sends one hangup (`normal`) and stops every track;
   the 60 s offer timer sends one hangup (`timeout`, msgr-android's vector) and ends `timeout`: two distinct paths. The
   shared unlink/idle wipe stops the call first (tracks released, timers cancelled, nothing sent), before the store
   closes. Every failure state is recoverable by a new `place()` (or `accept()` for a ringing callee).

## Consequences

- The renderer gains seven channels, appended last to the registry and preload list; none carries a protocol key, an
  account id or a message, and only `call.mediaTask` carries an SDP, relay candidates and the relay configuration. A call
  is placed from the selected direct chat by its opaque row ref (`call.place {ref}`, resolved by call-peer.ts against the
  listed, unblocked direct chats); `call.peer` shows the person by the MSGR-15.18-DESKTOP display fallback (profile name,
  username, contact name) with the decrypted profile picture, in the reviewed `profiles.view` shape.
- Not built here (named, never described as built): the incoming-call UX and answering from the tray (MSGR-15.13), video
  (MSGR-15.10), group calls (MSGR-15.16), safety-number verification of the call peer. The conversation-header call
  button of Desktop.dc.html stays the workspace preview's; Call lives in the details column of a direct chat.
- Controlled media evidence: `npm run call:media` runs two production renderer windows with real Chromium WebRTC between
  them. The media goes relay-only through a local TURN relay fixture, with DTLS-SRTP and Opus, and plays from each fake
  file-backed microphone into the other peer's `<audio>` sink. Signaling is sealed and both phones are offline. The run
  retains `test/call-media/reports/<platform>-<arch>.json`, which `npm run check` gates by source digest. A failing run
  is retained under `test/call-media/attempts/` and never gated. The earlier macOS 26 / Electron 45 attempts whose
  granted capture never settled were the launcher's own fault: the fake device's tone file sat in `$TMPDIR`, which the
  sandboxed audio service may not read ("Failed to read ... as input to the fake device"). The tone now goes inside the
  running Electron.app (the audio seatbelt profile reads the app bundle; the sandbox stays on), the relay listens on
  loopback (macOS Local Network privacy dropped the network service's UDP to the LAN address), the windows are
  1280 x 800 so the details column's Call control is laid out (measured before anything else), and received audio is
  measured at a synthetic analyser sink (no output device; windows muted), which the report's `output` names. A
  passing `darwin-arm64` report is retained. The launcher still preflights a bare capture on its own session partition
  first; a host where it produces no stream ends the run `incomplete` (`hostCapture`), never a failed criterion.
  `docs/manual-tests.md` holds the attended step.
- Evidence that stays incomplete until the MSGR operator runs it: an attended two-machine call on physical microphones
  and speakers against a live msgr-server + coturn.
