import { allowedLinkUrl } from './links.js';
import { viewEdge } from './media-decoder.js';
import type { MediaProtection } from './media-protection.js';
import type { CapabilityHandlersFor } from './security.js';
import type { Stories, StoredStory } from './stories.js';
import { openSession, storyKind, storyMeta, storyPicture, storyVideo, type StoryMediaPorts, type StorySession, type ViewerEntry } from './stories-viewer.js';

/**
 * The story viewer capabilities (MSGR-23.13-DESKTOP), reached only through dispatchCapability(). The renderer names a story only
 * by its INDEX in the session the last stories.open froze (stories-viewer.ts openSession); no aci, group id, timestamp, pointer,
 * key or URL crosses. Every index call re-derives the story from the stored records first: one that expired, was swept, was
 * deleted by the Stories switch, or belongs to another service (an unlink) answers found / done / opened false.
 *   - stories.open {ref} -> {opened, count, index}: freezes the order at the list row `ref` (stories.list's opaque ref);
 *   - stories.story {index} -> {found, ref, name, meta, position, total, kind text | photo | video, body, background, font, caption,
 *     linkHost}: what the stage shows: the row's ref (the list selection follows it), name, "<age> · <i> of <n>" (and i, n for the
 *     progress bars), a text story's body, background
 *     and font, the caption and the link's host (the chip's label; '' = no link);
 *   - stories.view {index} -> {done}: the story shown is marked viewed LOCALLY (stories.ts markViewed: a write and a revision;
 *     no receipt, outbox entry or request of any kind goes to the author);
 *   - stories.media {index} -> {state, width, height, rgba, durationMs, video}: a photo story's picture (stories-viewer.ts
 *     storyPicture: width, height, rgba) or a video story's file (storyVideo: durationMs and `video`, the base64 of the worker's
 *     metadata-stripped copy, which the renderer plays from a blob: URL; zeroed here once encoded); the window media protection
 *     (media-protection.ts, unchanged) is consulted BEFORE and AFTER the fetch and decode, `protected` with nothing; every field
 *     a state or kind does not use is 0 / '';
 *   - stories.openLink {index} -> {opened}: the STORED link (never a renderer value), re-checked by links.ts allowedLinkUrl() and
 *     handed to the injected opener (main.ts: shell.openExternal, the MSGR-14.15-DESKTOP path), at most one per minOpenIntervalMs
 *     on the monotonic clock;
 *   - stories.chat {index} -> {found, chatRef}: the story's conversation as the chat list's CURRENT opaque row ref (the injected
 *     `chatOf` port: main.ts resolves chats.ts members()); a conversation the chat list does not show answers found false.
 * A malformed ref or a non-integer index refuses the whole call. Nothing logs.
 */
export const minOpenIntervalMs = 1000;
export interface ViewerBoundaryPorts {
  stories(): Stories | null;
  now(): number;
  monotonic(): number;
  media: StoryMediaPorts;
  protection(): Pick<MediaProtection, 'revealAllowed'>;
  open(url: string): Promise<void>;
  chatOf(authorAci: string, groupId: string | null): string | null;
}
const refused = () => new Error('stories refused');
const noPixels = (state: string) => ({ schemaVersion: 1, state, width: 0, height: 0, rgba: '', durationMs: 0, video: '' });
const missing = Object.freeze({ schemaVersion: 1, found: false, ref: '', name: '', meta: '', position: 0, total: 0, kind: '', body: '', background: '', font: '', caption: '', linkHost: '' });
const host = (link: string | null) => { const url = link === null ? null : allowedLinkUrl(link); return url === null ? '' : new URL(url).hostname; };

export function storiesViewerBoundary(ports: ViewerBoundaryPorts): CapabilityHandlersFor<'stories.open' | 'stories.story' | 'stories.view' | 'stories.media'
  | 'stories.openLink' | 'stories.chat'> {
  let session: StorySession | null = null, owner: Stories | null = null, last = Number.NEGATIVE_INFINITY;
  /** The session's entry at `index`, re-derived from the records stored NOW (null when gone, expired or another service's). */
  const live = (index: number): Readonly<{ entry: ViewerEntry; story: StoredStory }> | null => {
    if (!Number.isSafeInteger(index) || index < 0) throw refused();
    const s = ports.stories(), entry = session?.entries[index];
    if (!s || s !== owner || !entry) return null;
    const story = s.stored()?.find((e) => e.authorAci === entry.story.authorAci && e.timestamp === entry.story.timestamp);
    return story && story.expiresAt > ports.now() && s.enabled() ? { entry, story } : null;
  };
  return Object.freeze({
    'stories.open': ({ ref }) => {
      if (!/^[0-9a-f]{32}$/.test(ref)) throw refused();
      const s = ports.stories();
      session = s && s.enabled() ? openSession(s.viewerRows(), ref) : null; owner = s;
      return { schemaVersion: 1, opened: session !== null, count: session?.entries.length ?? 0, index: session?.start ?? 0 };
    },
    'stories.story': ({ index }) => {
      const l = live(index);
      if (!l) return { ...missing };
      const { entry, story } = l;
      return { schemaVersion: 1, found: true, ref: entry.rowRef, name: entry.name, meta: storyMeta(entry, ports.now()), position: entry.position, total: entry.total,
        kind: storyKind(story),
        body: story.text?.body ?? '', background: story.text?.background ?? '', font: story.text?.font ?? '', caption: story.caption ?? '', linkHost: host(story.link) };
    },
    'stories.view': async ({ index }) => {
      const l = live(index), s = ports.stories();
      if (!l || !s) return { schemaVersion: 1, done: false };
      return { schemaVersion: 1, done: l.story.viewed || await s.markViewed(l.story.authorAci, l.story.timestamp) };
    },
    'stories.media': async ({ index }) => {
      const l = live(index);
      if (!ports.protection().revealAllowed()) return noPixels('protected');
      if (!l) return noPixels('none');
      if (storyKind(l.story) === 'video') {
        const m = await storyVideo(l.story, ports.media);
        try {
          if (!ports.protection().revealAllowed()) return noPixels('protected');
          if (m.state !== 'ready' || !m.video) return noPixels(m.state === 'ready' ? 'none' : m.state);
          const { bytes, durationMs } = m.video;
          return { ...noPixels('ready'), durationMs, video: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('base64') };
        } finally { m.video?.bytes.fill(0); }
      }
      const v = await storyPicture(l.story, ports.media);
      if (!ports.protection().revealAllowed()) return noPixels('protected');
      if (v.state !== 'ready' || !v.view) return noPixels(v.state === 'ready' ? 'none' : v.state);
      if (v.view.width > viewEdge || v.view.height > viewEdge || v.view.rgba.length !== v.view.width * v.view.height * 4) throw refused();
      return { ...noPixels('ready'), width: v.view.width, height: v.view.height,
        rgba: Buffer.from(v.view.rgba.buffer, v.view.rgba.byteOffset, v.view.rgba.length).toString('base64') };
    },
    'stories.openLink': async ({ index }) => {
      const l = live(index), url = l?.story.link ? allowedLinkUrl(l.story.link) : null;
      if (url === null) return { schemaVersion: 1, opened: false };
      const at = ports.monotonic();
      if (at - last < minOpenIntervalMs) return { schemaVersion: 1, opened: false };
      last = at;
      try { await ports.open(url); } catch { return { schemaVersion: 1, opened: false }; }
      return { schemaVersion: 1, opened: true };
    },
    'stories.chat': ({ index }) => {
      const l = live(index), chatRef = l ? ports.chatOf(l.story.authorAci, l.story.groupId) : null;
      return { schemaVersion: 1, found: typeof chatRef === 'string' && chatRef !== '', chatRef: typeof chatRef === 'string' ? chatRef : '' };
    },
  });
}
