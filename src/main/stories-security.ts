import { maxPreviewUrlBytes, maxStoryBodyLength, storyFonts } from './messages-codec.js';

/**
 * The stories capabilities' reviewed shapes (MSGR-23.4-DESKTOP's three, moved here unchanged, and MSGR-23.20-DESKTOP's
 * stories.post), split out of security.ts for its size gate and spread into its ONE registry at the same position (security.ts
 * owns validation and dispatch; this file only declares and bounds). Pure: no import of security.ts, so no runtime cycle.
 *   - stories.post {text, background, font, link, audience} -> {schemaVersion, state, note}: posts ONE text story to "My story"
 *     (stories-post.ts). The request is bounded here before any handler runs (a body of 1..700 UTF-16 code units with a
 *     non-blank character, a background word of storyBackgroundNames, a font of the producer's set, link '' or https of at most 2048 UTF-8 bytes, audience
 *     exactly 'my-story'); the answer is a closed state word and the main process's own failure note. No aci, name, key,
 *     timestamp or recipient count crosses.
 */
const s = 'string', n = 'number', b = 'boolean';
export const storyCapabilities = Object.freeze({
  'stories.status': Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: n, enabled: b, rows: n, revision: n }) }),
  'stories.list': Object.freeze({ request: Object.freeze({ index: n }),
    response: Object.freeze({ schemaVersion: n, found: b, ref: s, name: s, meta: s, section: s, group: b }) }),
  'stories.setEnabled': Object.freeze({ request: Object.freeze({ on: b }), response: Object.freeze({ schemaVersion: n, done: b }) }),
  'stories.post': Object.freeze({ request: Object.freeze({ text: s, background: s, font: s, link: s, audience: s }),
    response: Object.freeze({ schemaVersion: n, state: s, note: s }) }),
} as const);
export interface StoriesContract {
  'stories.status': { request: Record<string, never>; response: { schemaVersion: number; enabled: boolean; rows: number; revision: number } };
  'stories.list': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; name: string; meta: string; section: string; group: boolean } };
  'stories.setEnabled': { request: { on: boolean }; response: { schemaVersion: number; done: boolean } };
  'stories.post': { request: { text: string; background: string; font: string; link: string; audience: string }; response: { schemaVersion: number; state: string; note: string } };
}
/**
 * stories.post's background WORDS, index-aligned with messages-codec.ts storyBackgrounds (Moss first ... Rose last): the renderer
 * names a swatch, the main process writes the producer's wire hex (stories-post.ts), so no wire colour is held in the renderer.
 */
export const storyBackgroundNames = Object.freeze(['moss', 'ocean', 'plum', 'clay', 'ink', 'rose'] as const);
/** The main process's one failure copy (the ticket's); the renderer shows it as given. */
export const storyPostFailedNote = "Couldn't post. Check your connection.";
export const storyPostStates = Object.freeze(['posted', 'failed', 'refused', 'unavailable'] as const);
const https = (v: string) => { try { return new URL(v).protocol === 'https:'; } catch { return false; } };
/** Request bounds beyond the field types (stories-post.ts re-validates the whole input again). */
export function storiesRequestOk(channel: string, p: Record<string, unknown>): boolean {
  if (channel !== 'stories.post') return true;
  const { text, background, font, link, audience } = p as { text: string; background: string; font: string; link: string; audience: string };
  return text.trim() !== '' && text.length <= maxStoryBodyLength && (storyBackgroundNames as readonly string[]).includes(background)
    && (storyFonts as readonly string[]).includes(font) && audience === 'my-story'
    && (link === '' || (https(link) && Buffer.byteLength(link, 'utf8') <= maxPreviewUrlBytes));
}
/** Response bounds: schema version 1, a closed state word, the failure note exactly on `failed` and '' otherwise. */
export function storiesResponseOk(channel: string, v: Record<string, unknown>): boolean {
  if (channel !== 'stories.post') return true;
  return v.schemaVersion === 1 && (storyPostStates as readonly unknown[]).includes(v.state) && v.note === (v.state === 'failed' ? storyPostFailedNote : '');
}
