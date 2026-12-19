# Content schema: the `story` kind (desktop copy)

Provenance: copied VERBATIM from msgr-android `docs/content-schema.md` (MSGR-23.2-ANDROID, the producer of the `story` kind):
its `story` table row and paragraph, and its four story vectors. Desktop (MSGR-23.4-DESKTOP) reads these bytes, and
MSGR-23.20-DESKTOP writes text stories with these bytes (the producer's field order; `encodeStory` reproduces `story-text`), and MSGR-23.21-DESKTOP photo / video stories (`encodeMediaStory` reproduces `story-photo-group`; `test/story-media-contract.test.mjs`). `test/story-contract.test.mjs` decodes every vector below through the production codec
(`src/main/messages-codec.ts`) and checks that each vector line here is byte-identical to the retained iOS candidate below
and to the Android producer's copy when that checkout is present. Everything else in the content schema (text, attachment,
receipt, typing, edit, reaction, pin) is still
read from msgr-ios `docs/content-schema.md`, as before, except `typing`'s optional `groupId` (MSGR-22.3-DESKTOP) and
`attachment`'s optional `groupId` (MSGR-6.13-DESKTOP), each its own section below, and `groupDisband`
(MSGR-33.14-DESKTOP, its own section below: copied from msgr-android `docs/content-schema.md` MSGR-33.13-ANDROID
and msgr-ios "Group disband" MSGR-33.15-IOS).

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

## `typing`'s optional `groupId` (MSGR-22.3-DESKTOP)

Provenance: the `typing` table row, its paragraph and the two group vectors below are copied VERBATIM from msgr-android
`docs/content-schema.md` (MSGR-22.1-ANDROID, the contract owner; msgr-ios carries the same bytes for MSGR-22.2-IOS).
Desktop reads AND writes them. `test/message-contract.test.mjs` encodes both through the production codec
(`src/main/messages-codec.ts` encodeTyping) and requires the bytes to equal each vector line here, decodes them back,
and compares the lines to the Android producer's copy when that checkout is beside this repo.

| `kind` | Fields |
| --- | --- |
| `typing` | `action` (`"started"` or `"stopped"`), `timestamp`, optional `groupId` (as for `groupKey`) |

`typing`'s optional `groupId` (MSGR-22.1-ANDROID; iOS MSGR-22.2-IOS and desktop MSGR-22.3-DESKTOP read and write
the same) names the group conversation the sender is typing in; a `typing` without it is a 1:1 signal, byte for byte
the document it always was. A group typing document is sent through the group send path (sender-key encrypted, PUT
/groups/{id}/messages) on the 1:1 composer's cadence: `started` at most once per 10 s while typing, `stopped` on send
or when the field empties. A receiver applies it to that group's entry only when it holds the group and the sender is
an active member — an unknown `groupId` changes nothing — and clears an entry on that member's `stopped`, on a message
from that member in that conversation, or 15 s after the member's last `started`. A `groupId` that is present but not
one safe id (the `groupKey` rule) makes the document Unsupported as a whole; it is never re-read as a 1:1 signal.

Desktop's reading of it: a group typing document is written in the producer's field order `{v, kind, action,
timestamp, groupId}` (not desktop's sorted-key canonical form, which a `typing` without `groupId` keeps byte for byte);
every item of its PUT /v1/groups/{id}/messages batch carries envelope type `typing` (the relay's no-wake tag); it is
accepted in a 1:1 envelope or inside that same group's envelope, never applied to the sender's 1:1 entry.

### `typing-started-group`

Typing started in a group (MSGR-22.1-ANDROID): the optional `groupId` follows `timestamp`. 117 bytes of JSON, padded to 160 bytes (43 zero bytes; 320 hex characters).

```json vector=typing-started-group bytes=117 padded=160
{"v":1,"kind":"typing","action":"started","timestamp":1700000000000,"groupId":"5e1b8a3c-0d2f-4b6a-9c7e-1f2a3b4c5d6e"}
```

### `typing-stopped-group`

Typing stopped in the same group. 117 bytes of JSON, padded to 160 bytes (43 zero bytes; 320 hex characters).

```json vector=typing-stopped-group bytes=117 padded=160
{"v":1,"kind":"typing","action":"stopped","timestamp":1700000002000,"groupId":"5e1b8a3c-0d2f-4b6a-9c7e-1f2a3b4c5d6e"}
```

## `groupDisband` (MSGR-33.14-DESKTOP)

Provenance: the `groupDisband` table row, its paragraph and the vector below are copied from msgr-android `docs/content-schema.md`
(MSGR-33.13-ANDROID, the producer; msgr-ios carries the same bytes as "Group disband", MSGR-33.15-IOS; the server contract is
MSGR-33.1-SERVER). Desktop reads AND writes them: `test/group-disband-contract.test.mjs` decodes the vector through the production
codec (`src/main/messages-codec.ts` decodePeerDocument), encodes it back byte for byte (encodeGroupDisband), and compares the
vector line to the Android producer's copy and the iOS copy when those checkouts are beside this repo.

| `kind` | Fields |
| --- | --- |
| `groupDisband` | `groupId` (a lowercase uuid, the id the relay and the synced group use), `timestamp` (a non-negative integer, ms) — both required; a sorted-key document (`groupId`, `kind`, `timestamp`, `v`) |

An admin's `DELETE /v1/groups/{id}` -> 204 deletes the group, its roster and its invite link, and from then on every group
route answers 404 for that id. The admin's client then sends `groupDisband` 1:1 (envelope type `ciphertext`, `PUT
/v1/messages/{aci}`) to every device of every member on its last-known roster but the sending device, its own other
devices included (an own device receives it as an ordinary `prekey` / `ciphertext` envelope, never `sync`). It is written with its keys in
ascending order, unlike the kinds above. A receiver never acts on the document alone: it calls `GET /v1/groups/{id}` and wipes
the group only on **404** (the handler's `NOT_FOUND` "no such group" body); on 200 or 403 it drops the document; with no
answer (a network error) it asks again on the next connect. Any 404 of that kind from a route naming a group the client holds
wipes it the same way. A wipe deletes the conversation (its draft with it), every message, reaction, pin, edit and attachment
file, the group key and the group's sender keys, and cancels the conversation's notifications, leaving no system row. A
`groupDisband` never creates or touches a 1:1 conversation, message request or notification; for a group the receiver does not
hold, or from a sender who is not an active member of the held group, it is ignored with no request. Nothing about it is logged.

Desktop's reading of it: unknown fields are ignored; a `groupId` that is not a lowercase uuid, or a `timestamp` that is missing
or not an integer, makes the document unreadable (malformed) whole; a `groupDisband` under a `typing` or `story` envelope tag, or
inside a group-tagged envelope, is `unsupported`.

### `group-disband`

Group `00000000-0000-4000-8000-0000000000aa` disbanded at 1800000000000, in the contract's sorted-key form (`groupId`, `kind`,
`timestamp`, `v`). 104 bytes of JSON, padded to 160 bytes.

```json vector=group-disband bytes=104 padded=160
{"groupId":"00000000-0000-4000-8000-0000000000aa","kind":"groupDisband","timestamp":1800000000000,"v":1}
```

## Screenshot requirement: `screenshotPolicy`, the text field and `screenshotLock` (MSGR-33.11-DESKTOP)

Provenance: the `screenshotPolicy` and text-field contract and the three vectors `screenshot-policy`, `screenshot-text` and
`screenshot-policy-sent-sync` below are copied VERBATIM from msgr-ios `docs/content-schema.md` (MSGR-33.10-IOS, "Screenshot policy";
the contract of MSGR-33.9-ANDROID and MSGR-33.11-DESKTOP). `screenshotLock` is the ticket's own document (MSGR-33.11-DESKTOP part 6
(c)); msgr-ios implements it in MSGR-33.16-IOS but publishes no vector yet, so the `screenshot-lock` vector is the ticket's, and byte
parity with msgr-ios is a deferred observation (not passed). Desktop reads AND writes all four: `test/screenshot-contract.test.mjs`
decodes each through the production codecs, encodes it back byte for byte and, when the msgr-ios checkout sits beside this repo,
compares the three iOS lines to it.

| `kind` | Fields |
| --- | --- |
| `screenshotPolicy` | `v`, `kind`, `timestamp` (a non-negative integer, ms), `blockScreenshotters` (a JSON boolean): the SENDER's requirement that the other person's devices block screenshots in this 1:1 chat (`true`), or its withdrawal (`false`); sorted keys |
| `screenshotLock` | `v`, `kind`, `timestamp`, `locked` (a JSON boolean): one DEVICE's report that it shows this direct chat locked (`true`) or no longer does (`false`); sorted keys |
| `text` (extended) | an optional `blockScreenshotters`, written ONLY as `true` while the sender's requirement is on |

`screenshotPolicy` is always sent 1:1 (envelope type `ciphertext` / `prekey`, never a group fan-out) to every device of the peer and, as
a `sentSync` (the nested `content` form, "Screenshot policy sent sync"), to the sender's own other devices only. A receiver keeps, per
chat and PER DIRECTION, the requirement with the newest `timestamp`: an older or equal one changes nothing; the peer's document moves
only the PEER's requirement, the own-device `sentSync` only this account's own requirement of the peer, so nothing one side sends can
clear the other's. It is never an unread count, a conversation, a message request or a notification. While a requirement is on, every
outgoing 1:1 text carries `"blockScreenshotters":true`, so a peer that lost its state relearns it: a text with the field raises the
stored peer requirement to `true` when its `timestamp` is newer (and adds no row), a text WITHOUT it never clears it, and the field
is read only from a JSON boolean (anything else is ignored and never costs the text). A group's requirement is not a document: the
relay holds a plaintext `blockScreenshotters` boolean on the group (MSGR-33.18-SERVER, default false; `GET /v1/groups/{id}` always
carries it, `POST` / `PATCH` set it for an admin only, 403 otherwise, and a change bumps the revision).

`screenshotLock` is sent 1:1 to the peer's devices (never as a `sentSync`, never in a group) whenever this device's lock state of a
direct chat differs from the last one it sent for that chat (the first evaluation after install included: an absent record counts as
unlocked, so only an already-locked chat reports). A receiver keeps the newest by `timestamp` PER SENDING DEVICE; while any of the peer's
devices last reported `locked: true` the chat shows the banner. It never shows a message row or a notification. Desktop's reading: a
`screenshotPolicy` / `screenshotLock` whose flag is not a boolean or whose `timestamp` is not an integer is malformed; either inside a
group-tagged envelope is `unsupported` and changes nothing.

### `screenshot-policy`

```json vector=screenshot-policy bytes=86 padded=160
{"blockScreenshotters":true,"kind":"screenshotPolicy","timestamp":1800000000000,"v":1}
```

### `screenshot-text`

```json vector=screenshot-text bytes=89 padded=160
{"blockScreenshotters":true,"body":"hello","kind":"text","timestamp":1800000000000,"v":1}
```

### `screenshot-policy-sent-sync`

```json vector=screenshot-policy-sent-sync bytes=204 padded=320
{"content":{"blockScreenshotters":true,"kind":"screenshotPolicy","timestamp":1800000900000,"v":1},"destinationAci":"7c9e2b4d-1a3f-4e5b-8c6d-0f1e2a3b4c5d","kind":"sentSync","timestamp":1800000900000,"v":1}
```

### `screenshot-lock`

```json vector=screenshot-lock bytes=71 padded=160
{"kind":"screenshotLock","locked":true,"timestamp":1800000000000,"v":1}
```

## `attachment`'s optional `groupId` (MSGR-6.13-DESKTOP)

Provenance: the paragraph below and the `group-photo-attachment` vector are copied VERBATIM from msgr-ios
`docs/content-schema.md` (MSGR-6.12-IOS, the contract owner; msgr-ios origin/main `a8568540`, #242: its "Group messages"
section's "Group attachments" paragraph and its "Group photo attachment" vector). Desktop reads AND writes them.
`test/group-attachments-contract.test.mjs` encodes the vector through the production codec
(`src/main/attachments-codec.ts` encodeAttachment) and requires the bytes to equal the vector line here, decodes it back, and
compares the line to the producer's copy when that checkout is beside this repo.

Group attachments (MSGR-6.12-IOS): an `attachment` document — the same pointer files (`attachmentId`, `key`, `nonce`,
`digest`, `size`, `contentType`, …) and optional caption `body` — that also carries `groupId`, the group's lowercase
UUID, is a valid group fan-out document. The sender uploads the sealed file ONCE, then group-encrypts the document
ONCE and sends it in ONE `PUT /groups/{id}/messages` with envelope type `ciphertext`, exactly like a group text; every
member gets the same pointer. A receiver group-decrypts it and stores it in that group's conversation, its files
pending and downloaded after the ack like a 1:1 attachment, only when the document's `groupId` names the same group
as the envelope's tag (one naming another group, or none, is ignored: only the guid is recorded) and the sender is an
active member (`admin` / `member`) of a group it holds — the same roster rule as a group text, so a stranger, a pending
joiner or a removed member writes nothing. Like a group text, it earns no 1:1 delivery receipt. `groupId` is an
OPTIONAL field: a 1:1 attachment omits it and keeps its bytes (the two attachment vectors are unchanged); one that is
present but not one UUID string makes the document Unsupported, and an attachment WITH `groupId` arriving 1:1 is
Unsupported — it is never filed in a 1:1 conversation. A camera capture sent to a group (MSGR-31.14-IOS) is this same
document. The canonical encoding stays sorted (`groupId` between `expireTimerSeconds` and `kind`); see the "Group
photo attachment" vector.

Desktop's reading of it: a group attachment leaves through the existing group lane (sender-key hand-offs 1:1 to the
member devices lacking this device's key, ONE groupEncrypt, ONE `PUT /v1/groups/{id}/messages` of envelope type
`ciphertext` addressing every active member device except the sending one), after ONE upload, and only for a group
this account is an active member of (a left, pending or blocked group, Note to Self and a voice note to a group send
nothing and upload nothing). A received one is authorized BEFORE decryption by the group text rule (an unknown group, a
non-member or a pending member is refused with nothing written) and applied only when its `groupId` equals the
envelope's tag; the `groupId` is read case-insensitively (kept lowercase) and written lowercase. One naming another
group, none in a group envelope, or a group in a 1:1 envelope is refused AFTER decryption (the id is inside the
ciphertext): only the processed guid is written, no pointer, no row.

### `group-photo-attachment`

The "Group photo attachment" vector (MSGR-6.12-IOS): a group photo with a caption; the group is the "Group key" vector's.
418 bytes of JSON, padded to 480 bytes (62 zero bytes; 960 hex characters).

```json vector=group-photo-attachment bytes=418 padded=480
{"attachments":[{"attachmentId":"0f8e2a64-5b3c-4d1e-9a7f-2c6b8d4e1a35","contentType":"image/jpeg","digest":"IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=","height":1536,"key":"ERERERERERERERERERERERERERERERERERERERERERE=","nonce":"MzMzMzMzMzMzMzMz","size":412337,"viewOnce":false,"width":2048}],"body":"Meeting notes","groupId":"0f7a2b8e-6c1d-4f3a-9b2e-5d4c3b2a1f00","kind":"attachment","timestamp":1800000720000,"v":1}
```

## Story replies and reactions (MSGR-23.7-DESKTOP; iOS MSGR-23.6-IOS owns the send-side bytes)

Two optional fields on existing kinds, so an older client still reads the text / reaction. iOS is their single send-side
owner: the `story-reply` and `story-reaction` vectors below are copied byte for byte from msgr-ios's docs/content-schema.md
(and equal msgr-android's), and like every iOS document they are written with their keys **sorted** (ascending, at every
level), which is what `canonicalJson` produces. A text or reaction without the new field keeps its bytes. Readers are
key-order tolerant.

- `text.storyContext` = `{"authorAci":"…","timestamp":<ms>}`, absent unless the text replies to a story: the story's
  author (a lowercase UUID) and its content timestamp. A present `storyContext` that is not that object, or whose
  `authorAci` is not a lowercase UUID or whose `timestamp` is not an integer, makes the text Unsupported.
- `reaction.story` = `true`, written only when true (every message reaction keeps its bytes; absent reads `false`):
  `targetTimestamp` / `targetAuthorAci` name a story instead of a message, and the document also carries the
  reaction's own send time `timestamp`. A mistyped `story` makes the reaction Unsupported.

A reply or reaction is private to the author: the viewer sends exactly ONE 1:1 envelope to the author's aci, for a group
story too (never the group's sender-key path), and only on an explicit Send or React; viewing sends nothing. A receiver
keeps `storyContext` / `story` only when they name the receiver itself as the author: the reply shows
"Your story · <first line | Photo | Video>" ("Story no longer available" once the story is gone or expired) and the
reaction a "<Name> reacted <emoji> to your story" row, never a reactions-table entry; the sender's own copies read
"Story · <excerpt>" and "You reacted <emoji> to <Name>'s story". A reply naming another author is kept as a plain text;
a story reaction naming another author is dropped (no message row is its target).

### `story-reply`

A reply to Mara's story from the viewer (MSGR-23.7-DESKTOP), copied byte for byte from msgr-ios's `story-reply`
(MSGR-23.6-IOS, the send-side owner), so its keys are sorted: `body`, `kind`, `storyContext {authorAci, timestamp}`,
`timestamp`, `v`. 162 bytes of JSON, padded to 320 bytes (158 zero bytes; 640 hex characters).

```json vector=story-reply bytes=162 padded=320
{"body":"Count me in","kind":"text","storyContext":{"authorAci":"00000000-0000-4000-8000-000000000011","timestamp":1767303000000},"timestamp":1767312000000,"v":1}
```

### `story-reaction`

A ❤️ (U+2764 U+FE0F, six UTF-8 bytes) on the same story, copied byte for byte from msgr-ios's `story-reaction`: sorted
keys, `story: true` and the reaction's own `timestamp`. 185 bytes of JSON, padded to 320 bytes (135 zero bytes; 640 hex
characters).

```json vector=story-reaction bytes=185 padded=320
{"emoji":"❤️","kind":"reaction","remove":false,"story":true,"targetAuthorAci":"00000000-0000-4000-8000-000000000011","targetTimestamp":1767303000000,"timestamp":1767312001000,"v":1}
```
