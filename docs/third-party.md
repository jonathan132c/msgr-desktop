# Third-party assets

Assets committed to this repository that were not written for it, with their origin and license.

## Message sounds (MSGR-20.3-DESKTOP)

The three sounds `src/renderer/sounds.js` plays live in `src/renderer/sounds/` and are copied byte-for-byte (not
re-encoded) from the MSGR board's shared assets. They come from [Mixkit](https://mixkit.co/) under the
[Mixkit Sound Effects Free License](https://mixkit.co/license/#sfxFree).

| Committed file | Mixkit original | Played for | sha256 |
| --- | --- | --- | --- |
| `src/renderer/sounds/notification.wav` | `mixkit-software-interface-start-2574.wav` | a message arriving while the window is not focused | `7323c6ced9605a9b8a406cd088550d06d1a39dc8d37c9abfe52b536482468ad5` |
| `src/renderer/sounds/message_incoming.mp3` | `mixkit-message-pop-alert-2354.mp3` | a message arriving while the window is focused | `a5bff45cc4ce9af02afc9a0eb3c9b70fa1b5c31b8f686d5483fb43ffb9440f91` |
| `src/renderer/sounds/message_outgoing.wav` | `mixkit-long-pop-2358.wav` | a sent message the main process took | `551c9e9a322d29efb24582b7465d8c5605338bd263d5c84eb93c148cf0648d48` |

`test/sounds-ui.test.mjs` checks the built copies in `dist/renderer/sounds/` against these sums.
