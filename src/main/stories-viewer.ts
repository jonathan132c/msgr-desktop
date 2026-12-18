import { createHmac, randomBytes } from 'node:crypto';
import { maxImageBytes } from './attachment-thumbs.js';
import { decodeFile, fitsCap, openChunkedYielding, sealedDigest, sealedLength, type AttachmentFile } from './attachments-codec.js';
import type { ChatMember } from './chats.js';
import { allowedLinkUrl } from './links.js';
import { imageKind, kindPrefix, type MediaDecoder, type MediaThumb } from './media-decoder.js';
import { maxStoryDurationMs } from './stories-security.js';
import { storyAge, type Stories, type StoredStory } from './stories.js';
import type { SendState } from './messages-api.js';
import type { StoryReplies } from './story-reply.js';
import type { StoryVideo, StoryVideoAction, StoryVideoFrame } from './story-video.js';

/**
 * The story viewer's main-process side (MSGR-23.13-DESKTOP), reached only through stories-viewer-boundary.ts. It reads the
 * stories stories.ts stores (MSGR-23.4-DESKTOP) through its row() seam. VIEWING writes nothing of its own: it marks a story
 * viewed through stories.ts markViewed(), the existing msgr-story/1 `viewed` boolean, and no receipt or other envelope is ever
 * built or sent. MSGR-23.7-DESKTOP: ONLY an explicit reply() / react() sends, through the injected `replies` service (story-reply.ts),
 * and only to the story author's 1:1 (never the group, never a receipt); this module still holds no sender, outbox or relay port.
 * Nothing about a story is logged.
 *   - open(rowRef) / view(rowRef, index): the row's unexpired stories oldest first, the first unviewed one to start at; one
 *     story's kind (text, or photo / video by its attachment pointer's contentType), the text story's body, background (its
 *     stored wire value, one of messages-codec.ts storyBackgrounds, which the renderer paints as is) and font, its caption, the subtitle "<age> · <i> of <n>" on the injected
 *     clock (stories.ts storyAge), how long its bar runs (storyBarMs for text and photo, a video's pointer duration), whether it
 *     has a link, and the chat list's opaque row ref of that person's (or group's) chat for "Go to chat" ('' when not listed).
 *     A story is named outward ONLY by an opaque per-launch story ref (HMAC under an in-memory key), resolved here.
 *   - media(storyRef): a photo is fetched by the injected `download` port (main.ts: the MSGR-14.10-DESKTOP attachment routes'
 *     download-url + the signed GET), its digest verified BEFORE any decryption, opened in memory with the chunked AEAD
 *     (attachments-codec.ts), decoded by the isolated media worker's view() (media-decoder.ts; sanitized, long edge <= 1600) and
 *     the plaintext zeroed at once; nothing is stored or cached. The window media protection (media-protection.ts) is consulted
 *     before the fetch AND after the decode. Failures stay DISTINCT and carry no pixels: transport (the download failed),
 *     decrypt (digest mismatch or a chunk that does not open), protected, failed (the worker), none (not a decodable image).
 *     One media read at a time (single flight, as attachment-viewer.ts createImageViewer), so plaintext never piles up, and
 *     latest-wins (MSGR-23.13 round 2): a queued ask a newer one superseded answers `none` with no download, and a superseded
 *     read in flight has its download aborted (round 3: the port's AbortSignal) and answers `none`, never decrypted or decoded.
 *     A video still answers `video` here with no pixels: it never goes through the image worker.
 *   - video(storyRef) / frame(storyRef, after) / playback(storyRef, action) (MSGR-23.25-DESKTOP, closing that gap): a video story is
 *     fetched, digest-verified, decrypted and size-checked exactly as a photo (protection before the fetch and after the decrypt,
 *     the same single flight and latest-wins tail), then its plaintext is handed ONLY to the private playback host (story-video.ts)
 *     and zeroed. The host decodes and plays the audio itself; the renderer pulls the latest decoded frame through frame() and
 *     steers it with playback(): neither the sealed bytes nor the compressed plaintext ever reach it. A newer media / video ask, or
 *     an explicit stop, stops the previous host so audio never overlaps. Failures stay DISTINCT and carry no pixels: transport,
 *     decrypt, protected, failed (the host crashed, hung or was refused), none (not a decodable MP4). MSGR-11.275-DESKTOP: frame()
 *     also checks allowed() itself and answers `protected` with no pixels, a stop reaches the host even for an expired ref (it is
 *     still refused), and a superseded read's digest walk is abortable.
 *   - reply(storyRef, text) / react(storyRef, emoji) (MSGR-23.7-DESKTOP): the opaque story ref is resolved as for media() (an unknown or
 *     expired ref is refused whole), then handed to story-reply.ts; the answer is a send state word. view() also answers `replyName`
 *     (the reply field's placeholder, "Reply to <first word of the author's name>…", built here) and `canReply` (the author has a direct
 *     chat or an offered contact and is not blocked), so the renderer holds no name or rule.
 *   - openLink(storyRef): the story's stored https link re-checked by links.ts allowedLinkUrl(), then the injected opener
 *     (main.ts: shell.openExternal, the MSGR-14.15-DESKTOP path), at most one open per storyLinkIntervalMs on the monotonic clock.
 * A ref that names no row or no unexpired story throws (the boundary refuses the whole call).
 */
export const storyBarMs = 5000, storyLinkIntervalMs = 1000;
export type StoryKind = 'text' | 'photo' | 'video';
export type StoryMediaState = 'ready' | 'video' | 'transport' | 'decrypt' | 'protected' | 'failed' | 'none';
export type StoryRowView = Readonly<{ name: string; count: number; start: number }>;
export type StoryShown = Readonly<{ storyRef: string; kind: StoryKind; body: string; background: string; font: string; caption: string; subtitle: string;
  position: number; total: number; duration: number; hasLink: boolean; viewed: boolean; chatRef: string; replyName: string; canReply: boolean }>;
export type StoryMedia = Readonly<{ state: StoryMediaState; view: MediaThumb | null }>;
export type StoryVideoAnswer = Readonly<{ state: StoryMediaState; duration: number; width: number; height: number }>;
export type StoryPlayback = Readonly<{ done: boolean; paused: boolean; muted: boolean }>;
export interface StoryViewerPorts {
  stories(): Stories | null;
  now(): number;
  /** chats.ts's listed rows with their peer aci / groupId (main.ts: chats.members()); absent or throwing = no "Go to chat". */
  members?(): readonly ChatMember[];
  /** The sealed bytes of one story attachment (main.ts: attachment-ports.ts downloadUrl + signedTransfer get); throws on any transport failure. */
  download(attachmentId: string, sealedSize: number, signal?: AbortSignal): Promise<Uint8Array>;
  media: Pick<MediaDecoder, 'view'>;
  /** The private video playback host (main.ts: story-video-electron.ts). REQUIRED, so a video can never silently do nothing. */
  video: Pick<StoryVideo, 'load' | 'frame' | 'control' | 'stop'>;
  /** Whether media may be revealed now (main.ts: media-protection.ts revealAllowed(), the ONE implementation). */
  allowed(): boolean;
  /** The OS default browser (main.ts: shell.openExternal). */
  open(url: string): Promise<void>;
  /** A monotonic clock in ms (main.ts: performance.now()). */
  monotonic(): number;
  /** MSGR-23.7-DESKTOP story-reply.ts (main.ts composes it over messages.ts's lane); absent / null = replies are `unavailable`. */
  replies?: () => StoryReplies | null;
}
export interface StoryViewer {
  open(rowRef: string): StoryRowView | null;
  view(rowRef: string, index: number): StoryShown | null;
  markViewed(storyRef: string): Promise<boolean>;
  media(storyRef: string): Promise<StoryMedia>;
  video(storyRef: string): Promise<StoryVideoAnswer>;
  frame(storyRef: string, after: number): StoryVideoFrame;
  playback(storyRef: string, action: StoryVideoAction | 'stop'): Promise<StoryPlayback>;
  openLink(storyRef: string): Promise<boolean>;
  reply(storyRef: string, text: string): Promise<SendState>;
  react(storyRef: string, emoji: string): Promise<SendState>;
}
const refused = () => new Error('story refused');
/** The frame answer while media may not be revealed: the shape story-video.ts gives its own `protected` state, no pixels. */
const protectedFrame: StoryVideoFrame = Object.freeze({ state: 'protected', seq: 0, position: 0, width: 0, height: 0, rgba: new Uint8Array(0) });
const media = (state: StoryMediaState, view: MediaThumb | null = null): StoryMedia => Object.freeze({ state, view });
const pointer = (e: StoredStory): AttachmentFile | null => (e.attachment ? decodeFile(e.attachment) : null);
export const storyKind = (e: StoredStory): StoryKind => (e.text ? 'text' : pointer(e)?.contentType.toLowerCase().startsWith('video/') ? 'video' : 'photo');
/** A video's bar runs over its pointer duration (ms) when the producer sent a usable one, else storyBarMs. */
export function storyDuration(e: StoredStory): number {
  const d = storyKind(e) === 'video' ? pointer(e)?.duration : null;
  return typeof d === 'number' && Number.isSafeInteger(d) && d >= 1 && d <= maxStoryDurationMs ? d : storyBarMs;
}

export function createStoryViewer(ports: StoryViewerPorts): StoryViewer {
  const key = randomBytes(32);
  const storyRef = (e: StoredStory) => createHmac('sha256', key).update(`${e.authorAci}\0${e.timestamp}`, 'utf8').digest('hex').slice(0, 32);
  const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
  // `latest` numbers every media ask: only the newest one is read (latest-wins, below).
  // `inflight` aborts the download of the read in flight once a newer ask supersedes it.
  let last = Number.NEGATIVE_INFINITY, tail: Promise<unknown> = Promise.resolve(), latest = 0, inflight: AbortController | null = null;
  const resolve = (ref: string): { stories: Stories; story: StoredStory } => {
    const stories = ports.stories();
    if (!isRef(ref) || !stories || !stories.enabled()) throw refused();
    const now = ports.now(), story = (stories.stored() ?? []).find((e) => e.expiresAt > now && storyRef(e) === ref);
    if (!story) throw refused();
    return { stories, story };
  };
  // MSGR-11.276-DESKTOP nit 2: view() reads members() ONCE (a throw or an absent port = undefined) and hands the list to chatRef, replyName and canReply.
  const chatRef = (e: StoredStory, members: readonly ChatMember[] | undefined) =>
    members?.find((c) => (e.groupId !== null ? c.groupId === e.groupId : c.row.kind === 'direct' && c.aci === e.authorAci))?.row.ref ?? '';
  /** The reply field's placeholder: the author's first name (their direct chat's title, else the row's name). */
  const replyName = (e: StoredStory, rowName: string, members: readonly ChatMember[] | undefined) => {
    const title = members?.find((c) => c.row.kind === 'direct' && c.aci === e.authorAci)?.row.title || rowName;
    return `Reply to ${Array.from((title.trim().split(/\s+/)[0] ?? '') || 'Unknown').slice(0, 32).join('')}…`;
  };
  /** The attachment's plaintext, or the failure state word: downloaded by the port (abortable), digest verified BEFORE decryption, opened in memory. */
  const fetchPlain = async (file: AttachmentFile, mine: number): Promise<Buffer | StoryMediaState> => {
    let sealed: Uint8Array;
    const ac = new AbortController();
    inflight = ac;
    try {
      try { sealed = await ports.download(file.attachmentId, sealedLength(file.size), ac.signal); } catch { return mine !== latest ? 'none' : 'transport'; }
      // Superseded while downloading (the viewer moved on; a newer ask aborted the download): never decrypted or decoded.
      if (mine !== latest) return 'none';
      // The digest is checked BEFORE any decryption; a mismatch never reaches the opener.
      // MSGR-11.275 nit 2: the digest walk takes the abort signal too, so a superseded ask stops at its next 1 MiB slice and answers `none`
      // (a current mismatch is still `decrypt`).
      try { if (!(await sealedDigest(sealed, ac.signal)).equals(file.digest)) return 'decrypt'; } catch { return mine !== latest ? 'none' : 'decrypt'; }
      // Opened chunk by chunk with an event-loop turn after each (a video may be up to the 100 MiB cap), abortable by a newer ask.
      try { return await openChunkedYielding(file.key, file.nonce, sealed, ac.signal); } catch { return mine !== latest ? 'none' : 'decrypt'; }
    } finally { if (inflight === ac) inflight = null; }
  };
  const answer = (state: StoryMediaState, duration = 0, width = 0, height = 0): StoryVideoAnswer => Object.freeze({ state, duration, width, height });
  /** A video story: protection before the fetch and after the decrypt, then its plaintext goes ONLY to the private playback host. */
  const readVideo = async (story: StoredStory, mine: number): Promise<StoryVideoAnswer> => {
    const file = pointer(story);
    if (!file || storyKind(story) !== 'video') return answer('none');
    if (!ports.allowed()) return answer('protected');
    if (!fitsCap(file.size)) return answer('none');
    const plain = await fetchPlain(file, mine);
    if (typeof plain === 'string') return answer(plain);
    try {
      if (plain.length < 12 || plain.toString('latin1', 4, 8) !== 'ftyp') return answer('none');
      if (!ports.allowed()) return answer('protected');
      if (mine !== latest) return answer('none');
      const r = await ports.video.load(storyRef(story), plain);
      if (r.state === 'decode') return answer('none');
      if (!ports.allowed() || (r.state === 'ready' && mine !== latest)) { ports.video.stop(); return answer(ports.allowed() ? 'none' : 'protected'); }
      return r.state === 'ready' ? answer('ready', r.duration, r.width, r.height) : answer('failed');
    } finally { plain.fill(0); }
  };
  const read = async (story: StoredStory, mine: number): Promise<StoryMedia> => {
    const file = pointer(story);
    if (!file) return media('none');
    if (storyKind(story) === 'video') return media('video');
    if (!ports.allowed()) return media('protected');
    if (file.size > maxImageBytes) return media('none');
    const plain = await fetchPlain(file, mine);
    if (typeof plain === 'string') return media(plain);
    try {
      const kind = imageKind(plain.subarray(0, kindPrefix));
      if (kind !== 'jpeg' && kind !== 'png' && kind !== 'gif') return media('none');
      let v: Awaited<ReturnType<MediaDecoder['view']>>;
      try { v = await ports.media.view(plain); } catch { return media('failed'); }
      if (!v.ok || !v.view) return media('none');
      if (!ports.allowed()) { v.view.rgba.fill(0); return media('protected'); }
      return media('ready', v.view);
    } finally { plain.fill(0); }
  };
  return Object.freeze({
    open: (rowRef: string) => {
      const row = isRef(rowRef) ? ports.stories()?.row(rowRef) ?? null : null;
      if (!row) return null;
      const start = row.stories.findIndex((e) => !e.viewed);
      return Object.freeze({ name: row.name, count: row.stories.length, start: start < 0 ? 0 : start });
    },
    view: (rowRef: string, index: number) => {
      const row = isRef(rowRef) ? ports.stories()?.row(rowRef) ?? null : null;
      const e = row && Number.isSafeInteger(index) && index >= 0 ? row.stories[index] : undefined;
      if (!row || !e) return null;
      let members: readonly ChatMember[] | undefined;
      try { members = ports.members?.(); } catch { members = undefined; } // MSGR-11.276-DESKTOP nit 2 (the overview() contact fallback in canReply is DECLINED, see story-reply.ts)
      const kind = storyKind(e), total = row.stories.length;
      return Object.freeze({ storyRef: storyRef(e), kind, body: e.text?.body ?? '', background: e.text?.background ?? '',
        font: e.text?.font ?? '', caption: e.caption ?? '', subtitle: `${storyAge(ports.now() - Math.min(e.timestamp, e.receivedAt))} · ${index + 1} of ${total}`,
        position: index + 1, total, duration: storyDuration(e), hasLink: e.link !== null && allowedLinkUrl(e.link) !== null, viewed: e.viewed, chatRef: chatRef(e, members),
        replyName: replyName(e, row.name, members), canReply: ports.replies?.()?.canReply(e, members) === true });
    },
    markViewed: async (ref: string) => { const { stories, story } = resolve(ref); return story.viewed ? true : stories.markViewed(story.authorAci, story.timestamp); },
    media: (ref: string) => {
      const { story } = resolve(ref);
      // Latest-wins: the renderer asks for every photo it shows and auto-advances, so an ask queued behind the one in flight
      // that a newer ask has superseded answers `none` without any I/O (the renderer already drops a stale answer).
      const mine = ++latest;
      inflight?.abort(); // the superseded download in flight stops now, so this ask runs as soon as the queue settles
      ports.video.stop(); // a newer ask never leaves the previous story's video playing
      const run = tail.then(() => (mine !== latest ? media('none') : read(story, mine)));
      tail = run.catch(() => undefined);
      return run;
    },
    reply: async (ref: string, text: string): Promise<SendState> => {
      const { story } = resolve(ref), replies = ports.replies?.() ?? null;
      return replies ? replies.reply(story, text) : 'unavailable';
    },
    react: async (ref: string, emoji: string): Promise<SendState> => {
      const { story } = resolve(ref), replies = ports.replies?.() ?? null;
      return replies ? replies.react(story, emoji) : 'unavailable';
    },
    // The same single flight and latest-wins tail as media(): a queued superseded ask makes no download, an in-flight one is aborted.
    video: (ref: string) => {
      const { story } = resolve(ref);
      const mine = ++latest;
      inflight?.abort();
      ports.video.stop(); // one host at a time: the previous video's audio ends before this one loads
      const run = tail.then(() => (mine !== latest ? answer('none') : readVideo(story, mine)));
      tail = run.catch(() => undefined);
      return run;
    },
    // MSGR-11.275 nit 1: like video() and media(), a frame is answered only while media may be revealed, whatever path forgot protectVoice.
    frame: (ref: string, after: number) => {
      const { story } = resolve(ref);
      return ports.allowed() ? ports.video.frame(storyRef(story), after) : protectedFrame;
    },
    playback: async (ref: string, action: StoryVideoAction | 'stop'): Promise<StoryPlayback> => {
      // MSGR-11.275 nit 5: a stop ends the host BEFORE the ref is resolved, so the stop the renderer sends after a rejected frame (an expired
      // story, the nit's own example) still ends the audio. It only ever stops playback (the safe direction); an unknown, expired or
      // disabled ref is still refused whole, and the dispatcher has already checked the 32-hex shape.
      if (action === 'stop') {
        ++latest; inflight?.abort(); ports.video.stop();
        resolve(ref);
        return Object.freeze({ done: true, paused: true, muted: false });
      }
      const { story } = resolve(ref);
      try { return Object.freeze({ done: true, ...(await ports.video.control(storyRef(story), action)) }); } catch { return Object.freeze({ done: false, paused: false, muted: false }); }
    },
    openLink: async (ref: string) => {
      const { story } = resolve(ref);
      const url = story.link === null ? null : allowedLinkUrl(story.link);
      if (url === null) throw refused();
      const at = ports.monotonic();
      if (at - last < storyLinkIntervalMs) return false;
      last = at;
      try { await ports.open(url); return true; } catch { return false; }
    },
  });
}
