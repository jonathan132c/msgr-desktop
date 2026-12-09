import { httpsUrl, maxStoryBodyLength, maxStoryCaptionLength, storyFonts } from './messages-codec.js';

/**
 * The stories capabilities' reviewed shapes (MSGR-23.4-DESKTOP's three, moved here unchanged, MSGR-23.20-DESKTOP's stories.post and
 * MSGR-23.22-DESKTOP's five custom-list channels), split out of security.ts for its size gate and spread into its ONE registry at the
 * same position (security.ts owns validation and dispatch; this file only declares and bounds). Pure: no import of security.ts, so no
 * runtime cycle.
 *   - stories.post {text, background, font, link, audience} -> {schemaVersion, state, note}: posts ONE text story to "My story" or to
 *     a custom list (stories-post.ts). The request is bounded here before any handler runs (a body of 1..700 UTF-16 code units with a
 *     non-blank character, a background word of storyBackgroundNames, a font of the producer's set, link '' or https of at most 2048
 *     UTF-8 bytes, audience exactly 'my-story' or a 32-hex per-launch list ref of stories.customList); the answer is a closed state
 *     word and the main process's own failure note. No aci, name, key, timestamp or recipient count crosses.
 *   - stories.customLists {} -> {schemaVersion, count, revision} / stories.customList {index} -> {schemaVersion, found, ref, name, meta}:
 *     the saved custom lists (story-lists.ts), one snapshot per count call that the index calls read. `name` is the list's own name and
 *     `meta` the main process's "Custom list · N people" line; the ref is an opaque per-launch handle. No member, aci or id crosses.
 *   - stories.listCandidates {} -> {schemaVersion, count} / stories.listCandidate {index} -> {schemaVersion, found, ref, name}: the
 *     accepted direct conversations a new list may hold, by opaque per-launch ref and the chat's name only.
 *   - stories.createList {name, refs} -> {schemaVersion, state, ref}: saves ONE list from candidate refs (space-joined, distinct);
 *     the answer is `saved` with the new list's ref or `unavailable` with ''. A refusal throws, never answers.
 *   - stories.pickMedia {kind} -> {schemaVersion, state, kind, ref, note, width, height, rgba, seconds} (MSGR-23.21-DESKTOP): the MAIN process
 *     opens the OS dialog (story-media.ts); the answer is a closed state word, the kind echoed, the opaque 32-hex per-pick ref only on
 *     `picked`, the main process's own refusal note (storyMediaNote: exactly the ticket's 'Videos can be up to 30 seconds' for too-long), a
 *     picked photo's <= 160 px sanitized thumbnail (width / height 1..160 and exactly width x height x 4 bytes of canonical base64, else
 *     0 / 0 / '') and a picked video's whole seconds (1..30; 0 otherwise). No path, name, byte, pointer or key crosses.
 *   - stories.discardMedia {ref} -> {schemaVersion, done}: drops the held media (zeroed) the ref names.
 *   - stories.postMedia {media, caption, audience} -> {schemaVersion, state, note}: posts the held media by its ref as ONE photo or video
 *     story (stories-post.ts postMedia). Bounded here before any handler runs: a 32-hex media ref, a caption of at most
 *     maxStoryCaptionLength UTF-16 units, the audience rule; the answer is stories.post's (a closed state word, the failure note exactly on `failed`).
 */
const s = 'string', n = 'number', b = 'boolean';
export const storyCapabilities = Object.freeze({
  'stories.status': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, enabled: b, rows: n, revision: n }) }),
  'stories.list': Object.freeze({ request: Object.freeze({ index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, ref: s, name: s, meta: s, section: s, group: b }) }),
  'stories.setEnabled': Object.freeze({ request: Object.freeze({ on: b }), response: Object.freeze({ schemaVersion: n, done: b }) }),
  'stories.post': Object.freeze({ request: Object.freeze({ text: s, background: s, font: s, link: s, audience: s }),
    response: Object.freeze({ schemaVersion: n, state: s, note: s }) }),
  'stories.customLists': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, count: n, revision: n }) }),
  'stories.customList': Object.freeze({ request: Object.freeze({ index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, ref: s, name: s, meta: s }) }),
  'stories.listCandidates': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, count: n }) }),
  'stories.listCandidate': Object.freeze({ request: Object.freeze({ index: n }), response: Object.freeze({ schemaVersion: n, found: b, ref: s, name: s }) }),
  'stories.createList': Object.freeze({ request: Object.freeze({ name: s, refs: s }), response: Object.freeze({ schemaVersion: n, state: s, ref: s }) }),
  'stories.pickMedia': Object.freeze({ request: Object.freeze({ kind: s }),
    response: Object.freeze({ schemaVersion: n, state: s, kind: s, ref: s, note: s, width: n, height: n, rgba: s, seconds: n }) }),
  'stories.discardMedia': Object.freeze({ request: Object.freeze({ ref: s }), response: Object.freeze({ schemaVersion: n, done: b }) }),
  'stories.postMedia': Object.freeze({ request: Object.freeze({ media: s, caption: s, audience: s }), response: Object.freeze({ schemaVersion: n, state: s, note: s }) }),
} as const);
export interface StoriesContract {
  'stories.status': { request: Record<string, never>; response: { schemaVersion: number; enabled: boolean; rows: number; revision: number } };
  'stories.list': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; name: string; meta: string; section: string; group: boolean } };
  'stories.setEnabled': { request: { on: boolean }; response: { schemaVersion: number; done: boolean } };
  'stories.post': { request: { text: string; background: string; font: string; link: string; audience: string }; response: { schemaVersion: number; state: string; note: string } };
  'stories.customLists': { request: Record<string, never>; response: { schemaVersion: number; count: number; revision: number } };
  'stories.customList': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; name: string; meta: string } };
  'stories.listCandidates': { request: Record<string, never>; response: { schemaVersion: number; count: number } };
  'stories.listCandidate': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; name: string } };
  'stories.createList': { request: { name: string; refs: string }; response: { schemaVersion: number; state: string; ref: string } };
  'stories.pickMedia': { request: { kind: string }; response: { schemaVersion: number; state: string; kind: string; ref: string; note: string; width: number; height: number; rgba: string; seconds: number } };
  'stories.discardMedia': { request: { ref: string }; response: { schemaVersion: number; done: boolean } };
  'stories.postMedia': { request: { media: string; caption: string; audience: string }; response: { schemaVersion: number; state: string; note: string } };
}
/**
 * stories.post's background WORDS, index-aligned with messages-codec.ts storyBackgrounds (Moss first ... Rose last): the renderer
 * names a swatch, the main process writes the producer's wire hex (stories-post.ts), so no wire colour is held in the renderer.
 */
export const storyBackgroundNames = Object.freeze(['moss', 'ocean', 'plum', 'clay', 'ink', 'rose'] as const);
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
const metaOk = (v: unknown) => typeof v === 'string' && /^Custom list · (?:1 person|(?:0|[2-9]|[1-9]\d+) people)$/.test(v);
const natural = (v: unknown, max = Number.MAX_SAFE_INTEGER) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
/** createList's refs: 1..maxStoryListMembers distinct 32-hex tokens joined by single spaces. */
const refsOk = (refs: unknown) => {
  if (typeof refs !== 'string') return false;
  const tokens = refs.split(' ');
  return tokens.length >= 1 && tokens.length <= maxStoryListMembers && tokens.every((t) => storyListRef.test(t)) && new Set(tokens).size === tokens.length;
};
/** MSGR-23.21-DESKTOP: the kinds a story's media is picked as, the closed pick states and the post states (a media post answers stories.post's). */
export const storyMediaKinds = Object.freeze(['photo', 'video'] as const);
export const storyPickStates = Object.freeze(['picked', 'cancelled', 'too-long', 'too-large', 'unsupported', 'malformed', 'failed', 'unavailable'] as const);
export type StoryMediaKind = (typeof storyMediaKinds)[number];
export type StoryPickState = (typeof storyPickStates)[number];
/** The ticket's exact copy for a video past 30 seconds. */
export const storyVideoTooLongNote = 'Videos can be up to 30 seconds';
const photoNotes: Readonly<Partial<Record<StoryPickState, string>>> = Object.freeze({
  // The photo refusals reuse compose.js's existing image wording (MSGR-14.20-DESKTOP): the same sanitizer refuses them.
  unsupported: "This image type can't be sent yet: its hidden details (like location) can't be removed. Send a JPEG or PNG instead.",
  malformed: "This image couldn't be checked for hidden details (like location), so it wasn't sent.",
  'too-large': 'This image is too large to remove its hidden details (like location). Images can be up to 32 MB.',
});
const videoNotes: Readonly<Partial<Record<StoryPickState, string>>> = Object.freeze({
  'too-long': storyVideoTooLongNote,
  'too-large': 'This video is too large. Videos can be up to 100 MB.',
  unsupported: "This video type isn't supported yet. Choose an MP4 or MOV video.",
  malformed: "This video couldn't be read, so it wasn't added.",
});
/** The failure copy of a pick that could not complete, whatever the kind. */
const pickFailedNote = "Couldn't open that file. Try again.";
/**
 * The main process's ONE copy for a pick (the renderer shows it as given): '' for `picked` and `cancelled`, the kind's own refusal, the
 * shared failure line for `failed` / `unavailable`; null for a combination that cannot happen (a photo is never `too-long`), which a
 * response check then refuses.
 */
export function storyMediaNote(kind: unknown, state: unknown): string | null {
  if ((kind !== 'photo' && kind !== 'video') || !(storyPickStates as readonly unknown[]).includes(state)) return null;
  const st = state as StoryPickState;
  if (st === 'picked' || st === 'cancelled') return '';
  if (st === 'failed' || st === 'unavailable') return pickFailedNote;
  return (kind === 'photo' ? photoNotes : videoNotes)[st] ?? null;
}
/** width / height 1..160 with exactly width x height x 4 canonical base64 bytes, or 0 / 0 / '' (the attachments.thumbnail rule). */
function pixelsOk(width: unknown, height: unknown, rgba: unknown): boolean {
  if (width === 0 && height === 0 && rgba === '') return true;
  if (!natural(width, 160) || !natural(height, 160) || Number(width) < 1 || Number(height) < 1 || typeof rgba !== 'string') return false;
  const size = Number(width) * Number(height) * 4;
  if (rgba.length !== Math.ceil(size / 3) * 4) return false;
  const bytes = Buffer.from(rgba, 'base64');
  return bytes.length === size && bytes.toString('base64') === rgba;
}
/** Request bounds beyond the field types (stories-post.ts re-validates the whole input again; the link by messages-codec.ts httpsUrl). */
export function storiesRequestOk(channel: string, p: Record<string, unknown>): boolean {
  if (channel === 'stories.createList') return storyListNameOk(p.name) && refsOk(p.refs);
  if (channel === 'stories.pickMedia') return (storyMediaKinds as readonly unknown[]).includes(p.kind);
  if (channel === 'stories.discardMedia') return storyListRef.test(p.ref as string);
  if (channel === 'stories.postMedia') {
    const { media, caption, audience } = p as { media: string; caption: string; audience: string };
    return storyListRef.test(media) && caption.length <= maxStoryCaptionLength && (audience === 'my-story' || storyListRef.test(audience));
  }
  if (channel !== 'stories.post') return true;
  const { text, background, font, link, audience } = p as { text: string; background: string; font: string; link: string; audience: string };
  return text.trim() !== '' && text.length <= maxStoryBodyLength && (storyBackgroundNames as readonly string[]).includes(background)
    && (storyFonts as readonly string[]).includes(font) && (audience === 'my-story' || storyListRef.test(audience))
    && (link === '' || httpsUrl(link));
}
/**
 * Response bounds: stories.post schema version 1, a closed state word, the failure note exactly on `failed` and '' otherwise;
 * the custom-list answers re-derived here too (a mistyped handler result never crosses): createList's closed states with a ref only on
 * `saved`, customList's meta line shape, and a found:false row wholly empty.
 */
export function storiesResponseOk(channel: string, v: Record<string, unknown>): boolean {
  switch (channel) {
    case 'stories.post':
    case 'stories.postMedia': return v.schemaVersion === 1 && (storyPostStates as readonly unknown[]).includes(v.state) && v.note === (v.state === 'failed' ? storyPostFailedNote : '');
    case 'stories.discardMedia': return v.schemaVersion === 1;
    case 'stories.pickMedia': {
      const note = v.schemaVersion === 1 && (storyPickStates as readonly unknown[]).includes(v.state) ? storyMediaNote(v.kind, v.state) : null;
      if (note === null || v.note !== note || !pixelsOk(v.width, v.height, v.rgba)) return false;
      if (v.state !== 'picked') return v.ref === '' && v.width === 0 && v.seconds === 0;
      if (typeof v.ref !== 'string' || !storyListRef.test(v.ref)) return false;
      // A picked video has seconds (<= 30, rounded up) and no pixels; a picked photo has no seconds (its thumbnail may be absent: progressive JPEG).
      return v.kind === 'video' ? v.width === 0 && natural(v.seconds, 30) && Number(v.seconds) >= 1 : v.seconds === 0;
    }
    case 'stories.createList': return v.schemaVersion === 1 && (storyListStates as readonly unknown[]).includes(v.state)
      && (v.state === 'saved' ? typeof v.ref === 'string' && storyListRef.test(v.ref) : v.ref === '');
    case 'stories.customLists': return v.schemaVersion === 1 && natural(v.count, maxStoryLists) && natural(v.revision);
    case 'stories.customList': return v.schemaVersion === 1 && (v.found === true
      ? typeof v.ref === 'string' && storyListRef.test(v.ref) && storyListNameOk(v.name) && metaOk(v.meta) : v.ref === '' && v.name === '' && v.meta === '');
    case 'stories.listCandidates': return v.schemaVersion === 1 && natural(v.count, maxStoryListMembers);
    case 'stories.listCandidate': return v.schemaVersion === 1 && (v.found === true
      ? typeof v.ref === 'string' && storyListRef.test(v.ref) && typeof v.name === 'string' && v.name.length <= 4096 : v.ref === '' && v.name === '');
    default: return true;
  }
}
