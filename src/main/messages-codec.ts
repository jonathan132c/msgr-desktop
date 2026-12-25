import { attachmentKind, decodeAttachmentValue, decodeFile, encodeFileValue, type AttachmentFile, type PeerAttachment } from './attachments-codec.js';
import { groupKeyOfValue } from './groups-codec.js';
import { canonicalJson, isLowerUuid, pad, syncDocumentVersion, unpad } from './sync-codec.js';

/**
 * The peer content codec (MSGR-14.1-DESKTOP): pure, main process only. Every shape is transcribed from the implemented
 * producer, msgr-ios docs/content-schema.md (MSGR-4.6-IOS 1:1 text, MSGR-5.3-IOS timers, MSGR-6.3-IOS groups), never
 * guessed. A document is canonical JSON (keys sorted, no whitespace, `/` unescaped) zero-padded to the next multiple of 160
 * (sync-codec canonicalJson / pad / unpad, the same writer the own-device documents use) and travels only as libsignal
 * ciphertext: 1:1 in envelope type `prekey` / `ciphertext` (the CiphertextMessage's own type), a group message as one
 * sender-key `ciphertext` the relay tags with `groupId`.
 *   - text {v, kind, timestamp, body[, expireTimerSeconds][, linkPreview][, quote]}: what this computer writes. `timestamp` is
 *     the message's identity and equals the PUT /v1/messages batch timestamp; the optional profileKey field is another
 *     ticket's and is never written here. MSGR-14.4-DESKTOP: `quote` = {timestamp, authorAci, text} (content-schema.md
 *     "Text with a quote", MSGR-4.6-IOS): names the quoted message by its timestamp and author aci and repeats its text;
 *     written canonical (its keys sorted too) and padded by the same 160-byte rule, absent when nothing is quoted.
 *     MSGR-14.16-DESKTOP: `linkPreview` = {url[, title][, description][, image]} (content-schema.md "Link previews",
 *     MSGR-5.13-IOS; shared fixture test/fixtures/link-preview/link-preview.json): written canonical with every absent
 *     optional field OMITTED (never null), so a card-less text keeps its pre-5.13 bytes; read TOLERANTLY: a card that is not
 *     an object, lacks a string https `url` of at most maxPreviewUrlBytes UTF-8 bytes is dropped, a mistyped title /
 *     description or a malformed `image` (attachments-codec.ts decodeFile) drops only that field, and none of these ever makes
 *     the text Unsupported. Whether the card's url is one of the body's links is the receiver's rule (link-preview.ts).
 *   - reading follows the producer's "Reading" rules: any key order, unknown fields ignored; a text needs v 1, an integer
 *     timestamp and a string body; a present expireTimerSeconds must be a non-negative integer (else Unsupported); a present
 *     quote must be the producer's strict Quote (an object with an integer timestamp, a lowercase-uuid authorAci and a
 *     string text; iOS decodes it as a required-field Codable), else the document is Unsupported (null). The quote's
 *     repeated text is returned to the caller but messages.ts never stores it (MSGR-14.4-DESKTOP: reference-only quotes).
 *   - senderKeyDistribution {v, kind, groupId, distributionMessage}: always 1:1, the sender's SenderKeyDistributionMessage
 *     for distribution id = groupId (link-native.ts peerSessions distribution()).
 *   - typing {v, kind, action, timestamp} (MSGR-14.3-DESKTOP, content-schema.md "Typing started" / "Typing stopped"): action
 *     `started` | `stopped`; written canonical/padded like a text and read with the same rules (unknown fields ignored; any
 *     other action or a non-integer timestamp makes it null, which the caller counts `malformed`). MSGR-22.3-DESKTOP: the
 *     optional `groupId` (msgr-android MSGR-22.1-ANDROID, groupKey grammar): a typing inside a group carries it and is written
 *     in the producer's field order {v, kind, action, timestamp, groupId} (the vector in docs/content-schema.md); a present
 *     but unsafe groupId makes the document null WHOLE; an absent one is the 1:1 document, its bytes unchanged. messages.ts
 *     routes a groupId document only to that group's entry (replacing MSGR-22.5's interim `grouped` refusal).
 *   - attachment (MSGR-14.10-DESKTOP): read by attachments-codec.ts decodeAttachmentValue (the MSGR-5.5-IOS file pointers);
 *     an off-shape one is null (Unsupported); written by attachments-codec.ts encodeAttachment. MSGR-6.13-DESKTOP: it carries
 *     the optional lowercase `groupId` of a group attachment (msgr-ios MSGR-6.12-IOS); present but not one UUID is null WHOLE.
 *   - receipt {v, kind, type, timestamps} (MSGR-14.2-DESKTOP, MSGR-4.6-IOS): `type` is "delivery" | "read" and `timestamps`
 *     names the RECEIVER's messages (their text timestamps) delivered to / read on the sending device; one read receipt
 *     lists every unread timestamp. Written by encodeReceipt(); read strictly: a mistyped type, a non-array, an empty list,
 *     more than maxReceiptTimestamps entries or a non-integer timestamp is null (malformed), never guessed.
 *   - edit {v, kind, timestamp, targetTimestamp, body} (MSGR-14.6-DESKTOP, content-schema.md `edit`, MSGR-5.7-IOS; the same
 *     nested document MSGR-7.5-IOS sentSync carries): the sender replaced the body of ITS OWN message at `targetTimestamp`;
 *     `timestamp` is the edit's own send time. Written by encodeEdit() canonical/padded; read strictly: a non-integer
 *     timestamp / targetTimestamp or a non-string / empty body is null (malformed), never guessed. Who may edit and the
 *     24 h window are the receiver's rules (message-edit.ts), not the codec's.
 *   - reaction {v, kind, timestamp, targetTimestamp, targetAuthorAci, emoji, remove} (MSGR-14.5-DESKTOP, content-schema.md
 *     `reaction`, MSGR-5.7-IOS; vectors "Reaction" / "Reaction removed"; the same nested document MSGR-7.5-IOS sentSync carries):
 *     the sender's ONE reaction to the message (targetTimestamp, targetAuthorAci); a new one replaces its previous one,
 *     `remove: true` clears it; `timestamp` is the reaction's own send time. Written by encodeReaction() canonical/padded with
 *     `remove` always written; read strictly: a non-integer timestamp / targetTimestamp, a non-uuid targetAuthorAci, an empty,
 *     non-string or over-maxEmojiBytes emoji, or a non-boolean remove is null (malformed); an ABSENT remove reads false (the
 *     producer's rule). Whether the emoji is ONE emoji grapheme, and which message it may reach, are the receiver's rules
 *     (reactions.ts), not the codec's.
 *   - pin {v, kind, timestamp, targetTimestamp, targetAuthorAci, unpin} (MSGR-14.8-DESKTOP, content-schema.md `pin`, MSGR-5.7-IOS;
 *     vectors "Pin" / "Unpin"; the same nested document MSGR-7.5-IOS sentSync carries): the sender pinned (unpin false) or
 *     unpinned (unpin true) the message (targetTimestamp, targetAuthorAci) for both sides of the 1:1 chat; `timestamp` is the
 *     pin's own send time. Written by encodePin() canonical/padded with `unpin` always written; read strictly: a non-integer
 *     timestamp / targetTimestamp, a non-uuid targetAuthorAci or a non-boolean unpin is null (malformed); an ABSENT unpin reads
 *     false (the producer's rule). Which message it may reach and the 3-per-chat limit are the receiver's rules (pins.ts).
 *   - story {v, kind, timestamp, text {body, background, font} | attachment, caption?, link {url}?, groupId?} (MSGR-23.4-DESKTOP
 *     reads it; MSGR-23.20-DESKTOP encodeStory writes text stories in the producer's field order; the producer is MSGR-23.2-ANDROID docs/content-schema.md `story`, vectors story-text / story-photo-group /
 *     story-text-and-attachment / story-http-link, copied into this repo's docs/content-schema.md): EXACTLY one of `text` or
 *     `attachment` (one pointer, attachments-codec.ts decodeFile), `text.background` one of storyBackgrounds and `text.font`
 *     one of storyFonts (exact strings), `link.url` https only, `groupId` the producer's safe groupKey path segment. Unlike every other kind, a story
 *     the producer's rules reject is rejected WHOLE (null): both / neither, an off-set background or font, a non-https link,
 *     an unsafe groupId or a mistyped present field. Who may post one is the receiver's rule (stories.ts), not the codec's.
 *   - groupDisband {groupId, kind, timestamp, v} (MSGR-33.14-DESKTOP; the producer is msgr-android MSGR-33.13-ANDROID, vector
 *     group-disband in docs/content-schema.md): the admin's client says group `groupId` was disbanded. Always 1:1, written by
 *     encodeGroupDisband() in the contract's SORTED-key form (groupId, kind, timestamp, v), which canonicalJson produces. Read
 *     strictly: a groupId that is not a lowercase uuid or a timestamp that is not a non-negative integer is null (malformed);
 *     unknown fields are ignored (the producer's reading rule). The document alone never deletes anything (group-disband.ts).
 *   - screenshotPolicy {blockScreenshotters, kind, timestamp, v} and screenshotLock {kind, locked, timestamp, v} (MSGR-33.11-DESKTOP; the
 *     producers are msgr-ios MSGR-33.10-IOS / msgr-android MSGR-33.9-ANDROID, vectors in docs/content-schema.md): the sender's requirement
 *     of the other person, and a device's report that it shows this chat locked. Always 1:1, written by encodeScreenshotPolicy() /
 *     encodeScreenshotLock() in the contract's SORTED-key form padded to 160. Read strictly: a non-boolean flag or a non-integer timestamp
 *     is null (malformed). The text document's optional `blockScreenshotters: true` (encodeText's `shots`) restates the requirement;
 *     decode keeps it only when it is the JSON boolean true and ignores anything else (never makes the text null).
 * Every other kind is `other` (calls ...: their tickets apply them); nothing here logs.
 */
export const textKind = 'text', distributionKind = 'senderKeyDistribution', typingKind = 'typing', receiptKind = 'receipt', editKind = 'edit', reactionKind = 'reaction';
/** MSGR-14.5-DESKTOP: the reaction document's fields (contract field -> serialized name); it has no optional field (remove is always written). */
export const reactionWire = Object.freeze({ v: 'v', 'reaction.kind': 'kind', 'reaction.timestamp': 'timestamp', 'reaction.targetTimestamp': 'targetTimestamp',
  'reaction.targetAuthorAci': 'targetAuthorAci', 'reaction.emoji': 'emoji', 'reaction.remove': 'remove' } as const);
export const reactionOptional = Object.freeze([] as const);
/** MSGR-14.8-DESKTOP: the pin document's fields (contract field -> serialized name); it has no optional field (unpin is always written). */
export const pinKind = 'pin';
export const pinWire = Object.freeze({ v: 'v', 'pin.kind': 'kind', 'pin.timestamp': 'timestamp', 'pin.targetTimestamp': 'targetTimestamp',
  'pin.targetAuthorAci': 'targetAuthorAci', 'pin.unpin': 'unpin' } as const);
export const pinOptional = Object.freeze([] as const);
/**
 * MSGR-23.4-DESKTOP: the story document's fields (contract field -> serialized name, the producer's own names: MSGR-23.2-ANDROID
 * content-document-story) and its optional ones (none nullable; exactly one of text / attachment is present).
 */
export const storyKind = 'story';
export const storyWire = Object.freeze({ v: 'v', kind: 'kind', timestamp: 'timestamp', text: 'text', 'text.body': 'body', 'text.background': 'background',
  'text.font': 'font', attachment: 'attachment', caption: 'caption', link: 'link', 'link.url': 'url', groupId: 'groupId' } as const);
export const storyOptional = Object.freeze(['text', 'attachment', 'caption', 'link', 'groupId'] as const);
/** The producer's closed sets, exact strings (MSGR-23.2-ANDROID content-schema.md `story`). */
export const storyBackgrounds = Object.freeze(['#3E6B14', '#1F5F8B', '#6B3FA0', '#B4532A', '#1C2226', '#A8325E'] as const);
export const storyFonts = Object.freeze(['display', 'body', 'mono'] as const);
/** content-schema.md groupKey.groupId: 1..128 ASCII letters, digits, underscore or hyphen (one path segment). */
export const isStoryGroupId = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 128 && !/[^A-Za-z0-9_-]/.test(v);
export type StoryText = Readonly<{ body: string; background: (typeof storyBackgrounds)[number]; font: (typeof storyFonts)[number] }>;
/** A story as read: exactly one of `text` / `attachment` is non-null; absent optional fields are null. */
export type PeerStory = Readonly<{ kind: 'story'; timestamp: number; text: StoryText | null; attachment: AttachmentFile | null; caption: string | null;
  link: string | null; groupId: string | null }>;
/** The reaction emoji's bound in UTF-8 bytes (content-schema.md "Reaction emoji validation"). */
export const maxEmojiBytes = 64;
/** MSGR-14.6-DESKTOP: the edit document's fields (contract field -> serialized name); it has no optional field. */
export const editWire = Object.freeze({ v: 'v', 'edit.kind': 'kind', 'edit.timestamp': 'timestamp', 'edit.targetTimestamp': 'targetTimestamp', 'edit.body': 'body' } as const);
export const editOptional = Object.freeze([] as const);
/** The two typing actions, as the producer spells them. */
export const typingActions = Object.freeze(['started', 'stopped'] as const);
export type TypingAction = (typeof typingActions)[number];
/** The receipt types of the published content schema, exact spellings. */
export const receiptTypes = Object.freeze(['delivery', 'read'] as const);
export type ReceiptType = (typeof receiptTypes)[number];
/** A bound a relay or a bug cannot exceed (the schema has none; it only refuses, never truncates): the readSync codec's own. */
export const maxReceiptTimestamps = 1000;
/** The receipt document's fields (contract field -> serialized name); it has no optional field. */
export const receiptWire = Object.freeze({ v: 'v', 'receipt.kind': 'kind', 'receipt.type': 'type', 'receipt.timestamps': 'timestamps' } as const);
export const receiptOptional = Object.freeze([] as const);
/** The longest body this computer sends or stores (the on-device history's slot, search.ts maxTextLength). */
export const maxSendLength = 4096;
/** The text document's fields as this producer writes them (contract field -> serialized name), and the optional one. */
export const textWire = Object.freeze({ v: 'v', 'text.kind': 'kind', 'text.timestamp': 'timestamp', 'text.body': 'body',
  'text.expireTimerSeconds': 'expireTimerSeconds', 'text.quote': 'quote' } as const);
export const textOptional = Object.freeze(['text.expireTimerSeconds', 'text.quote'] as const);
/**
 * MSGR-23.7-DESKTOP: the text's optional `storyContext {authorAci, timestamp}` (a reply to that author's story; msgr-ios MSGR-23.6-IOS owns
 * the send-side bytes, vector `story-reply`) and the reaction's optional `story: true` (vector `story-reaction`), kept apart from the
 * 14.1 / 14.5 wires their contracts pin. A document carrying either is written in canonicalJson's sorted-key form, as iOS writes it.
 */
export const storyContextWire = Object.freeze({ 'text.storyContext': 'storyContext', 'storyContext.authorAci': 'authorAci', 'storyContext.timestamp': 'timestamp' } as const);
export const storyContextOptional = Object.freeze(['text.storyContext'] as const);
export const reactionStoryWire = Object.freeze({ 'reaction.story': 'story' } as const);
export const reactionStoryOptional = Object.freeze(['reaction.story'] as const);
/**
 * MSGR-16.7-DESKTOP: the text's optional `mentions`, the ACIs a GROUP text mentions (msgr-android docs/content-schema.md, MSGR-6.2-ANDROID;
 * iOS MSGR-6.3-IOS the same; vector `text-mentions`). READ only (desktop never writes a mention: a named gap). The producer's rule: a
 * `mentions` that is not an array of strings is DROPPED and the text still reads; here only lowercase-uuid entries are kept, deduplicated, at
 * most maxMentions. It is a claim of the sender, never trusted alone: chat-mute.ts mentionsMe() decides from it for a GROUP envelope only.
 */
export const mentionsWire = Object.freeze({ 'text.mentions': 'mentions' } as const);
export const mentionsOptional = Object.freeze(['text.mentions'] as const);
export const maxMentions = 64;
/** The story a text replies to: its author's aci and its content timestamp. */
export type PeerStoryContext = Readonly<{ authorAci: string; timestamp: number }>;
/**
 * MSGR-14.16-DESKTOP: the text's optional linkPreview field and the card's own fields (contract field -> serialized name),
 * kept apart from the 14.1 / 14.4 textWire their contracts pin; only `url` is required inside a card, none is nullable.
 */
export const linkPreviewWire = Object.freeze({ 'text.linkPreview': 'linkPreview', 'linkPreview.url': 'url', 'linkPreview.title': 'title',
  'linkPreview.description': 'description', 'linkPreview.image': 'image' } as const);
export const linkPreviewOptional = Object.freeze(['text.linkPreview', 'linkPreview.title', 'linkPreview.description', 'linkPreview.image'] as const);
/** The card url's bound in UTF-8 bytes (content-schema.md "Link previews"). */
export const maxPreviewUrlBytes = 2048;
/** MSGR-14.4-DESKTOP: the quote object's fields (contract field -> serialized name); none is optional or nullable. */
export const quoteWire = Object.freeze({ 'quote.timestamp': 'timestamp', 'quote.authorAci': 'authorAci', 'quote.text': 'text' } as const);

/** The quoted message: its content timestamp, its author's aci and its text, exactly as content-schema.md names them. */
export type PeerQuote = Readonly<{ timestamp: number; authorAci: string; text: string }>;
/** MSGR-14.16-DESKTOP: a link preview card as read (an absent or mistyped optional field is null). */
export type PeerLinkPreview = Readonly<{ url: string; title: string | null; description: string | null; image: AttachmentFile | null }>;
/** `quote` / `linkPreview` are present only when the document carries one. */
import { profileKey } from './profile-codec.js';

export type PeerText = Readonly<{ kind: 'text'; timestamp: number; body: string; expireTimerSeconds: number | null; quote?: PeerQuote; linkPreview?: PeerLinkPreview; profileKey?: string;
  /** MSGR-33.11-DESKTOP: present (true) only when the sender's text restated its screenshot requirement. */
  blockScreenshotters?: true;
  /** MSGR-16.7-DESKTOP: the valid, deduplicated mentioned ACIs; present only when the document carried a readable, non-empty list. */
  mentions?: readonly string[];
  /** MSGR-23.7-DESKTOP: present only when the text replies to a story (strict: exactly {authorAci lowercase uuid, timestamp integer}). */
  storyContext?: PeerStoryContext }>;
/** MSGR-22.3-DESKTOP: `groupId` present only when the document names a group (a safe groupKey segment). */
export type PeerTyping = Readonly<{ kind: 'typing'; action: TypingAction; timestamp: number; groupId?: string }>;
export type PeerReceipt = Readonly<{ kind: 'receipt'; type: ReceiptType; timestamps: readonly number[] }>;
export type PeerEdit = Readonly<{ kind: 'edit'; timestamp: number; targetTimestamp: number; body: string }>;
/** MSGR-23.7-DESKTOP: `story: true` names a STORY (not a message) as the target; absent reads false. */
export type PeerReaction = Readonly<{ kind: 'reaction'; timestamp: number; targetTimestamp: number; targetAuthorAci: string; emoji: string; remove: boolean; story?: true }>;
export type PeerPin = Readonly<{ kind: 'pin'; timestamp: number; targetTimestamp: number; targetAuthorAci: string; unpin: boolean }>;
/** MSGR-33.14-DESKTOP: the group-disband hint (msgr-android MSGR-33.13-ANDROID); a receiver acts only after the relay's own 404. */
export const groupDisbandKind = 'groupDisband';
export const groupDisbandWire = Object.freeze({ v: 'v', kind: 'kind', groupId: 'groupId', timestamp: 'timestamp' } as const);
export type PeerGroupDisband = Readonly<{ kind: 'groupDisband'; groupId: string; timestamp: number }>;
/** MSGR-15.5-DESKTOP: the 1:1 groupKey document (msgr-ios content-schema.md; groups-codec.ts groupKeyOfValue: exactly {v, kind, groupId, key, revision}), the key kept as base64. */
export type PeerGroupKey = Readonly<{ kind: 'groupKey'; groupId: string; key: string; revision: number }>;
/** MSGR-33.11-DESKTOP: the sender's screenshot requirement of the other person, and a device's lock report (both 1:1 only). */
export const screenshotPolicyKind = 'screenshotPolicy', screenshotLockKind = 'screenshotLock';
export type PeerScreenshotPolicy = Readonly<{ kind: 'screenshotPolicy'; blockScreenshotters: boolean; timestamp: number }>;
export type PeerScreenshotLock = Readonly<{ kind: 'screenshotLock'; locked: boolean; timestamp: number }>;
export type PeerDocument = PeerScreenshotPolicy | PeerScreenshotLock | PeerText | PeerTyping | PeerAttachment | PeerReceipt | PeerEdit | PeerReaction | PeerPin | PeerStory | PeerGroupDisband | PeerGroupKey | Readonly<{ kind: 'senderKeyDistribution'; groupId: string; distributionMessage: string }> | Readonly<{ kind: 'other' }>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** A quote as the producer reads it: exactly the three typed fields (unknown keys inside it ignored, as everywhere). */
const asQuote = (v: unknown): PeerQuote | null => (isObject(v) && count(v.timestamp) && isLowerUuid(v.authorAci) && typeof v.text === 'string'
  ? Object.freeze({ timestamp: v.timestamp, authorAci: v.authorAci, text: v.text }) : null);

/**
 * MSGR-14.16-DESKTOP: an https URL string of at most maxPreviewUrlBytes UTF-8 bytes (the WHATWG parser decides the scheme).
 * MSGR-23.20-DESKTOP: exported as the ONE link rule a story's link is checked by (stories-security.ts, stories-post.ts, stories.ts).
 */
export const httpsUrl = (v: unknown): v is string => {
  if (typeof v !== 'string' || v === '' || Buffer.byteLength(v, 'utf8') > maxPreviewUrlBytes) return false;
  try { return new URL(v).protocol === 'https:'; } catch { return false; }
};
/** A card as the producer reads it: null drops the card (never the text); a mistyped optional field or image drops only that field. */
export function readLinkPreview(v: unknown): PeerLinkPreview | null {
  if (!isObject(v) || !httpsUrl(v.url)) return null;
  return Object.freeze({ url: v.url, title: typeof v.title === 'string' ? v.title : null, description: typeof v.description === 'string' ? v.description : null,
    image: v.image === undefined ? null : decodeFile(v.image) });
}
/** The card as this producer writes it (absent fields omitted, keys sorted by canonicalJson); throws on a field the reader would drop. */
export function linkPreviewValue(p: PeerLinkPreview): Record<string, unknown> {
  if (!httpsUrl(p.url) || !(p.title === null || typeof p.title === 'string') || !(p.description === null || typeof p.description === 'string')) throw new Error('text refused');
  return { url: p.url, ...(p.title !== null ? { title: p.title } : {}), ...(p.description !== null ? { description: p.description } : {}),
    ...(p.image !== null ? { image: encodeFileValue(p.image) } : {}) };
}

/** MSGR-23.4-DESKTOP: a story as the producer reads it, or null (rejected whole: the receiver stores nothing for it). */
function readStory(v: Record<string, unknown>): PeerStory | null {
  const has = (k: string) => v[k] !== undefined, text = v.text, link = v.link;
  if (!count(v.timestamp) || has('text') === has('attachment')) return null;
  if (has('caption') && typeof v.caption !== 'string') return null;
  if (has('groupId') && !isStoryGroupId(v.groupId)) return null;
  if (has('link')) {
    if (!isObject(link) || typeof link.url !== 'string') return null;
    try { if (new URL(link.url).protocol !== 'https:') return null; } catch { return null; }
  }
  let story: StoryText | null = null, attachment: AttachmentFile | null = null;
  if (has('text')) {
    if (!isObject(text) || typeof text.body !== 'string' || !(storyBackgrounds as readonly unknown[]).includes(text.background)
      || !(storyFonts as readonly unknown[]).includes(text.font)) return null;
    story = Object.freeze({ body: text.body, background: text.background as StoryText['background'], font: text.font as StoryText['font'] });
  } else if ((attachment = decodeFile(v.attachment)) === null) return null;
  return Object.freeze({ kind: 'story', timestamp: v.timestamp, text: story, attachment, caption: has('caption') ? v.caption as string : null,
    link: has('link') ? (link as { url: string }).url : null, groupId: has('groupId') ? v.groupId as string : null });
}

/** MSGR-23.20-DESKTOP: the longest text story body this computer posts (the composer's maxlength, UTF-16 code units). */
export const maxStoryBodyLength = 700;
/**
 * MSGR-23.20-DESKTOP: the padded bytes of one text story as this computer posts it, written in the PRODUCER's field order
 * {v, kind, timestamp, text {body, background, font}, caption?, link {url}?, groupId?} (msgr-android MSGR-23.2-ANDROID; the story-text
 * vector's exact bytes), NOT canonicalJson's sorted keys. Absent optional fields are omitted; MSGR-23.10-DESKTOP: `groupId` (a lowercase
 * uuid, the synced / relay group id, also a safe story groupKey) is the LAST key. Throws on a blank or over-long
 * body, a background / font outside the producer's sets, a link that is not https (or past maxPreviewUrlBytes), a mistyped
 * caption or a bad timestamp: anything a receiver would reject is never written.
 */
export function encodeStory(timestamp: number, text: StoryText, opts: { caption?: string | null; link?: string | null; groupId?: string | null } = {}): Buffer {
  const caption = opts.caption ?? null, link = opts.link ?? null, groupId = opts.groupId ?? null;
  if (!count(timestamp) || !isObject(text) || typeof text.body !== 'string' || text.body.trim() === '' || text.body.length > maxStoryBodyLength
    || !(storyBackgrounds as readonly unknown[]).includes(text.background) || !(storyFonts as readonly unknown[]).includes(text.font)
    || (caption !== null && typeof caption !== 'string') || (link !== null && !httpsUrl(link))
    || (groupId !== null && !(isLowerUuid(groupId) && isStoryGroupId(groupId)))) throw new Error('story refused');
  // MSGR-23.10-DESKTOP: groupId is written LAST (msgr-android StoryJson.putStory order: ... caption, link, groupId); absent = the story-text bytes.
  const doc = { v: syncDocumentVersion, kind: storyKind, timestamp, text: { body: text.body, background: text.background, font: text.font },
    ...(caption !== null ? { caption } : {}), ...(link !== null ? { link: { url: link } } : {}), ...(groupId !== null ? { groupId } : {}) };
  return pad(Buffer.from(JSON.stringify(doc), 'utf8'));
}

/** MSGR-23.21-DESKTOP: the longest story caption this computer posts (UTF-16 code units, the unit of maxStoryBodyLength). */
export const maxStoryCaptionLength = 200;
/**
 * MSGR-23.21-DESKTOP: the padded bytes of one photo / video story as this computer posts it, in the PRODUCER's field order
 * {v, kind, timestamp, attachment, caption?, groupId?} (msgr-android MSGR-23.2-ANDROID; the story-photo-group vector's exact bytes), with the
 * pointer in that vector's order {attachmentId, key, nonce, digest, size, contentType, viewOnce, width?, height?}: NOT canonicalJson's sorted
 * keys, and no fileName (a local file name never reaches a recipient) and no duration (no vector shows where the producer writes it: a named
 * gap). A blank caption is omitted; throws on a non image / video type, viewOnce, a pointer the reader would refuse, a caption that is not a
 * string or passes maxStoryCaptionLength, or a groupId that is no lowercase uuid / safe story group id. (groupId is admitted so the contract
 * test reproduces the vector; stories-post.ts still refuses a group audience for media.)
 */
export function encodeMediaStory(timestamp: number, file: AttachmentFile, opts: { caption?: string | null; groupId?: string | null } = {}): Buffer {
  const caption = opts.caption ?? null, groupId = opts.groupId ?? null;
  if (!count(timestamp) || !/^(image|video)\//i.test(file.contentType) || file.viewOnce || (caption !== null && (typeof caption !== 'string' || caption.length > maxStoryCaptionLength))
    || (groupId !== null && !(isLowerUuid(groupId) && isStoryGroupId(groupId)))) throw new Error('story refused');
  const p = encodeFileValue(file);
  const pointer = { attachmentId: p.attachmentId, key: p.key, nonce: p.nonce, digest: p.digest, size: p.size, contentType: p.contentType, viewOnce: p.viewOnce,
    ...(p.width !== undefined ? { width: p.width } : {}), ...(p.height !== undefined ? { height: p.height } : {}) };
  const doc = { v: syncDocumentVersion, kind: storyKind, timestamp, attachment: pointer,
    ...(caption !== null && caption.trim() !== '' ? { caption } : {}), ...(groupId !== null ? { groupId } : {}) };
  return pad(Buffer.from(JSON.stringify(doc), 'utf8'));
}

/**
 * The padded canonical bytes of one outgoing text (MSGR-14.4-DESKTOP: optionally quoting one; MSGR-14.16-DESKTOP: optionally
 * carrying a link preview card); throws on an empty or oversized body, a bad timer, quote or card.
 */
export function encodeText(timestamp: number, body: string, expireTimerSeconds = 0, quote: PeerQuote | null = null, linkPreview: PeerLinkPreview | null = null,
  shots = false, storyContext: PeerStoryContext | null = null): Buffer {
  if (!count(timestamp) || typeof body !== 'string' || body.trim() === '' || body.length > maxSendLength || !count(expireTimerSeconds)) throw new Error('text refused');
  const q = quote === null ? null : asQuote(quote);
  if (quote !== null && (q === null || q.text.length > maxSendLength)) throw new Error('text refused');
  if (storyContext !== null && !(isLowerUuid(storyContext.authorAci) && count(storyContext.timestamp))) throw new Error('text refused');
  const doc = { v: syncDocumentVersion, kind: textKind, timestamp, body, ...(expireTimerSeconds > 0 ? { expireTimerSeconds } : {}),
    ...(q ? { quote: { timestamp: q.timestamp, authorAci: q.authorAci, text: q.text } } : {}), ...(linkPreview ? { linkPreview: linkPreviewValue(linkPreview) } : {}),
    ...(shots ? { blockScreenshotters: true } : {}), ...(storyContext ? { storyContext: { authorAci: storyContext.authorAci, timestamp: storyContext.timestamp } } : {}) };
  return pad(Buffer.from(canonicalJson(doc), 'utf8'));
}

/** MSGR-33.11-DESKTOP: the padded sorted-key bytes of one screenshotPolicy (this sender's requirement of the peer); throws on a non-boolean or bad time. */
export function encodeScreenshotPolicy(blockScreenshotters: boolean, timestamp: number): Buffer {
  if (typeof blockScreenshotters !== 'boolean' || !count(timestamp)) throw new Error('screenshotPolicy refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: screenshotPolicyKind, timestamp, blockScreenshotters }), 'utf8'));
}
/** MSGR-33.11-DESKTOP: the padded sorted-key bytes of one screenshotLock (this device's lock state of a direct chat); throws on a non-boolean or bad time. */
export function encodeScreenshotLock(locked: boolean, timestamp: number): Buffer {
  if (typeof locked !== 'boolean' || !count(timestamp)) throw new Error('screenshotLock refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: screenshotLockKind, timestamp, locked }), 'utf8'));
}

/** The padded canonical bytes of this device's senderKeyDistribution for `groupId` (sent 1:1 before its group messages). */
export function encodeDistribution(groupId: string, distributionMessage: string): Buffer {
  if (!isLowerUuid(groupId) || typeof distributionMessage !== 'string' || distributionMessage === '') throw new Error('distribution refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: distributionKind, groupId, distributionMessage }), 'utf8'));
}

/**
 * The padded bytes of one typing indicator (MSGR-14.3-DESKTOP); throws on an unknown action or a bad timestamp. Without
 * `groupId` the canonical (sorted-key) document, byte for byte as before. MSGR-22.3-DESKTOP: with one (a group's typing; the
 * groupKey grammar, else throws) the document is written in msgr-android's field order {v, kind, action, timestamp, groupId}
 * (msgr-android docs/content-schema.md: iOS and desktop adopt that order for typing.groupId), NOT sorted, so the bytes equal
 * the published vector; the groupKey grammar admits no character JSON.stringify would escape differently.
 */
export function encodeTyping(action: TypingAction, timestamp: number, groupId?: string): Buffer {
  if (!(typingActions as readonly unknown[]).includes(action) || !count(timestamp) || (groupId !== undefined && !isStoryGroupId(groupId))) throw new Error('typing refused');
  if (groupId === undefined) return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: typingKind, action, timestamp }), 'utf8'));
  return pad(Buffer.from(JSON.stringify({ v: syncDocumentVersion, kind: typingKind, action, timestamp, groupId }), 'utf8'));
}

const receiptList = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.length <= maxReceiptTimestamps && v.every(count);
/** The padded canonical bytes of one receipt naming the PEER's messages `timestamps` (in the order given); throws on a bad type or list. */
export function encodeReceipt(type: ReceiptType, timestamps: readonly number[]): Buffer {
  if (!(receiptTypes as readonly unknown[]).includes(type) || !receiptList(timestamps)) throw new Error('receipt refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: receiptKind, type, timestamps: [...timestamps] }), 'utf8'));
}

/** MSGR-14.6-DESKTOP: the padded canonical bytes of one edit of this account's message `targetTimestamp`; throws on an empty or oversized body. */
export function encodeEdit(timestamp: number, targetTimestamp: number, body: string): Buffer {
  if (!count(timestamp) || !count(targetTimestamp) || typeof body !== 'string' || body.trim() === '' || body.length > maxSendLength) throw new Error('edit refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: editKind, timestamp, targetTimestamp, body }), 'utf8'));
}

/** A reaction emoji as the codec admits it: a non-empty string of at most maxEmojiBytes UTF-8 bytes. */
export const emojiBounded = (v: unknown): v is string => typeof v === 'string' && v !== '' && Buffer.byteLength(v, 'utf8') <= maxEmojiBytes;
/**
 * MSGR-14.5-DESKTOP: the padded canonical bytes of one reaction to the message (targetTimestamp, targetAuthorAci); `remove`
 * is always written. Throws on a bad timestamp, author or emoji.
 */
export function encodeReaction(timestamp: number, targetTimestamp: number, targetAuthorAci: string, emoji: string, remove: boolean, story = false): Buffer {
  if (!count(timestamp) || !count(targetTimestamp) || !isLowerUuid(targetAuthorAci) || !emojiBounded(emoji) || typeof remove !== 'boolean' || typeof story !== 'boolean') throw new Error('reaction refused');
  // MSGR-23.7-DESKTOP: `story: true` only when true, so every message reaction keeps its bytes.
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: reactionKind, timestamp, targetTimestamp, targetAuthorAci, emoji, remove, ...(story ? { story: true } : {}) }), 'utf8'));
}

/** MSGR-14.8-DESKTOP: the padded canonical bytes of one pin (or, `unpin`, unpin) of the message (targetTimestamp, targetAuthorAci). */
export function encodePin(timestamp: number, targetTimestamp: number, targetAuthorAci: string, unpin: boolean): Buffer {
  if (!count(timestamp) || !count(targetTimestamp) || !isLowerUuid(targetAuthorAci) || typeof unpin !== 'boolean') throw new Error('pin refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: pinKind, timestamp, targetTimestamp, targetAuthorAci, unpin }), 'utf8'));
}

/** MSGR-33.14-DESKTOP: the padded sorted-key bytes of one groupDisband for `groupId`; throws unless the id is a lowercase uuid and the time a count. */
export function encodeGroupDisband(groupId: string, timestamp: number): Buffer {
  if (!isLowerUuid(groupId) || !count(timestamp)) throw new Error('groupDisband refused');
  return pad(Buffer.from(canonicalJson({ v: syncDocumentVersion, kind: groupDisbandKind, groupId, timestamp }), 'utf8'));
}

/** MSGR-16.7-DESKTOP: the readable mentions, or null (absent, not an array of strings: dropped; nothing valid left). */
function readMentions(v: unknown): readonly string[] | null {
  if (!Array.isArray(v) || !v.every((m) => typeof m === 'string')) return null;
  const kept = [...new Set((v as string[]).filter(isLowerUuid))].slice(0, maxMentions);
  return kept.length > 0 ? Object.freeze(kept) : null;
}

/** One decrypted, padded peer document, or null when it is not a v1 document at all (or a text / distribution that mistypes a field). */
export function decodePeerDocument(padded: Uint8Array): PeerDocument | null {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(unpad(padded))); } catch { return null; }
  if (!isObject(value) || value.v !== syncDocumentVersion || typeof value.kind !== 'string') return null;
  if (value.kind === textKind) {
    const timer = value.expireTimerSeconds;
    if (!count(value.timestamp) || typeof value.body !== 'string' || !(timer === undefined || count(timer))) return null;
    const quote = value.quote === undefined ? null : asQuote(value.quote);
    if (value.quote !== undefined && quote === null) return null;
    // MSGR-14.16-DESKTOP: a bad card is dropped, never the text (tolerant, unlike the quote).
    const linkPreview = value.linkPreview === undefined ? null : readLinkPreview(value.linkPreview);
    const key = profileKey(value.profileKey);
    // MSGR-23.7-DESKTOP: a present storyContext must be exactly {authorAci lowercase uuid, timestamp integer}, else the text is Unsupported WHOLE (the producer's rule).
    const sc = value.storyContext, mentions = readMentions(value.mentions);
    if (sc !== undefined && !(isObject(sc) && isLowerUuid(sc.authorAci) && count(sc.timestamp))) return null;
    return Object.freeze({ kind: 'text', timestamp: value.timestamp, body: value.body, expireTimerSeconds: timer === undefined || timer === 0 ? null : timer,
      ...(quote ? { quote } : {}), ...(linkPreview ? { linkPreview } : {}), ...(key ? { profileKey: key } : {}), ...(mentions ? { mentions } : {}),
      ...(sc !== undefined ? { storyContext: Object.freeze({ authorAci: (sc as { authorAci: string }).authorAci, timestamp: (sc as { timestamp: number }).timestamp }) } : {}),
      ...(value.blockScreenshotters === true ? { blockScreenshotters: true as const } : {}) });
  }
  if (value.kind === screenshotPolicyKind) {
    if (typeof value.blockScreenshotters !== 'boolean' || !count(value.timestamp)) return null;
    return Object.freeze({ kind: 'screenshotPolicy', blockScreenshotters: value.blockScreenshotters, timestamp: value.timestamp });
  }
  if (value.kind === screenshotLockKind) {
    if (typeof value.locked !== 'boolean' || !count(value.timestamp)) return null;
    return Object.freeze({ kind: 'screenshotLock', locked: value.locked, timestamp: value.timestamp });
  }
  if (value.kind === typingKind) {
    // MSGR-22.3-DESKTOP: a present groupId must be the groupKey grammar, else the document is unreadable WHOLE (never a 1:1 signal).
    if (!(typingActions as readonly unknown[]).includes(value.action) || !count(value.timestamp) || (value.groupId !== undefined && !isStoryGroupId(value.groupId))) return null;
    return Object.freeze({ kind: 'typing', action: value.action as TypingAction, timestamp: value.timestamp, ...(value.groupId !== undefined ? { groupId: value.groupId as string } : {}) });
  }
  if (value.kind === distributionKind) {
    if (!isLowerUuid(value.groupId) || typeof value.distributionMessage !== 'string' || value.distributionMessage === '') return null;
    return Object.freeze({ kind: 'senderKeyDistribution', groupId: value.groupId, distributionMessage: value.distributionMessage });
  }
  if (value.kind === attachmentKind) return decodeAttachmentValue(value);
  if (value.kind === receiptKind) {
    if (!(receiptTypes as readonly unknown[]).includes(value.type) || !receiptList(value.timestamps)) return null;
    return Object.freeze({ kind: 'receipt', type: value.type as ReceiptType, timestamps: Object.freeze([...value.timestamps]) });
  }
  if (value.kind === editKind) {
    if (!count(value.timestamp) || !count(value.targetTimestamp) || typeof value.body !== 'string' || value.body === '') return null;
    return Object.freeze({ kind: 'edit', timestamp: value.timestamp, targetTimestamp: value.targetTimestamp, body: value.body });
  }
  if (value.kind === reactionKind) {
    const remove = value.remove === undefined ? false : value.remove;
    // MSGR-23.7-DESKTOP: a present `story` must be a boolean (else Unsupported); absent reads false.
    if (!count(value.timestamp) || !count(value.targetTimestamp) || !isLowerUuid(value.targetAuthorAci) || !emojiBounded(value.emoji) || typeof remove !== 'boolean'
      || !(value.story === undefined || typeof value.story === 'boolean')) return null;
    return Object.freeze({ kind: 'reaction', timestamp: value.timestamp, targetTimestamp: value.targetTimestamp, targetAuthorAci: value.targetAuthorAci, emoji: value.emoji, remove,
      ...(value.story === true ? { story: true as const } : {}) });
  }
  if (value.kind === pinKind) {
    const unpin = value.unpin === undefined ? false : value.unpin;
    if (!count(value.timestamp) || !count(value.targetTimestamp) || !isLowerUuid(value.targetAuthorAci) || typeof unpin !== 'boolean') return null;
    return Object.freeze({ kind: 'pin', timestamp: value.timestamp, targetTimestamp: value.targetTimestamp, targetAuthorAci: value.targetAuthorAci, unpin });
  }
  if (value.kind === storyKind) return readStory(value);
  if (value.kind === groupDisbandKind) {
    if (!isLowerUuid(value.groupId) || !count(value.timestamp)) return null;
    return Object.freeze({ kind: 'groupDisband', groupId: value.groupId, timestamp: value.timestamp });
  }
  if (value.kind === 'groupKey') { // MSGR-15.5-DESKTOP: strict; an off-shape key document is unreadable WHOLE (never `other`, which is silently dropped)
    const key = groupKeyOfValue(value);
    return key ? Object.freeze({ kind: 'groupKey', ...key }) : null;
  }
  return Object.freeze({ kind: 'other' });
}
