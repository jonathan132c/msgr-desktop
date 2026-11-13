# Private profiles on desktop

MSGR-15.18-DESKTOP adds a native, read-only resolver for the phone's `profile-cipher-v1` record. The single codec in
`src/main/profile-codec.ts` owns sealing and opening of name, about and avatar for this resolver and the later editor.
Its normative input is `msgr-ios/docs/profile-cipher.md`. Literal vectors and provenance are under
`test/fixtures/profiles/`; the tiny avatar vector is a cipher vector, not a decodable photo.

After sender authorization and Signal authentication, peer text decoding retains only a canonical base64 32-byte
`profileKey`. An absent or malformed optional key preserves the text. A typing-tagged text cannot learn a key. The
message path starts refresh independently of message receipt. Profile records use the existing authenticated relay
GET; sealed avatars use a bounded, abortable HTTPS GET with no device credentials, cookies, redirects or body.
No publishing route or upload API is exposed here.

The complete last usable profile and sanitized JPEG stay in the encrypted managed device store. A failed transport,
field authentication, validation or isolated decode preserves that presentation. Key learning survives an offline
lookup. Per-identity jobs coalesce concurrent lookups and cancel obsolete keys; stop aborts outstanding object GETs
and invalidates late results. A write already inside the store's atomic commit is awaited before the store closes.
Keys and decrypted strings in JavaScript memory cannot all be zeroed; native byte buffers are cleared after use.

The shared display order is profile name, username, then available contact/title. The current closed phone snapshot
exports `username` and `conversation.title`, but no separate address-book-only contact name. This implementation
preserves that provenance limitation and does not change discovery: only phone-synced matches populate the picker.
Group titles remain group titles. Active synced group members can resolve a profile without a separate direct chat.

`sync.ts` remains the single own-device decryptor. Validated existing account content (including sentSync text carrying
profileKey) starts `refreshOwn()` using the linked context's own ACI and account key. Linked launch, reconnect and
foreground also refresh. The later editor can reuse this internal method after publishing. No profile-update wire
kind is invented; immediate convergence after a phone edit that sends no existing content notification remains a live
interoperability observation.

The renderer receives intended presentation text, opaque references and validated bounded RGBA only. JPEG decoding
runs in the existing isolated media worker with its restricted environment. Pictures use canvases in the chat list,
selected header, details, members and own rail. The picture boundary rechecks access and protection after decoding;
hide/lock/unlink or service replacement discards late replies. The renderer erases pictures on visibility changes and
on a protected status. No renderer file/network/Node authority is added. Renderer polls observe lock protection;
actual OS lock and capture behavior still require attended native observation.

Desktop.dc.html supplies the existing avatar and details-row sizes and shared tokens. No dedicated contact/member
profile artboards are exported; this change reuses those existing primitives. It adds no call or profile-edit UI.
JPEG variants the existing worker cannot decode remain refused with the previous presentation preserved. Actual
phone-produced photo compatibility, including unsupported JPEG variants, remains an interoperability observation.

Proof: the profile codec/contract/ports, driven paths, capability/UI/regression/lifecycle suites run against a fresh
build with the existing receive/account-sync/security regressions (`npm run check`). `profiles:evidence` retains the
actual terminal test output; `npm run probe` drives the real Electron window (darwin-arm64 retained). Changed sources
invalidate prior launch/layout/search/transcript/message-latency evidence: regenerate through the actual runners,
never by editing digests. See the retained inventory for pending native/device/service observations.
