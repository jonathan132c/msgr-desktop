import { decodeFile, type AttachmentFile } from './attachments-codec.js';
import type { ChatMember } from './chats.js';
import { allowedLinkUrl } from './links.js';
import { storyBackgrounds } from './messages-codec.js';
import { storyAge, type Stories, type StoredStory } from './stories.js';
import { isStoryPhoto, isStoryVideo, type StoryMedia, type StoryMediaAnswer } from './story-media.js';
import { maxStoryVideoMs, type StoryVideoOutput } from './story-video.js';

/**
 * The story viewer's main-process side (MSGR-23.13-DESKTOP), reached only through stories-viewer-boundary.ts. Every answer is
 * re-derived NOW from stories.ts entries() by the list's opaque per-launch row ref and a story index (oldest first), so a
 * stale or forged ref finds nothing and an index past the row's live stories finds nothing. No aci, group id, timestamp,
 * key, attachment pointer or URL leaves this module except the link, and that one only to the injected opener.
 *   - open(ref): the row's name, how many unexpired stories it has and where to start (the first one not yet viewed, else 0).
 *   - story(ref, index): the shown story: kind text | photo | video | unsupported (by the pointer's declared content type),
 *     the text's body, background (the NAME of one of the producer's closed storyBackgrounds, storyBackgroundNames: no colour
 *     crosses) and font (storyFonts), caption, whether a
 *     link exists, the age ("N min ago" / "N h ago", stories.ts storyAge on the injected clock), index / total, and the
 *     video's producer-supplied duration in ms (attachment document `duration`; 0 when absent, the viewer then uses 5 s).
 *   - markViewed(ref, index): stories.ts markViewed() -> the local msgr-story/1 `viewed` flag only. Nothing is sent: this
 *     service and stories.ts hold no sender, outbox or account-sync port, so no receipt or other envelope reaches the author.
 *   - media(ref, index, control): a photo through story-media.ts (fetch, digest before decrypt, isolated decode); a video
 *     through the same fetch into ONE isolated story video host (story-video.ts), which then answers the CURRENT frame on
 *     every ask for that story, the renderer's muted / paused flags applied to the host first (M toggles the host's audio,
 *     Space pauses its playback). Exactly one video host lives at a time: asking for (or showing, story()) another story,
 *     stopVideo(), a host failure, or no ask for videoIdleMs (the renderer stopped asking: closed, hidden, protected) stops it.
 *   - link(ref, index): the stored https link re-checked by links.ts allowedLinkUrl(), else null.
 *   - chat(ref): the chat list's opaque row ref of the author's direct chat (or the story's group), re-derived through
 *     chats.ts members() NOW; null when that chat is not listed.
 * Nothing logs.
 */
export const storyShowMs = 5000;
/** The renderer's names for messages-codec.ts storyBackgrounds, in its order (story-viewer.css maps each to its colour). */
export const storyBackgroundNames = Object.freeze(['green', 'blue', 'purple', 'orange', 'ink', 'rose'] as const);
/** A producer duration past this is not believed (10 min); the viewer then uses storyShowMs. */
export { maxStoryVideoMs };
/** A video host nobody asked a frame of for this long is stopped (the renderer asks every 100 ms playing, 250 ms paused). */
export const videoIdleMs = 750;
export type VideoControl = Readonly<{ muted: boolean; paused: boolean }>;
export type StoryKind = 'text' | 'photo' | 'video' | 'unsupported';
export type StoryView = Readonly<{ kind: StoryKind; body: string; background: string; font: string; caption: string; link: boolean; age: string;
  index: number; total: number; duration: number; group: boolean }>;
export type StoryOpen = Readonly<{ name: string; count: number; index: number }>;
export interface StoriesViewerPorts {
  /** The stories service while linked, else null. */
  stories(): Pick<Stories, 'entries' | 'markViewed'> | null;
  members(): readonly ChatMember[];
  now(): number;
  media: Pick<StoryMedia, 'view' | 'video'>;
  /** One-shot timer (main.ts: an unref'd setTimeout); returns its cancel. */
  timer(fn: () => void, ms: number): () => void;
}
export interface StoriesViewer {
  open(ref: string): StoryOpen | null;
  story(ref: string, index: number): StoryView | null;
  markViewed(ref: string, index: number): Promise<boolean>;
  /** null = no such story (the caller answers `none`). */
  media(ref: string, index: number, control: VideoControl): Promise<StoryMediaAnswer | null>;
  /** Stops the live video host, if any (media protection, closing the store). */
  stopVideo(): void;
  link(ref: string, index: number): string | null;
  chat(ref: string): string | null;
}

const fileOf = (s: StoredStory): AttachmentFile | null => (s.attachment === null ? null : decodeFile(s.attachment));
export function storyKind(s: StoredStory): StoryKind {
  if (s.text !== null) return 'text';
  const f = fileOf(s);
  if (f === null) return 'unsupported';
  if (isStoryPhoto(f)) return 'photo';
  return isStoryVideo(f) ? 'video' : 'unsupported';
}
/** The viewer's view of one stored story (pure). */
export function storyView(s: StoredStory, index: number, total: number, group: boolean, now: number): StoryView {
  const kind = storyKind(s), duration = kind === 'video' ? fileOf(s)?.duration ?? 0 : 0;
  const background = s.text ? storyBackgroundNames[storyBackgrounds.indexOf(s.text.background)] ?? '' : '';
  return Object.freeze({ kind, body: s.text?.body ?? '', background, font: s.text?.font ?? '', caption: s.caption ?? '',
    link: s.link !== null && allowedLinkUrl(s.link) !== null, age: storyAge(now - Math.min(s.timestamp, s.receivedAt)), index, total,
    duration: duration > 0 && duration <= maxStoryVideoMs ? duration : 0, group });
}
/** Where a row starts: its first story not yet viewed, else the first. */
export const firstUnviewed = (list: readonly StoredStory[]) => Math.max(0, list.findIndex((s) => !s.viewed));

export function createStoriesViewer(ports: StoriesViewerPorts): StoriesViewer {
  const at = (ref: string, index: number) => {
    const e = Number.isSafeInteger(index) && index >= 0 ? ports.stories()?.entries(ref) ?? null : null;
    const s = e?.stories[index];
    return e && s ? { e, s } : null;
  };
  // The ONE live video host: the story it plays (by author + timestamp), its applied flags and its idle stop.
  let live: { key: string; output: StoryVideoOutput; muted: boolean; paused: boolean; cancel: () => void } | null = null;
  let videoTail: Promise<unknown> = Promise.resolve();
  const keyOf = (s: StoredStory) => `${s.authorAci}.${s.timestamp}`;
  let epoch = 0; // moves on every stop, so a host that finished loading after its story was left is stopped, never kept
  const stopVideo = () => { epoch++; const v = live; live = null; if (v) { v.cancel(); v.output.stop(); } };
  const frameOf = async (s: StoredStory, file: AttachmentFile, control: VideoControl): Promise<StoryMediaAnswer> => {
    const key = keyOf(s);
    if (live?.key !== key) {
      stopVideo();
      const asked = epoch, v = await ports.media.video(file);
      if (asked !== epoch) { v.output?.stop(); return Object.freeze({ state: 'failed', view: null }); }
      if (v.state !== 'ready' || !v.output) return Object.freeze({ state: v.state === 'ready' ? 'failed' : v.state, view: null });
      live = { key, output: v.output, muted: false, paused: true, cancel: () => undefined };
    }
    const v = live;
    v.cancel(); v.cancel = ports.timer(() => { if (live === v) stopVideo(); }, videoIdleMs);
    try {
      if (v.muted !== control.muted) { await v.output.mute(control.muted); v.muted = control.muted; }
      if (v.paused !== control.paused) { await (control.paused ? v.output.pause() : v.output.play()); v.paused = control.paused; }
      const f = await v.output.frame();
      if (live !== v) { f.rgba.fill(0); return Object.freeze({ state: 'failed', view: null }); }
      return Object.freeze({ state: 'ready', view: Object.freeze({ width: f.width, height: f.height, rgba: f.rgba }) });
    } catch {
      if (live === v) stopVideo();
      return Object.freeze({ state: 'failed', view: null });
    }
  };
  return Object.freeze({
    open(ref: string) {
      const e = ports.stories()?.entries(ref) ?? null;
      return e && e.stories.length > 0 ? Object.freeze({ name: e.name, count: e.stories.length, index: firstUnviewed(e.stories) }) : null;
    },
    story(ref: string, index: number) {
      const hit = at(ref, index);
      if (live !== null && (!hit || live.key !== keyOf(hit.s))) stopVideo(); // moving on silences the video at once
      return hit ? storyView(hit.s, index, hit.e.stories.length, hit.e.group, ports.now()) : null;
    },
    async markViewed(ref: string, index: number) {
      const hit = at(ref, index), service = ports.stories();
      return hit !== null && service !== null && !hit.s.viewed ? service.markViewed(hit.s.authorAci, hit.s.timestamp) : false;
    },
    async media(ref: string, index: number, control: VideoControl) {
      const hit = at(ref, index);
      if (!hit) return null;
      const kind = storyKind(hit.s), file = fileOf(hit.s);
      if (kind === 'video' && file) {
        const run = videoTail.then(() => frameOf(hit.s, file, control));
        videoTail = run.catch(() => undefined);
        return run;
      }
      if (live !== null) stopVideo();
      return kind === 'photo' && file ? ports.media.view(file) : Object.freeze({ state: 'none' as const, view: null });
    },
    stopVideo,
    link(ref: string, index: number) {
      const link = at(ref, index)?.s.link ?? null;
      return link === null ? null : allowedLinkUrl(link);
    },
    chat(ref: string) {
      const e = ports.stories()?.entries(ref) ?? null;
      if (!e) return null;
      const m = ports.members().find((x) => (e.groupId !== null ? x.row.kind === 'group' && x.groupId === e.groupId
        : x.row.kind === 'direct' && x.aci === e.authorAci));
      return m ? m.row.ref : null;
    },
  });
}
