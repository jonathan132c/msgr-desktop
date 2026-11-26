# Retained phone voice-note capture (MSGR-14.24-DESKTOP AC1)

`test/voice-phone.test.mjs` plays a voice note recorded and sent by the MSGR-5.5-IOS phone app through the desktop production
receive -> `attachments.voice` -> `voice.play` path. The capture is not committed yet, so that case is skipped as
**incomplete**. It is never reported as passed.

To retain one, the MSGR operator records a voice note on an iPhone running the MSGR-5.5-IOS build with test-account credentials
and sends it in a 1:1 chat. The operator then writes `capture.json` here:

```json
{
  "schema": "msgr-voice-phone-capture/1",
  "producer": "MSGR-5.5-IOS",
  "provenance": { "device": "<iPhone model>", "os": "<iOS version>", "appBuild": "<msgr-ios build>", "capturedAt": "<ISO-8601>" },
  "document": { "v": 1, "kind": "attachment", "timestamp": 0, "attachments": [ { "...": "the phone's attachment pointer verbatim" } ] },
  "sealed": "<base64 of the exact ciphertext object the phone uploaded>"
}
```

- `document` is the decrypted content document the phone sent: AAC `audio/mp4`, an integer-millisecond `duration`, and
  `viewOnce: false`.
- `sealed` is the object-store ciphertext. Its SHA-256 must equal the document's `digest`.

These are test-account bytes recorded for this purpose. Never retain a real user's message or audio.
