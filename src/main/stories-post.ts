import { createHash } from 'node:crypto';
import type { StoryMediaInput, StoryUpload } from './attachments.js';
import type { ChatMember } from './chats.js';
import type { SendAnswer } from './delivery-codec.js';
import type { StoryLane } from './messages-api.js';
import { encodeStory, encodeStoryMedia, httpsUrl, maxStoryBodyLength, maxStoryCaptionLength, storyBackgrounds, storyFonts, type StoryText } from './messages-codec.js';
import { settledWithin } from './messages-group.js';
import { customListAudience, myStoryAudience, type StoriesStore } from './stories.js';
import { storyBackgroundNames, storyListRef } from './stories-security.js';
import type { StoryMedia, StoryMediaStage } from './story-media.js';
import type { StoryLists } from './story-lists.js';

/**
 * Posting a text story to "My story" or to a custom list from this computer (MSGR-23.20-DESKTOP, MSGR-23.22-DESKTOP), main process
 * only; the ONE audience-resolution and fan-out path later story pieces extend. post():
 *   - re-validates the whole input (never trusting the renderer or the dispatcher alone): audience exactly 'my-story' or a 32-hex
 *     per-launch list ref (stories.customList), a non-blank body of at most maxStoryBodyLength, a background WORD
 *     (stories-security.ts storyBackgroundNames, mapped here to the producer's wire hex), a font of the producer's set, link '' or
 *     https (encodeStory's rules); anything else is `refused` with nothing sent.
 *   - the audience is stories.ts myStoryAudience() for My story: every aci with an accepted, unblocked direct conversation
 *     (acceptedDirect, the SAME rule a received story is admitted by), never this account's own. A list ref is resolved by
 *     story-lists.ts resolve() (null = an unknown or stale ref, `refused`; an unreadable record or an absent lists port =
 *     `unavailable`, never a silent `posted`) and its saved acis are re-filtered NOW by stories.ts customListAudience(), the same rule,
 *     so a member since blocked or pending is not reached. An unreadable store is `unavailable`.
 *   - ONE document encoded once (messages-codec.ts encodeStory, the producer's field order) at max(now, last + 1); per
 *     recipient: messages.ts storyLane() seal (every known device, envelope type `story`), then delivery.ts sendNow (ephemeral,
 *     never the outbox). A 409/410 answer is corrected as a message's (storyLane correct, messages-policy.ts
 *     correctDirectDevices), then re-sealed and re-sent, at most maxStoryCorrections times; any other answer, no socket (sendNow
 *     null), a send not answered within storySendDeadlineMs on the injected timer (a stalled socket) or a seal that cannot be made
 *     fails that recipient. Recipients are reached storyConcurrency at a time, so one slow recipient never serializes the rest.
 *   - every recipient reached = `posted` (none to reach = `posted` with no request). Otherwise `failed`, and ONE in-memory pending
 *     post is kept (bound to the store, keyed by a sha-256 of the content AND its audience: 'my-story' or the list's stored id): an
 *     identical retry to the same audience reuses its timestamp and sends only to recipients not yet reached (receivers already drop
 *     a duplicate (authorAci, timestamp)), so a retry never posts twice; other content, or the same content to another audience, is a
 *     new post with a new timestamp and replaces it. Posts run one at a time. The document bytes are zeroed after use. Nothing logs.
 *     The document, the lane seal, the 409/410 correction and the deadline are the same for every audience.
 * MSGR-23.21-DESKTOP postMedia(): ONE photo or video story, through the SAME audience resolution and fan-out. The input is re-validated whole
 * (storyMediaInput: a 32-hex media ref of the picker's held media, a caption of at most maxStoryCaptionLength UTF-16 units (blank = omitted),
 * the audience rule; else `refused`). A media ref the picker no longer holds (discarded, replaced, wiped) is `refused`; an absent media or
 * upload port, or an unreadable store, is `unavailable`, never a silent `posted`. No recipient = `posted` with nothing uploaded. Otherwise
 * the media is uploaded ONCE through the MSGR-14.10 path (attachments.ts uploadStory; its pointer is cached on the held media, so a retry
 * of the same media never uploads again) and the ONE document (messages-codec.ts encodeStoryMedia) carries that same pointer to every
 * recipient device, each as envelope type `story`, a 409/410 corrected as for messages. A failed upload is `failed` with nothing sent. The
 * pending key is ['media', the held media's content digest, caption, audience], so an identical retry reuses the timestamp and reaches only
 * the unreached; once every recipient was reached the held media is discarded. No send leaves a log, a name, a caption or a key.
 * Named gaps: the posted story is not stored or listed here and is not synced to this account's other devices.
 */
export const maxStoryCorrections = 2;
/** One story send's own deadline (as messages-api.ts typingSendDeadlineMs): past it the send counts as failed, the post moves on. */
export const storySendDeadlineMs = 10_000;
/** At most this many recipients are being reached at once (seals still run one at a time on the messages lane). */
export const storyConcurrency = 8;
/** Every story send's sendNow id starts with this, never messages.ts's `message-`, so no message answered() hook acts on it. */
export const storyIdPrefix = 'story-';
export type StoryPostInput = Readonly<{ text: string; background: string; font: string; link: string; audience: string }>;
export type StoryMediaPostInput = Readonly<{ media: string; caption: string; audience: string }>;
export type StoryPostState = 'posted' | 'failed' | 'refused' | 'unavailable';
export interface StoryPosterPorts {
  /** The open device store while linked, else null. */
  store(): StoriesStore | null;
  /** This linked account's aci, else null. */
  ownAci(): string | null;
  now(): number;
  /** messages.ts storyLane() of the current message path, else null. */
  lane(): StoryLane | null;
  /** chats.ts members(): the listed chats, including local starts. */
  members(): readonly ChatMember[];
  /** Runs `fn` once after `ms` (main.ts: an unref'd setTimeout); returns its cancel. Bounds every send (storySendDeadlineMs). */
  timer(fn: () => void, ms: number): () => void;
  /** MSGR-23.22-DESKTOP: the custom lists (story-lists.ts), or null. REQUIRED, so main.ts cannot forget it; an absent / null one answers `unavailable` for a list audience. */
  lists(): StoryLists | null;
  /** MSGR-23.21-DESKTOP: the picker's held media (story-media.ts), or null. REQUIRED, so main.ts cannot forget it; null answers a media post `unavailable`. */
  media(): Pick<StoryMedia, 'take' | 'remember' | 'discard'> | null;
  /** MSGR-23.21-DESKTOP: attachments.ts uploadStory over the live attachments service. REQUIRED; an upload is never sent from here by any other path. */
  upload(media: StoryMediaInput, signal?: AbortSignal): Promise<StoryUpload>;
}
export interface StoryPoster { post(input: StoryPostInput): Promise<StoryPostState>; postMedia(input: StoryMediaPostInput): Promise<StoryPostState> }

/** The renderer's input as encodeStory will take it plus its audience ('my-story' or a list ref), or null (refused whole). */
export function storyInput(input: unknown): { text: StoryText; link: string | null; audience: string } | null {
  if (typeof input !== 'object' || input === null) return null;
  const { text, background, font, link, audience } = input as Record<string, unknown>;
  const hex = storyBackgrounds[(storyBackgroundNames as readonly unknown[]).indexOf(background)];
  if (typeof text !== 'string' || text.trim() === '' || text.length > maxStoryBodyLength || typeof audience !== 'string' || !(audience === 'my-story' || storyListRef.test(audience))
    || hex === undefined || !(storyFonts as readonly unknown[]).includes(font)
    || typeof link !== 'string' || (link !== '' && !httpsUrl(link))) return null;
  return { text: { body: text, background: hex, font: font as StoryText['font'] }, link: link === '' ? null : link, audience };
}
/** MSGR-23.21-DESKTOP: a media post's input re-validated whole: the 32-hex ref, a caption of at most 200 units (blank = none) and the audience; else null. */
export function storyMediaInput(input: unknown): { media: string; caption: string | null; audience: string } | null {
  if (typeof input !== 'object' || input === null) return null;
  const { media, caption, audience } = input as Record<string, unknown>;
  if (typeof media !== 'string' || !storyListRef.test(media) || typeof caption !== 'string' || caption.length > maxStoryCaptionLength
    || typeof audience !== 'string' || !(audience === 'my-story' || storyListRef.test(audience))) return null;
  return { media, caption: caption.trim() === '' ? null : caption, audience };
}

export function createStoryPoster(ports: StoryPosterPorts): StoryPoster {
  let last = 0, queue: Promise<unknown> = Promise.resolve();
  let pending: { store: StoriesStore; key: string; timestamp: number; reached: Set<string> } | null = null;
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  /** One recipient: seal, send, and on a 409/410 correct then re-seal and re-send (bounded). True once the relay answered 200. */
  async function reach(lane: StoryLane, aci: string, timestamp: number, doc: Buffer): Promise<boolean> {
    for (let round = 0; round <= maxStoryCorrections; round++) {
      const sealed = await lane.seal(aci, doc);
      if (!sealed) return false;
      const sending = lane.send({ id: `${storyIdPrefix}${timestamp}-${aci}`, destinationAci: aci, timestamp, messages: sealed.messages }).catch(() => null);
      const answer: SendAnswer | null = await settledWithin(sending, storySendDeadlineMs, ports.timer, null);
      if (answer?.kind === 'sent') return true;
      if ((answer?.kind !== 'mismatched-devices' && answer?.kind !== 'stale-devices') || !(await lane.correct(aci, answer))) return false;
    }
    return false;
  }
  /** The recipients of `audience` ('my-story' or a list ref) and the pending key's audience part, or why not (never a silent `posted`). */
  function resolveAudience(store: StoriesStore, own: string, audience: string): { acis: string[]; key: string } | 'refused' | 'unavailable' {
    if (audience === 'my-story') {
      try { return { acis: myStoryAudience(store, own, () => ports.members()), key: 'my-story' }; } catch { return 'unavailable'; }
    }
    // A list ref: unknown / stale = refused, an unreadable record (or no lists service) = unavailable, never a silent `posted`.
    const lists = ports.lists?.() ?? null;
    if (!lists) return 'unavailable';
    let list: ReturnType<StoryLists['resolve']>;
    try { list = lists.resolve(audience); } catch { return 'unavailable'; }
    if (!list) return 'refused';
    try { return { acis: customListAudience(store, own, () => ports.members(), list.members), key: `list:${list.id}` }; } catch { return 'unavailable'; }
  }
  /** The ONE pending post of `key` on `store` (a new timestamp for new content, the same one for an identical retry). */
  function pendingPost(store: StoriesStore, key: string) {
    if (pending?.store !== store || pending.key !== key) pending = { store, key, timestamp: Math.max(ports.now(), last + 1), reached: new Set() };
    last = Math.max(last, pending.timestamp);
    return pending;
  }
  /** Sends `doc` (zeroed after) to every recipient not yet reached: `posted` once all were, else `failed` with the pending post kept for the retry. */
  async function fanOut(lane: StoryLane, post: NonNullable<typeof pending>, audience: readonly string[], doc: Buffer): Promise<StoryPostState> {
    try {
      const unreached = audience.filter((aci) => !post.reached.has(aci));
      for (let i = 0; i < unreached.length; i += storyConcurrency) {
        await Promise.all(unreached.slice(i, i + storyConcurrency).map(async (aci) => { if (await reach(lane, aci, post.timestamp, doc)) post.reached.add(aci); }));
      }
    } finally { doc.fill(0); }
    if (audience.some((aci) => !post.reached.has(aci))) return 'failed';
    if (pending === post) pending = null;
    return 'posted';
  }
  return Object.freeze({
    post: (input: StoryPostInput) => serial(async (): Promise<StoryPostState> => {
      const story = storyInput(input);
      if (!story) return 'refused';
      const store = ports.store(), own = ports.ownAci(), lane = ports.lane();
      if (!store || !own || !lane) return 'unavailable';
      const resolved = resolveAudience(store, own, story.audience);
      if (typeof resolved === 'string') return resolved;
      const post = pendingPost(store, createHash('sha256').update(JSON.stringify([story.text.body, story.text.background, story.text.font, story.link, resolved.key])).digest('hex'));
      return fanOut(lane, post, resolved.acis, encodeStory(post.timestamp, story.text, { link: story.link }));
    }),
    postMedia: (input: StoryMediaPostInput) => serial(async (): Promise<StoryPostState> => {
      const m = storyMediaInput(input);
      if (!m) return 'refused';
      const store = ports.store(), own = ports.ownAci(), lane = ports.lane(), media = ports.media?.() ?? null, upload = ports.upload;
      if (!store || !own || !lane || !media || typeof upload !== 'function') return 'unavailable';
      const stage: StoryMediaStage | null = media.take(m.media);
      if (!stage) return 'refused';
      const resolved = resolveAudience(store, own, m.audience);
      if (typeof resolved === 'string') return resolved;
      if (resolved.acis.length === 0) { media.discard(m.media); return 'posted'; }
      let file = stage.file;
      if (!file) {
        // ONE upload per held media: a failed one sends nothing, and the retry uploads again (nothing was cached).
        let uploaded: StoryUpload;
        try { uploaded = await upload({ bytes: stage.bytes, contentType: stage.contentType, durationMs: stage.durationMs, width: stage.width, height: stage.height }); } catch { return 'failed'; }
        if (uploaded.state !== 'uploaded') return uploaded.state === 'refused' ? 'refused' : uploaded.state === 'unavailable' ? 'unavailable' : 'failed';
        // The media may have been discarded or replaced while it uploaded: its pointer is then unreferenced, never sent.
        if (!media.remember(m.media, uploaded.file)) { uploaded.file.key.fill(0); uploaded.file.nonce.fill(0); return 'refused'; }
        file = uploaded.file;
      }
      const post = pendingPost(store, createHash('sha256').update(JSON.stringify(['media', stage.digest, m.caption ?? '', resolved.key])).digest('hex'));
      const result = await fanOut(lane, post, resolved.acis, encodeStoryMedia(post.timestamp, file, { caption: m.caption }));
      if (result === 'posted') media.discard(m.media);
      return result;
    }),
  });
}
