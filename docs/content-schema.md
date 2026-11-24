# Content schema: the `story` kind (desktop copy)

Provenance: copied VERBATIM from msgr-android `docs/content-schema.md` (MSGR-23.2-ANDROID, the producer of the `story` kind):
its `story` table row and paragraph, and its four story vectors. Desktop (MSGR-23.4-DESKTOP) reads these bytes; it does not
write stories. `test/story-contract.test.mjs` decodes every vector below through the production codec
(`src/main/messages-codec.ts`) and checks that each vector line here is byte-identical to the retained iOS candidate below
and to the Android producer's copy when that checkout is present. Everything else in the content schema (text, attachment,
receipt, typing, edit, reaction, pin) is still
read from msgr-ios `docs/content-schema.md`, as before.

The iOS parity source is msgr-ios `docs/content-schema.md` at MSGR-23.3-IOS candidate commit
`7fcc168494953eebd2c161ab1f289753c650808b` (retained by `refs/salvage/msgr-23-3-ios-20261114`), Git blob
`9836bc9a9d16db9c823976d0de96b060cbb7b5d8`. Its complete, unmodified schema is retained in
`test/fixtures/stories/ios-content-schema.md`. The contract test verifies that blob ID and compares all four vector lines
and attributes without requiring another checkout. This pins byte parity with the iOS candidate; the iOS main checkout
does not yet contain its Stories section, and this is not evidence that iOS Stories has shipped.

## The `story` kind

| `kind` | Fields |
| --- | --- |
| `story` | `timestamp`, exactly one of `text: {body, background, font}` or `attachment` (one pointer, below), optional `caption`, optional `link: {url}` (https only), optional `groupId` (as for `groupKey`) |

`story` (MSGR-23.2-ANDROID; iOS MSGR-23.3-IOS and desktop MSGR-23.4-DESKTOP read the same bytes) is sent under envelope
type **`story`** whatever libsignal's message type (a receiver reads either form by its bytes, as for `call`).
`timestamp` with the author's aci identifies the story. `text.background` is one of `#3E6B14`, `#1F5F8B`, `#6B3FA0`,
`#B4532A`, `#1C2226`, `#A8325E` (exactly these strings) and `text.font` one of `display`, `body`, `mono`; `attachment` is
ONE pointer object shaped like an `attachment` kind's list entry, kept as the pointer only (the viewer downloads it).
A document with both `text` and `attachment`, neither, a background or font outside its set, a non-https `link.url`, an
unsafe `groupId` or a mistyped present field is rejected as a whole — and, unlike other kinds, a receiver stores
NOTHING for it (no "Unsupported message" row): the envelope is acknowledged and dropped. A receiver keeps a story only
from an account with an accepted, unblocked direct conversation, or, when `groupId` is present, from an active member
of that group on record; it deletes it at `min(timestamp, received) + 24 h`. Nothing about a story is ever logged.

## Vectors

The `groupKey` rule referenced above is `groupId` = 1–128 of `A-Z a-z 0-9 _ -`, one path segment (the producer's table).
Story decoding preserves that segment, including its case. Admission still requires membership in a group on record;
the existing linked initial-state contract currently supplies lowercase UUID group IDs.

### `story-text`

A text story (MSGR-23.2-ANDROID; iOS MSGR-23.3-IOS and desktop MSGR-23.4-DESKTOP commit the same bytes) with a
caption and a link, no group. 189 bytes of JSON, padded to 320 bytes (131 zero bytes; 640 hex characters).

```json vector=story-text bytes=189 padded=320
{"v":1,"kind":"story","timestamp":1767225600000,"text":{"body":"Rally at noon","background":"#3E6B14","font":"display"},"caption":"See you there","link":{"url":"https://example.org/rally"}}
```

### `story-photo-group`

A group photo story: the `attachment` object is one pointer, exactly as an `attachment` kind's list entry (filler key,
nonce and digest as in `attachment-photo`), then `caption`, then `groupId`. 406 bytes of JSON, padded to 480 bytes
(74 zero bytes; 960 hex characters).

```json vector=story-photo-group bytes=406 padded=480
{"v":1,"kind":"story","timestamp":1767225600000,"attachment":{"attachmentId":"5b0e4c1a-2f3d-4e6a-9b8c-7d1e0f2a3b4c","key":"ERERERERERERERERERERERERERERERERERERERERERE=","nonce":"IiIiIiIiIiIiIiIi","digest":"MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM=","size":48213,"contentType":"image/jpeg","viewOnce":false,"width":1080,"height":1920},"caption":"Tonight","groupId":"5e1b8a3c-0d2f-4b6a-9c7e-1f2a3b4c5d6e"}
```

### `story-text-and-attachment`

A story carrying BOTH `text` and `attachment` (MSGR-23.2-ANDROID): the spec says exactly one, so it is rejected as a
whole — and a receiver stores nothing for it (no story, no "Unsupported message" row).

```json vector=story-text-and-attachment decode=unsupported kind=story
{"v":1,"kind":"story","timestamp":1767225600000,"text":{"body":"x","background":"#3E6B14","font":"body"},"attachment":{"attachmentId":"5b0e4c1a-2f3d-4e6a-9b8c-7d1e0f2a3b4c","key":"ERERERERERERERERERERERERERERERERERERERERERE=","nonce":"IiIiIiIiIiIiIiIi","digest":"MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM=","size":48213,"contentType":"image/jpeg","viewOnce":false}}
```

### `story-http-link`

A story whose `link.url` is not https (MSGR-23.2-ANDROID): rejected as a whole, never stored without its link.

```json vector=story-http-link decode=unsupported kind=story
{"v":1,"kind":"story","timestamp":1767225600000,"text":{"body":"x","background":"#3E6B14","font":"body"},"link":{"url":"http://example.org"}}
```
