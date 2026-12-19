import { httpsUrl, maxStoryBodyLength, maxStoryCaptionLength, storyBackgrounds, storyFonts } from './messages-codec.js';
export { maxStoryCaptionLength };

/**
 * The stories capabilities' reviewed shapes (MSGR-23.4-DESKTOP's three, moved here unchanged, MSGR-23.20-DESKTOP's stories.post and
 * MSGR-23.22-DESKTOP's five custom-list channels), split out of security.ts for its size gate and spread into its ONE registry at the
 * same position (security.ts owns validation and dispatch; this file only declares and bounds). Pure: no import of security.ts, so no
 * runtime cycle.
 *   - stories.post {text, background, font, link, audience} -> {schemaVersion, state, note}: posts ONE text story to "My story" or to
 *     a custom list (stories-post.ts). The request is bounded here before any handler runs (a body of 1..700 UTF-16 code units with a
 *     non-blank character, a background word of storyBackgroundNames, a font of the producer's set, link '' or https of at most 2048
 *     UTF-8 bytes, audience exactly 'my-story', a 32-hex per-launch list ref of stories.customList or (MSGR-23.10) a group ref of
 *     stories.groupAudience); the answer is a closed state
 *     word and the main process's own failure note. No aci, name, key, timestamp or recipient count crosses.
 *   - stories.customLists {} -> {schemaVersion, count, revision} / stories.customList {index} -> {schemaVersion, found, ref, name, meta}:
 *     the saved custom lists (story-lists.ts), one snapshot per count call that the index calls read. `name` is the list's own name and
 *     `meta` the main process's "Custom list · N people" line; the ref is an opaque per-launch handle. No member, aci or id crosses.
 *   - stories.listCandidates {} -> {schemaVersion, count} / stories.listCandidate {index} -> {schemaVersion, found, ref, name}: the
 *     accepted direct conversations a new list may hold, by opaque per-launch ref and the chat's name only.
 *   - stories.createList {name, refs} -> {schemaVersion, state, ref}: saves ONE list from candidate refs (space-joined, distinct);
 *     the answer is `saved` with the new list's ref or `unavailable` with ''. A refusal throws, never answers.
 *   - stories.groupAudiences {} -> {schemaVersion, count, revision} / stories.groupAudience {index} -> {schemaVersion, found, ref, name,
 *     meta} (MSGR-23.10-DESKTOP, story-groups.ts): the groups a story may be posted to as ONE group send. `ref` is 'group-' + 32 hex, an
 *     opaque per-launch handle (stories.post's audience also admits it; stories.postMedia does NOT), `name` the group chat's own title,
 *     `meta` the main process's "Group story · N members" line. No group id, member or aci crosses.
 *   - stories.pickMedia {kind photo | video} -> {schemaVersion, state, ref, kind, note} (MSGR-23.21-DESKTOP, story-media-pick.ts): the main
 *     process opens the OS file dialog, reads, sanitizes / probes and stages the file; `ref` (32 hex) crosses only on `picked`, `note` is
 *     storyVideoTooLongNote exactly on `tooLong` and '' otherwise. No path, file name, size, key or byte crosses.
 *   - stories.mediaPreview {ref} -> {schemaVersion, state ready | none | protected, width, height, rgba}: the picked photo's thumbnail pixels
 *     (long edge <= storyPreviewEdge, size-consistent base64, as attachments.thumbnail), `protected` with zeros while media protection is on.
 *   - stories.dropMedia {ref} -> {schemaVersion, done}: releases a pick (Discard); stories.postMedia {ref, audience, caption} takes the
 *     pick's ref and a caption of at most maxStoryCaptionLength UTF-16 code units.
 *   - stories.ownMedia (MSGR-23.19-DESKTOP) answers {kind, text, background, font} besides the media: index counts own stories OLDEST first
 *     (story-media.ts ownStoryOrder, the order a recipient receives them); a ready answer is kind 'media' or 'text' (ownMediaOk).
 */
const s = 'string', n = 'number', b = 'boolean';
export const storyCapabilities = Object.freeze({
  'stories.status': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, enabled: b, rows: n, revision: n }) }),
  'stories.list': Object.freeze({ request: Object.freeze({ index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, ref: s, name: s, meta: s, section: s, group: b }) }),
  'stories.setEnabled': Object.freeze({ request: Object.freeze({ on: b }), response: Object.freeze({ schemaVersion: n, done: b }) }),
  'stories.post': Object.freeze({ request: Object.freeze({ text: s, background: s, font: s, link: s, audience: s }),
    response: Object.freeze({ schemaVersion: n, state: s, note: s }) }),
  'stories.postMedia': Object.freeze({ request: Object.freeze({ ref: s, audience: s, caption: s }),
    response: Object.freeze({ schemaVersion: n, state: s, note: s }) }),
  'stories.ownMedia': Object.freeze({ request: Object.freeze({ index: n, includeMedia: b }),
    response: Object.freeze({ schemaVersion: n, count: n, revision: n, state: s, mime: s, bytes: 'mediaBytes' as const, kind: s, text: s, background: s, font: s }) }),
  'stories.pickMedia': Object.freeze({ request: Object.freeze({ kind: s }), response: Object.freeze({ schemaVersion: n, state: s, ref: s, kind: s, note: s }) }),
  'stories.mediaPreview': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, state: s, width: n, height: n, rgba: s }) }),
  'stories.dropMedia': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, done: b }) }),
  'stories.customLists': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, count: n, revision: n }) }),
  'stories.customList': Object.freeze({ request: Object.freeze({ index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, ref: s, name: s, meta: s }) }),
  'stories.listCandidates': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, count: n }) }),
  'stories.listCandidate': Object.freeze({ request: Object.freeze({ index: n }), response: Object.freeze({ schemaVersion: n, found: b, ref: s, name: s }) }),
  'stories.createList': Object.freeze({ request: Object.freeze({ name: s, refs: s }), response: Object.freeze({ schemaVersion: n, state: s, ref: s }) }),
  'stories.groupAudiences': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, count: n, revision: n }) }),
  'stories.groupAudience': Object.freeze({ request: Object.freeze({ index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, ref: s, name: s, meta: s }) }),
} as const);
export interface StoriesContract {
  'stories.status': { request: Record<string, never>; response: { schemaVersion: number; enabled: boolean; rows: number; revision: number } };
  'stories.list': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; name: string; meta: string; section: string; group: boolean } };
  'stories.setEnabled': { request: { on: boolean }; response: { schemaVersion: number; done: boolean } };
  'stories.post': { request: { text: string; background: string; font: string; link: string; audience: string }; response: { schemaVersion: number; state: string; note: string } };
  'stories.postMedia': { request: { ref: string; audience: string; caption: string }; response: { schemaVersion: number; state: string; note: string } };
  'stories.pickMedia': { request: { kind: string }; response: { schemaVersion: number; state: string; ref: string; kind: string; note: string } };
  'stories.mediaPreview': { request: { ref: string }; response: { schemaVersion: number; state: string; width: number; height: number; rgba: string } };
  'stories.dropMedia': { request: { ref: string }; response: { schemaVersion: number; done: boolean } };
  'stories.ownMedia': { request: { index: number; includeMedia: boolean }; response: { schemaVersion: number; count: number; revision: number; state: string; mime: string; bytes: Uint8Array; kind: string; text: string; background: string; font: string } };
  'stories.customLists': { request: Record<string, never>; response: { schemaVersion: number; count: number; revision: number } };
  'stories.customList': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; name: string; meta: string } };
  'stories.listCandidates': { request: Record<string, never>; response: { schemaVersion: number; count: number } };
  'stories.listCandidate': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; name: string } };
  'stories.createList': { request: { name: string; refs: string }; response: { schemaVersion: number; state: string; ref: string } };
  'stories.groupAudiences': { request: Record<string, never>; response: { schemaVersion: number; count: number; revision: number } };
  'stories.groupAudience': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; name: string; meta: string } };
}
/**
 * stories.post's background WORDS, index-aligned with messages-codec.ts storyBackgrounds (Moss first ... Rose last): the renderer
 * names a swatch, the main process writes the producer's wire hex (stories-post.ts), so no wire colour is held in the renderer.
 */
export const storyBackgroundNames = Object.freeze(['moss', 'ocean', 'plum', 'clay', 'ink', 'rose'] as const);
/**
 * MSGR-23.21-DESKTOP: a story caption's bound (UTF-16 code units, the unit of maxStoryBodyLength), the longest video a story takes, the
 * preview's long edge, the main process's own too-long copy (the renderer holds none) and the closed pick / preview state words.
 */
export const maxStoryVideoMs = 30_000, storyPreviewEdge = 160;
export const storyVideoTooLongNote = 'Videos can be up to 30 seconds';
export const storyPickKinds = Object.freeze(['photo', 'video'] as const);
export const storyPickStates = Object.freeze(['picked', 'none', 'tooLong', 'tooLarge', 'unsupported', 'failed', 'unavailable'] as const);
export const storyPreviewStates = Object.freeze(['ready', 'none', 'protected'] as const);
/** The main process's one failure copy (the ticket's); the renderer shows it as given. */
export const storyPostFailedNote = "Couldn't post. Check your connection.";
export const storyPostStates = Object.freeze(['posted', 'failed', 'refused', 'unavailable'] as const);
/** MSGR-23.22-DESKTOP bounds: at most this many saved lists (folder-style), a trimmed name of 1..maxStoryListName, 1..maxStoryListMembers members. */
export const maxStoryLists = 100, maxStoryListName = 256, maxStoryListMembers = 500;
/** An opaque per-launch list or candidate ref, and the stored list id: 32 lowercase hex. */
export const storyListRef = /^[0-9a-f]{32}$/;
export const storyListStates = Object.freeze(['saved', 'unavailable'] as const);
/** A saved list's name: trimmed (as the renderer sends it), 1..maxStoryListName code units. */
export const storyListNameOk = (name: unknown): name is string => typeof name === 'string' && name === name.trim() && name.length >= 1 && name.length <= maxStoryListName;
/** The main process's own meta line for a list (the renderer holds no copy): "Custom list · N people", "· 1 person". */
export const storyListMeta = (people: number) => `Custom list · ${people} ${people === 1 ? 'person' : 'people'}`;
/** MSGR-23.10-DESKTOP: a group audience's ref ('group-' + 32 hex, per launch), its bounds and the main process's own meta line "Group story · N members". */
export const storyGroupRef = /^group-[0-9a-f]{32}$/;
export const maxStoryGroups = 500, maxStoryGroupName = 256;
export const storyGroupMeta = (members: number) => `Group story · ${members} ${members === 1 ? 'member' : 'members'}`;
const groupMetaOk = (v: unknown) => typeof v === 'string' && /^Group story · (?:1 member|(?:0|[2-9]|[1-9]\d+) members)$/.test(v);
/** stories.post's audience: My story, a custom list ref or (MSGR-23.10-DESKTOP) a group ref. */
export const storyAudienceOk = (v: unknown): v is string => typeof v === 'string' && (v === 'my-story' || storyListRef.test(v) || storyGroupRef.test(v));
const metaOk = (v: unknown) => typeof v === 'string' && /^Custom list · (?:1 person|(?:0|[2-9]|[1-9]\d+) people)$/.test(v);
const natural = (v: unknown, max = Number.MAX_SAFE_INTEGER) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
/** createList's refs: 1..maxStoryListMembers distinct 32-hex tokens joined by single spaces. */
const refsOk = (refs: unknown) => {
  if (typeof refs !== 'string') return false;
  const tokens = refs.split(' ');
  return tokens.length >= 1 && tokens.length <= maxStoryListMembers && tokens.every((t) => storyListRef.test(t)) && new Set(tokens).size === tokens.length;
};
/**
 * MSGR-23.19-DESKTOP: stories.ownMedia's answer, re-derived by shape. `ready` is a media story (an image / video mime, bytes, kind
 * 'media', no text / background / font) or a text story (kind 'text', no bytes or mime, a non-blank body of at most maxStoryBodyLength,
 * a storyBackgroundNames word, a storyFonts word). `none` / `protected` carry nothing, not even a kind.
 */
const ownMediaOk = (v: Record<string, unknown>, bytes: Uint8Array) => {
  if (v.state === 'none' || v.state === 'protected') return v.mime === '' && bytes.byteLength === 0 && v.kind === '' && v.text === '' && v.background === '' && v.font === '';
  if (v.state !== 'ready' || v.count === 0) return false;
  if (v.kind === 'media') return bytes.byteLength > 0 && typeof v.mime === 'string' && /^(image|video)\//.test(v.mime) && v.text === '' && v.background === '' && v.font === '';
  return v.kind === 'text' && bytes.byteLength === 0 && v.mime === '' && typeof v.text === 'string' && v.text.trim() !== '' && v.text.length <= maxStoryBodyLength
    && (storyBackgroundNames as readonly unknown[]).includes(v.background) && (storyFonts as readonly unknown[]).includes(v.font);
};
/** Request bounds beyond the field types (stories-post.ts re-validates the whole input again; the link by messages-codec.ts httpsUrl). */
export function storiesRequestOk(channel: string, p: Record<string, unknown>): boolean {
  if (channel === 'stories.createList') return storyListNameOk(p.name) && refsOk(p.refs);
  if (channel === 'stories.ownMedia') return natural(p.index);
  if (channel === 'stories.postMedia') return typeof p.ref === 'string' && storyListRef.test(p.ref) &&
    typeof p.audience === 'string' && (p.audience === 'my-story' || storyListRef.test(p.audience)) && typeof p.caption === 'string' && p.caption.length <= maxStoryCaptionLength;
  if (channel === 'stories.pickMedia') return (storyPickKinds as readonly unknown[]).includes(p.kind);
  if (channel === 'stories.mediaPreview' || channel === 'stories.dropMedia') return typeof p.ref === 'string' && storyListRef.test(p.ref);
  if (channel !== 'stories.post') return true;
  const { text, background, font, link, audience } = p as { text: string; background: string; font: string; link: string; audience: string };
  return text.trim() !== '' && text.length <= maxStoryBodyLength && (storyBackgroundNames as readonly string[]).includes(background)
    && (storyFonts as readonly string[]).includes(font) && storyAudienceOk(audience)
    && (link === '' || httpsUrl(link));
}
/**
 * Response bounds: stories.post schema version 1, a closed state word, the failure note exactly on `failed` and '' otherwise;
 * the custom-list answers re-derived here too (a mistyped handler result never crosses): createList's closed states with a ref only on
 * `saved`, customList's meta line shape, and a found:false row wholly empty.
 */
export function storiesResponseOk(channel: string, v: Record<string, unknown>): boolean {
  switch (channel) {
    case 'stories.postMedia':
    case 'stories.post': return v.schemaVersion === 1 && (storyPostStates as readonly unknown[]).includes(v.state) && v.note === (v.state === 'failed' ? storyPostFailedNote : '');
    case 'stories.pickMedia': return v.schemaVersion === 1 && (storyPickStates as readonly unknown[]).includes(v.state) && (storyPickKinds as readonly unknown[]).includes(v.kind)
      && (v.state === 'picked' ? typeof v.ref === 'string' && storyListRef.test(v.ref) : v.ref === '') && v.note === (v.state === 'tooLong' ? storyVideoTooLongNote : '');
    case 'stories.dropMedia': return v.schemaVersion === 1 && typeof v.done === 'boolean';
    case 'stories.mediaPreview': {
      if (v.schemaVersion !== 1 || !(storyPreviewStates as readonly unknown[]).includes(v.state)) return false;
      if (v.state !== 'ready') return v.width === 0 && v.height === 0 && v.rgba === '';
      if (!natural(v.width, storyPreviewEdge) || !natural(v.height, storyPreviewEdge) || Number(v.width) < 1 || Number(v.height) < 1 || typeof v.rgba !== 'string') return false;
      const size = Number(v.width) * Number(v.height) * 4;
      if (v.rgba.length !== Math.ceil(size / 3) * 4) return false;
      const bytes = Buffer.from(v.rgba, 'base64');
      return bytes.length === size && bytes.toString('base64') === v.rgba;
    }
    case 'stories.ownMedia': return v.schemaVersion === 1 && natural(v.count) && natural(v.revision) && v.bytes instanceof Uint8Array && ownMediaOk(v, v.bytes);
    case 'stories.createList': return v.schemaVersion === 1 && (storyListStates as readonly unknown[]).includes(v.state)
      && (v.state === 'saved' ? typeof v.ref === 'string' && storyListRef.test(v.ref) : v.ref === '');
    case 'stories.customLists': return v.schemaVersion === 1 && natural(v.count, maxStoryLists) && natural(v.revision);
    case 'stories.customList': return v.schemaVersion === 1 && (v.found === true
      ? typeof v.ref === 'string' && storyListRef.test(v.ref) && storyListNameOk(v.name) && metaOk(v.meta) : v.ref === '' && v.name === '' && v.meta === '');
    case 'stories.groupAudiences': return v.schemaVersion === 1 && natural(v.count, maxStoryGroups) && natural(v.revision);
    case 'stories.groupAudience': return v.schemaVersion === 1 && (v.found === true
      ? typeof v.ref === 'string' && storyGroupRef.test(v.ref) && typeof v.name === 'string' && v.name.trim() !== '' && v.name.length <= maxStoryGroupName && groupMetaOk(v.meta)
      : v.ref === '' && v.name === '' && v.meta === '');
    case 'stories.listCandidates': return v.schemaVersion === 1 && natural(v.count, maxStoryListMembers);
    case 'stories.listCandidate': return v.schemaVersion === 1 && (v.found === true
      ? typeof v.ref === 'string' && storyListRef.test(v.ref) && typeof v.name === 'string' && v.name.length <= 4096 : v.ref === '' && v.name === '');
    default: return true;
  }
}
/**
 * The story viewer's capability shapes (MSGR-23.13-DESKTOP), split out of security.ts for its size gate and spread into its ONE
 * registry unchanged (security.ts owns validation and dispatch; this file only declares and bounds). Pure: no import of
 * security.ts, so no runtime cycle. A row crosses only as the Stories list's opaque row ref, a story only as an opaque
 * per-launch story ref, a chat only as the chat list's opaque row ref: never an aci, group id, timestamp, attachment pointer,
 * key or URL either way. Every answer is display text the main process wrote (name, subtitle, body, caption) or a closed word.
 *   - stories.open {ref} -> {found, name, count, start}: the row's unexpired stories (oldest first) and the first unviewed one.
 *   - stories.view {ref, index} -> one story: storyRef, kind text | photo | video, the text story's body / background (the
 *     content's own wire value, one of messages-codec.ts storyBackgrounds, painted as is; '' otherwise) / font, caption,
 *     subtitle "<age> · <i> of <n>", position / total, duration (ms the bar runs), hasLink, viewed, chatRef.
 *   - stories.markViewed {storyRef} -> {done}: the LOCAL viewed flag only (stories.ts markViewed); no receipt or envelope.
 *   - stories.media {storyRef} -> {state, width, height, rgba}: a photo's protected, isolated-worker rendition.
 *   - stories.openLink {storyRef} -> {opened}: the story's stored https link through links.ts and the OS default browser.
 *   - stories.video {storyRef} -> {state, duration, width, height} (MSGR-23.25-DESKTOP): starts a video story in main's private playback
 *     host; ready carries the DECODED duration (1..600 000 ms) and frame size (<= storyVideoEdge), every other state zeros.
 *   - stories.frame {storyRef, after} -> {state, seq, position, width, height, rgba}: the latest decoded frame newer than `after`
 *     (RGBA bytes of exactly width x height x 4, bounded); `none` / `ended` / `failed` (the host crashed, hung or failed to decode
 *     after it loaded: terminal) / `protected` carry zeros and no bytes.
 *   - stories.playback {storyRef, action} -> {done, paused, muted}: action is play | pause | mute | unmute | stop.
 *   No sealed bytes and no compressed plaintext cross; only decoded frames do, from the host through main.
 */
const pixels = Object.freeze({ schemaVersion: n, state: s, width: n, height: n, rgba: s });
export const storyViewerCapabilities = Object.freeze({
  'stories.open': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, found: b, name: s, count: n, start: n }) }),
  'stories.view': Object.freeze({ request: Object.freeze({ ref: s, index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, storyRef: s, kind: s, body: s, background: s, font: s, caption: s, subtitle: s,
      position: n, total: n, duration: n, hasLink: b, viewed: b, chatRef: s, replyName: s, canReply: b }) }),
  'stories.markViewed': Object.freeze({ request: Object.freeze({ storyRef: s }), response: Object.freeze({ schemaVersion: n, done: b }) }),
  'stories.media': Object.freeze({ request: Object.freeze({ storyRef: s }), response: pixels }),
  'stories.openLink': Object.freeze({ request: Object.freeze({ storyRef: s }), response: Object.freeze({ schemaVersion: n, opened: b }) }),
  // MSGR-23.25-DESKTOP: a video story's private playback. stories.video starts it (the decoded duration and frame size), stories.frame pulls
  // the latest decoded frame (RGBA bytes, a state word and no other content), stories.playback plays / pauses / mutes / stops it.
  'stories.video': Object.freeze({ request: Object.freeze({ storyRef: s }), response: Object.freeze({ schemaVersion: n, state: s, duration: n, width: n, height: n }) }),
  'stories.frame': Object.freeze({ request: Object.freeze({ storyRef: s, after: n }),
    response: Object.freeze({ schemaVersion: n, state: s, seq: n, position: n, width: n, height: n, rgba: 'mediaBytes' }) }),
  'stories.playback': Object.freeze({ request: Object.freeze({ storyRef: s, action: s }), response: Object.freeze({ schemaVersion: n, done: b, paused: b, muted: b }) }),
  // MSGR-23.7-DESKTOP: the ONLY story-viewer channels that send: one 1:1 reply / reaction to the story's author (an opaque story ref in, a closed state word out).
  'stories.reply': Object.freeze({ request: Object.freeze({ storyRef: s, text: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
  'stories.react': Object.freeze({ request: Object.freeze({ storyRef: s, emoji: s }), response: Object.freeze({ schemaVersion: n, state: s }) }),
} as const);
type Pixels = { schemaVersion: number; state: string; width: number; height: number; rgba: string };
export type StoryView = { schemaVersion: number; found: boolean; storyRef: string; kind: string; body: string; background: string; font: string; caption: string;
  subtitle: string; position: number; total: number; duration: number; hasLink: boolean; viewed: boolean; chatRef: string; replyName: string; canReply: boolean };
export interface StoryViewerContract {
  'stories.reply': { request: { storyRef: string; text: string }; response: { schemaVersion: number; state: string } };
  'stories.react': { request: { storyRef: string; emoji: string }; response: { schemaVersion: number; state: string } };
  'stories.open': { request: { ref: string }; response: { schemaVersion: number; found: boolean; name: string; count: number; start: number } };
  'stories.view': { request: { ref: string; index: number }; response: StoryView };
  'stories.markViewed': { request: { storyRef: string }; response: { schemaVersion: number; done: boolean } };
  'stories.media': { request: { storyRef: string }; response: Pixels };
  'stories.openLink': { request: { storyRef: string }; response: { schemaVersion: number; opened: boolean } };
  'stories.video': { request: { storyRef: string }; response: { schemaVersion: number; state: string; duration: number; width: number; height: number } };
  'stories.frame': { request: { storyRef: string; after: number };
    response: { schemaVersion: number; state: string; seq: number; position: number; width: number; height: number; rgba: Uint8Array } };
  'stories.playback': { request: { storyRef: string; action: string }; response: { schemaVersion: number; done: boolean; paused: boolean; muted: boolean } };
}
/** The most stories one row can hold (stories.ts maxStories) and the longest bar a video may ask for (10 min, the voice bound). */
export const maxRowStories = 500, maxStoryDurationMs = 600_000, storyMediaEdge = 1600;
/** MSGR-23.25-DESKTOP: a video frame's long edge, and the closed playback actions / video and frame states (story-video.ts mirrors the edge). */
export const storyVideoEdge = 720, storyPlaybackActions = Object.freeze(['play', 'pause', 'mute', 'unmute', 'stop'] as const);
export const storyVideoStates = Object.freeze(['ready', 'transport', 'decrypt', 'protected', 'failed', 'none'] as const);
export const storyFrameStates = Object.freeze(['frame', 'none', 'ended', 'failed', 'protected'] as const);
/** The closed story kinds, media states and text fonts (messages-codec.ts storyFonts). */
export const storyKinds = Object.freeze(['text', 'photo', 'video'] as const);
export const storyMediaStates = Object.freeze(['ready', 'video', 'transport', 'decrypt', 'protected', 'failed', 'none'] as const);
const fonts: readonly string[] = storyFonts;
/** MSGR-23.7-DESKTOP: the three reactions a story offers (the artboard's row), the closed send-state words and the reply's bound (messages-codec.ts maxSendLength). */
export const storyReactions = Object.freeze(['❤️', '😂', '🔥'] as const);
export const storySendStates = Object.freeze(['queued', 'waiting', 'held', 'unsupported', 'unavailable'] as const);
export const maxStoryReplyLength = 4096;
/** The reply field's placeholder as main builds it: "Reply to <first name>…" (at most 64 code units of name), or '' (no reply offered). */
const replyNameOk = (v: unknown) => typeof v === 'string' && /^Reply to \S{1,64}…$/u.test(v);
const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const count = (v: unknown, max: number) => Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= max;
const bounded = (v: unknown, max = 4096) => typeof v === 'string' && v.length <= max;
/** Request bounds beyond the field types (an IPC bound only; the viewer re-derives every ref). */
export function storyViewerRequestOk(channel: string, payload: Record<string, unknown>): boolean {
  if (channel === 'stories.open') return ref(payload.ref);
  if (channel === 'stories.view') return ref(payload.ref) && count(payload.index, maxRowStories - 1);
  if (channel === 'stories.reply') return ref(payload.storyRef) && typeof payload.text === 'string' && payload.text.trim() !== '' && payload.text.length <= maxStoryReplyLength;
  if (channel === 'stories.react') return ref(payload.storyRef) && (storyReactions as readonly unknown[]).includes(payload.emoji);
  if (channel === 'stories.frame') return ref(payload.storyRef) && count(payload.after, Number.MAX_SAFE_INTEGER);
  if (channel === 'stories.playback') return ref(payload.storyRef) && (storyPlaybackActions as readonly unknown[]).includes(payload.action);
  return ref(payload.storyRef);
}
/** Response bounds: schema version 1, closed words, bounded text, a not-found answer empty, pixels consistent with their size. */
export function storyViewerResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (v.schemaVersion !== 1) return false;
  if (channel === 'stories.open') {
    return bounded(v.name, 512) && count(v.count, maxRowStories) && count(v.start, maxRowStories)
      && (v.found === true ? Number(v.count) >= 1 && Number(v.start) < Number(v.count) : v.name === '' && v.count === 0 && v.start === 0);
  }
  if (channel === 'stories.view') {
    if (v.found !== true) {
      return v.storyRef === '' && v.kind === '' && v.body === '' && v.background === '' && v.caption === '' && v.subtitle === '' && v.total === 0 && v.chatRef === ''
        && v.replyName === '' && v.canReply === false
        // MSGR-11.274 nit 1: the rest of a not-found answer is empty too (the boundary's `notFound` already sends exactly these zeros).
        && v.font === '' && v.position === 0 && v.duration === 0 && v.hasLink === false && v.viewed === false;
    }
    return ref(v.storyRef) && replyNameOk(v.replyName) && typeof v.canReply === 'boolean' && (storyKinds as readonly unknown[]).includes(v.kind) && bounded(v.body, 65_536) && bounded(v.caption) && bounded(v.subtitle, 128)
      && (v.kind === 'text' ? fonts.includes(v.font as string) && (storyBackgrounds as readonly unknown[]).includes(v.background)
        : v.font === '' && v.body === '' && v.background === '')
      && count(v.total, maxRowStories) && Number(v.position) >= 1 && count(v.position, Number(v.total))
      && count(v.duration, maxStoryDurationMs) && Number(v.duration) >= 1 && (v.chatRef === '' || ref(v.chatRef));
  }
  if (channel === 'stories.reply' || channel === 'stories.react') return (storySendStates as readonly unknown[]).includes(v.state);
  if (channel === 'stories.media') {
    if (!(storyMediaStates as readonly unknown[]).includes(v.state)) return false;
    if (v.state !== 'ready') return v.width === 0 && v.height === 0 && v.rgba === '';
    if (!count(v.width, storyMediaEdge) || !count(v.height, storyMediaEdge) || Number(v.width) < 1 || Number(v.height) < 1 || typeof v.rgba !== 'string') return false;
    const size = Number(v.width) * Number(v.height) * 4;
    if (v.rgba.length !== Math.ceil(size / 3) * 4) return false;
    const bytes = Buffer.from(v.rgba, 'base64');
    return bytes.length === size && bytes.toString('base64') === v.rgba;
  }
  if (channel === 'stories.video') {
    if (!(storyVideoStates as readonly unknown[]).includes(v.state)) return false;
    if (v.state !== 'ready') return v.duration === 0 && v.width === 0 && v.height === 0;
    return count(v.duration, maxStoryDurationMs) && Number(v.duration) >= 1 && count(v.width, storyVideoEdge) && Number(v.width) >= 1 && count(v.height, storyVideoEdge) && Number(v.height) >= 1;
  }
  if (channel === 'stories.frame') {
    if (!(storyFrameStates as readonly unknown[]).includes(v.state) || !(v.rgba instanceof Uint8Array)) return false;
    if (v.state !== 'frame') return v.rgba.byteLength === 0 && v.seq === 0 && v.position === 0 && v.width === 0 && v.height === 0;
    return count(v.seq, Number.MAX_SAFE_INTEGER) && Number(v.seq) >= 1 && count(v.position, maxStoryDurationMs) && count(v.width, storyVideoEdge) && Number(v.width) >= 1
      && count(v.height, storyVideoEdge) && Number(v.height) >= 1 && v.rgba.byteLength === Number(v.width) * Number(v.height) * 4;
  }
  if (channel === 'stories.playback') return typeof v.done === 'boolean' && typeof v.paused === 'boolean' && typeof v.muted === 'boolean';
  return true;
}
