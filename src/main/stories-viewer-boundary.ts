import { allowedLinkUrl } from './links.js';
import { viewEdge } from './media-decoder.js';
import type { MediaProtection } from './media-protection.js';
import type { CapabilityHandlersFor } from './security.js';
import type { Stories, StoredStory } from './stories.js';
import { openSession, storyKind, storyMeta, storyPicture, storyVideo, type StoryMediaPorts, type StorySession, type ViewerEntry } from './stories-viewer.js';
import type { StoryPlayer } from './story-player.js';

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
 *   - stories.media {index, paused, muted} -> {state, width, height, rgba, durationMs}: a photo story's picture (stories-viewer.ts
 *     storyPicture: width, height, rgba), or a video story played in the ISOLATED story player (story-player.ts): the first call
 *     fetches it (storyVideo: the worker's metadata-stripped copy, copied into the player and zeroed here) and answers ready with
 *     the movie's durationMs; every later call for the playing story (the renderer polls at most playerFrameRate a second) renews
 *     the player's lease, hands it the renderer's paused / muted and answers the newest decoded frame as RGBA (width 0 = no new
 *     frame). No video byte crosses to the renderer, only pixels. A call for another story (and stories.open / stories.story)
 *     stops the player and aborts the previous story's download: its signed GET, decrypt and worker job. The window media
 *     protection (media-protection.ts, unchanged) is consulted BEFORE and AFTER the fetch and decode and on every frame,
 *     `protected` with nothing (the player stopped); every field a state or kind does not use is 0 / '';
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
  /** The isolated story player (main.ts: story-player.ts createStoryPlayer over an offscreen sandboxed window). */
  player: Pick<StoryPlayer, 'play' | 'poll' | 'playing' | 'stop'>;
  protection(): Pick<MediaProtection, 'revealAllowed'>;
  open(url: string): Promise<void>;
  chatOf(authorAci: string, groupId: string | null): string | null;
}
const refused = () => new Error('stories refused');
const noPixels = (state: string) => ({ schemaVersion: 1, state, width: 0, height: 0, rgba: '', durationMs: 0 });
/** RGBA as base64, the source zeroed once encoded. */
const encoded = (rgba: Uint8Array) => { try { return Buffer.from(rgba.buffer, rgba.byteOffset, rgba.length).toString('base64'); } finally { rgba.fill(0); } };
const missing = Object.freeze({ schemaVersion: 1, found: false, ref: '', name: '', meta: '', position: 0, total: 0, kind: '', body: '', background: '', font: '', caption: '', linkHost: '' });
const host = (link: string | null) => { const url = link === null ? null : allowedLinkUrl(link); return url === null ? '' : new URL(url).hostname; };

export function storiesViewerBoundary(ports: ViewerBoundaryPorts): CapabilityHandlersFor<'stories.open' | 'stories.story' | 'stories.view' | 'stories.media'
  | 'stories.openLink' | 'stories.chat'> {
  let session: StorySession | null = null, owner: Stories | null = null, last = Number.NEGATIVE_INFINITY;
  // The playing video's session-scoped key (`<opens>:<index>`) and duration; the fetch in flight (aborted when superseded).
  let opens = 0, playingMs = 0, inflight: AbortController | null = null;
  /** The session's entry at `index`, re-derived from the records stored NOW (null when gone, expired or another service's). */
  const live = (index: number): Readonly<{ entry: ViewerEntry; story: StoredStory }> | null => {
    if (!Number.isSafeInteger(index) || index < 0) throw refused();
    const s = ports.stories(), entry = session?.entries[index];
    if (!s || s !== owner || !entry) return null;
    const story = s.stored()?.find((e) => e.authorAci === entry.story.authorAci && e.timestamp === entry.story.timestamp);
    return story && story.expiresAt > ports.now() && s.enabled() ? { entry, story } : null;
  };
  /** The playing story still stands: the same service, switched on, not expired (a frame poll's cheap re-check; no record read). */
  const stillLive = (index: number) => {
    const s = ports.stories(), entry = session?.entries[index];
    return !!s && s === owner && !!entry && entry.story.expiresAt > ports.now() && s.enabled();
  };
  /** Moves on: the player stops and the previous fetch is aborted; returns the new fetch's signal. */
  const supersede = () => { ports.player.stop(); inflight?.abort(); inflight = new AbortController(); return inflight.signal; };
  /** The playing video's next poll: its newest frame (width 0 = none new), or why it stopped. */
  const frame = (key: string, index: number, paused: boolean, muted: boolean) => {
    if (!stillLive(index)) { ports.player.stop(); return noPixels('none'); }
    const p = ports.player.poll(key, paused, muted);
    if (p.state !== 'ready') { ports.player.stop(); return noPixels(p.state); }
    if (!p.frame) return { ...noPixels('ready'), durationMs: playingMs };
    if (!ports.protection().revealAllowed()) { ports.player.stop(); p.frame.rgba.fill(0); return noPixels('protected'); }
    return { ...noPixels('ready'), width: p.frame.width, height: p.frame.height, rgba: encoded(p.frame.rgba), durationMs: playingMs };
  };
  /** A video story: fetched, stripped by the worker, then played in the isolated player (its copy); ready with its duration. */
  const video = async (key: string, story: StoredStory, paused: boolean, muted: boolean, signal: AbortSignal) => {
    const m = await storyVideo(story, ports.media, signal);
    try {
      if (signal.aborted) return noPixels('none');
      if (!ports.protection().revealAllowed()) return noPixels('protected');
      if (m.state !== 'ready' || !m.video) return noPixels(m.state === 'ready' ? 'none' : m.state);
      const started = await ports.player.play(key, m.video.bytes, paused, muted);
      if (signal.aborted) { if (ports.player.playing() === key) ports.player.stop(); return noPixels('none'); }
      if (!ports.protection().revealAllowed()) { ports.player.stop(); return noPixels('protected'); }
      if (started !== 'ready') { ports.player.stop(); return noPixels('failed'); }
      playingMs = m.video.durationMs;
      return { ...noPixels('ready'), durationMs: playingMs };
    } finally { m.video?.bytes.fill(0); }
  };
  return Object.freeze({
    'stories.open': ({ ref }) => {
      if (!/^[0-9a-f]{32}$/.test(ref)) throw refused();
      supersede(); opens++;
      const s = ports.stories();
      session = s && s.enabled() ? openSession(s.viewerRows(), ref) : null; owner = s;
      return { schemaVersion: 1, opened: session !== null, count: session?.entries.length ?? 0, index: session?.start ?? 0 };
    },
    'stories.story': ({ index }) => {
      if (!Number.isSafeInteger(index) || index < 0) throw refused();
      supersede();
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
    'stories.media': async ({ index, paused, muted }) => {
      if (!Number.isSafeInteger(index) || index < 0) throw refused();
      const key = `${opens}:${index}`;
      if (!ports.protection().revealAllowed()) { supersede(); return noPixels('protected'); }
      if (ports.player.playing() === key) return frame(key, index, paused, muted);
      const signal = supersede(), l = live(index);
      if (!l) return noPixels('none');
      if (storyKind(l.story) === 'video') return video(key, l.story, paused, muted, signal);
      const v = await storyPicture(l.story, ports.media, signal);
      if (signal.aborted) { v.view?.rgba.fill(0); return noPixels('none'); }
      if (!ports.protection().revealAllowed()) { v.view?.rgba.fill(0); return noPixels('protected'); }
      if (v.state !== 'ready' || !v.view) return noPixels(v.state === 'ready' ? 'none' : v.state);
      if (v.view.width > viewEdge || v.view.height > viewEdge || v.view.rgba.length !== v.view.width * v.view.height * 4) throw refused();
      return { ...noPixels('ready'), width: v.view.width, height: v.view.height, rgba: encoded(v.view.rgba) };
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
