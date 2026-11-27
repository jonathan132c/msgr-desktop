import { viewEdge } from './media-decoder.js';
import type { MediaProtection } from './media-protection.js';
import type { CapabilityHandlersFor } from './security.js';
import type { StoriesViewer } from './stories-viewer.js';

/**
 * The story viewer's capabilities (MSGR-23.13-DESKTOP), reached only through dispatchCapability(). A row is named only by
 * the opaque per-launch ref stories.list gave it, a story by its index in that row (oldest first); everything is re-derived
 * in the main process (stories-viewer.ts) and the whole call is refused on a malformed ref or index. No aci, group id,
 * timestamp, key, attachment pointer or URL crosses either way; nothing logs.
 *   - stories.open {ref} -> {found, name, count, index}: where the row starts (its first unviewed story).
 *   - stories.story {ref, index} -> {found, kind, body, background, font, caption, link, age, index, total, duration, group}.
 *   - stories.view {ref, index} -> {done}: the local viewed flag only; sends nothing (no envelope, no receipt).
 *   - stories.media {ref, index, muted, paused} -> {state ready | none | protected | transport | decrypt | failed, width, height,
 *     rgba}: a photo's RGBA (<= viewEdge, painted with putImageData; never a URL), or a video's CURRENT frame (<= videoFrameEdge)
 *     from the isolated story video host, the renderer's muted / paused flags applied to the host first (photo: ignored). The
 *     window media protection (media-protection.ts, the ONE owner) is consulted BEFORE and AFTER the fetch and decode;
 *     protected / failures carry no pixels, and protected also stops a video host (no sound while protected).
 *   - stories.openLink {ref, index} -> {opened}: the stored https link, re-derived and re-checked (links.ts allowedLinkUrl),
 *     handed to the SAME injected opener as messages.openUrl (main.ts: shell.openExternal, the OS default browser); at most
 *     one open per minStoryOpenMs on the monotonic clock (a throttled or failed open answers opened: false).
 *   - stories.chat {ref} -> {found, chatRef}: the chat list's opaque row ref of that person's (or group's) listed chat.
 */
export const minStoryOpenMs = 1000;
const refused = () => new Error('stories refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const isIndex = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const noPixels = (state: string) => ({ schemaVersion: 1, state, width: 0, height: 0, rgba: '' });
const noStory = Object.freeze({ schemaVersion: 1, found: false, kind: '', body: '', background: '', font: '', caption: '', link: false, age: '',
  index: 0, total: 0, duration: 0, group: false });

export function storiesViewerBoundary(viewer: () => StoriesViewer | null, protection: () => Pick<MediaProtection, 'revealAllowed'>,
  open: (url: string) => Promise<void>, now: () => number)
  : CapabilityHandlersFor<'stories.open' | 'stories.story' | 'stories.view' | 'stories.media' | 'stories.openLink' | 'stories.chat'> {
  let last = Number.NEGATIVE_INFINITY;
  const both = (ref: unknown, index: unknown) => { if (!isRef(ref) || !isIndex(index)) throw refused(); };
  return Object.freeze({
    'stories.open': ({ ref }) => {
      if (!isRef(ref)) throw refused();
      const r = viewer()?.open(ref) ?? null;
      return r ? { schemaVersion: 1, found: true, name: r.name, count: r.count, index: r.index } : { schemaVersion: 1, found: false, name: '', count: 0, index: 0 };
    },
    'stories.story': ({ ref, index }) => {
      both(ref, index);
      const s = viewer()?.story(ref, index) ?? null;
      return s ? { schemaVersion: 1, found: true, ...s } : { ...noStory };
    },
    'stories.view': async ({ ref, index }) => {
      both(ref, index);
      const v = viewer();
      return { schemaVersion: 1, done: v ? await v.markViewed(ref, index) : false };
    },
    'stories.media': async ({ ref, index, muted, paused }) => {
      both(ref, index);
      if (typeof muted !== 'boolean' || typeof paused !== 'boolean') throw refused();
      // Protected: no pixels AND no sound (a playing video's host is stopped, before and after).
      if (!protection().revealAllowed()) { viewer()?.stopVideo(); return noPixels('protected'); }
      const m = await viewer()?.media(ref, index, { muted, paused }) ?? null;
      if (!protection().revealAllowed()) { viewer()?.stopVideo(); m?.view?.rgba.fill(0); return noPixels('protected'); }
      if (!m || m.state !== 'ready' || !m.view) return noPixels(m && m.state !== 'ready' ? m.state : 'none');
      const { width, height, rgba } = m.view;
      if (width > viewEdge || height > viewEdge || rgba.length !== width * height * 4) { rgba.fill(0); throw refused(); }
      const encoded = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.length).toString('base64');
      rgba.fill(0);
      return { schemaVersion: 1, state: 'ready', width, height, rgba: encoded };
    },
    'stories.openLink': async ({ ref, index }) => {
      both(ref, index);
      const url = viewer()?.link(ref, index) ?? null;
      if (url === null) throw refused();
      const t = now();
      if (t - last < minStoryOpenMs) return { schemaVersion: 1, opened: false };
      last = t;
      try { await open(url); } catch { return { schemaVersion: 1, opened: false }; }
      return { schemaVersion: 1, opened: true };
    },
    'stories.chat': ({ ref }) => {
      if (!isRef(ref)) throw refused();
      const chatRef = viewer()?.chat(ref) ?? null;
      return { schemaVersion: 1, found: chatRef !== null, chatRef: chatRef ?? '' };
    },
  });
}
