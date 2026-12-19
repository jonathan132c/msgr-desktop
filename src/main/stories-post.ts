import { createHash } from 'node:crypto';
import type { Attachments } from './attachments.js';
import type { ChatMember } from './chats.js';
import type { SendAnswer } from './delivery-codec.js';
import type { StoryLane } from './messages-api.js';
import { encodeMediaStory, encodeStory, httpsUrl, maxStoryBodyLength, maxStoryCaptionLength, storyBackgrounds, storyFonts, type StoryText } from './messages-codec.js';
import { settledWithin } from './messages-group.js';
import { customListAudience, myStoryAudience, storiesEnabled, type StoriesStore } from './stories.js';
import { storyAudienceOk, storyBackgroundNames, storyGroupRef } from './stories-security.js';
import type { StoryGroups } from './story-groups.js';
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
 *     fails that recipient. At most storyConcurrency recipients are in flight; a slot freed by one recipient takes the next at once, so one
 *     stalled recipient never holds back the rest (MSGR-11.240-DESKTOP nit 1).
 *   - every recipient reached = `posted` (none to reach = `posted` with no request). Otherwise `failed`, and ONE in-memory pending
 *     post is kept (bound to the store, keyed by a sha-256 of the content AND its audience: 'my-story' or the list's stored id): an
 *     identical retry to the same audience reuses its timestamp and sends only to recipients not yet reached (receivers already drop
 *     a duplicate (authorAci, timestamp)), so a retry never posts twice; other content, or the same content to another audience, is a
 *     new post with a new timestamp and replaces it. Posts run one at a time. The document bytes are zeroed after use. Nothing logs.
 *     The document, the lane seal, the 409/410 correction and the deadline are the same for every audience.
 * Media posts retain a protected local copy and share the same audience rules, except a group (below).
 * MSGR-23.21-DESKTOP: postMedia({ref, audience, caption}) re-validates the whole input (a trimmed caption of at most maxStoryCaptionLength,
 * an audience of My story or a list ref, never a group) and posts ONLY a ref the story pick made (the REQUIRED `media.owns`, story-media-pick.ts:
 * the OS dialog and the 30 s rule ran in main), else `refused` with no upload. The upload happens once per pick: a retry of the same ref,
 * caption and audience reuses the timestamp and sends only to the unreached; the same ref with another caption or audience is a NEW story
 * (new timestamp, nobody reached) over the SAME upload. The document is encodeMediaStory (the producer's field order, no file name); a 409/410 is
 * corrected exactly as a text story's. The own copy keeps the caption.
 * MSGR-23.19-DESKTOP: a TEXT post to My story or a list is kept as an own story too, once every recipient is reached (the optional
 * `media.saveText`, story-media.ts; a group story is not kept, as a group media story is not posted). The relay already delivered,
 * so a copy that cannot be kept (false or a throw) stays `posted`.
 * MSGR-23.10-DESKTOP: the audience may also be a 'group-' + 32-hex ref, resolved by the REQUIRED `groups` port (story-groups.ts resolve:
 * unknown / stale / no longer offered = `refused`, a throw / null port = `unavailable`). A group is ONE recipient: the document names
 * the group (encodeStory groupId, last key), storyLane sealGroup seals it ONCE (sender-key hand-offs 1:1, one groupSeal), ONE group
 * send (sendNow group: true, every item `story`) goes out, a 409/410 is corrected through correctGroup and re-sealed (the same
 * maxStoryCorrections and storySendDeadlineMs), and the per-aci loop never runs. The pending-retry key adds `group:<id>`; `reached`
 * holds the group id. postMedia with a group audience is `refused` before any upload (a photo / video story to a group is a named gap).
 */
export const maxStoryCorrections = 2;
/** One story send's own deadline (as messages-api.ts typingSendDeadlineMs): past it the send counts as failed, the post moves on. */
export const storySendDeadlineMs = 10_000;
/** At most this many recipients are in flight at once, a freed slot taking the next recipient at once (seals still run one at a time on the messages lane). */
export const storyConcurrency = 8;
/** Every story send's sendNow id starts with this, never messages.ts's `message-`, so no message answered() hook acts on it. */
export const storyIdPrefix = 'story-';
export type StoryPostInput = Readonly<{ text: string; background: string; font: string; link: string; audience: string }>;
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
  /** MSGR-23.10-DESKTOP: the group audiences (story-groups.ts), or null. REQUIRED, so main.ts cannot forget it; an absent / null one answers `unavailable` for a group audience. */
  groups(): StoryGroups | null;
  media?: {
    upload(ref: string): Promise<MediaUpload | null>;
    /** MSGR-23.21-DESKTOP: whether `ref` is the story pick the main process itself made (story-media-pick.ts owns); anything else is `refused`, never uploaded. REQUIRED within `media`. */
    owns(ref: string): boolean;
    /** MSGR-23.21-DESKTOP: the post landed, so the pick is spent (story-media-pick.ts release). Optional. */
    release?(ref: string): void;
    save(store: StoriesStore, author: string, timestamp: number, upload: MediaUpload, caption?: string | null): Promise<boolean>;
    /** MSGR-23.19-DESKTOP: keeps a posted text story as an own story (story-media.ts saveText); false = not kept. Optional like `media`. */
    saveText?(store: StoriesStore, author: string, timestamp: number, text: StoryText, link: string | null): Promise<boolean>;
  };
}
type MediaUpload = NonNullable<Awaited<ReturnType<Attachments['storyUpload']>>>;
export interface StoryPoster {
  post(input: StoryPostInput): Promise<StoryPostState>;
  postMedia(input: { ref: string; audience: string; caption: string }): Promise<StoryPostState>;
  clear(): Promise<void>;
  /** MSGR-11.279-DESKTOP nit 2: the pick `ref` was released (Discard, a newer pick, unlink): zeroes the held upload of that ref, queued behind any running post. */
  forgetMedia(ref: string): Promise<void>;
}

/** The renderer's input as encodeStory will take it plus its audience ('my-story' or a list ref), or null (refused whole). */
export function storyInput(input: unknown): { text: StoryText; link: string | null; audience: string } | null {
  if (typeof input !== 'object' || input === null) return null;
  const { text, background, font, link, audience } = input as Record<string, unknown>;
  const hex = storyBackgrounds[(storyBackgroundNames as readonly unknown[]).indexOf(background)];
  if (typeof text !== 'string' || text.trim() === '' || text.length > maxStoryBodyLength || !storyAudienceOk(audience)
    || hex === undefined || !(storyFonts as readonly unknown[]).includes(font)
    || typeof link !== 'string' || (link !== '' && !httpsUrl(link))) return null;
  return { text: { body: text, background: hex, font: font as StoryText['font'] }, link: link === '' ? null : link, audience };
}

export function createStoryPoster(ports: StoryPosterPorts): StoryPoster {
  let last = 0, queue: Promise<unknown> = Promise.resolve();
  let pending: { store: StoriesStore; key: string; timestamp: number; reached: Set<string> } | null = null;
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  /** One recipient: seal, send, and on a 409/410 correct then re-seal and re-send (bounded). True once the relay answered 200. */
  async function reach(lane: StoryLane, aci: string, timestamp: number, doc: Buffer, groupId?: string): Promise<boolean> {
    // MSGR-23.10-DESKTOP: with a groupId the one "recipient" is the group: sealGroup, ONE group send, correctGroup (never a per-aci loop).
    const to = groupId ?? aci;
    for (let round = 0; round <= maxStoryCorrections; round++) {
      const sealed = groupId ? await lane.sealGroup(groupId, doc, timestamp) : await lane.seal(aci, doc);
      if (!sealed) return false;
      const sending = lane.send({ id: `${storyIdPrefix}${timestamp}-${to}`, destinationAci: to, timestamp, messages: sealed.messages, ...(groupId ? { group: true as const } : {}) }).catch(() => null);
      const answer: SendAnswer | null = await settledWithin(sending, storySendDeadlineMs, ports.timer, null);
      if (answer?.kind === 'sent') return true;
      if ((answer?.kind !== 'mismatched-devices' && answer?.kind !== 'stale-devices') || !(await (groupId ? lane.correctGroup(groupId, answer) : lane.correct(aci, answer)))) return false;
    }
    return false;
  }
  function audienceFor(store: StoriesStore, own: string, audienceRef: string): { audience: string[]; audienceKey: string; groupId?: string } | 'refused' | 'unavailable' {
    let audience: string[], audienceKey = 'my-story';
    if (storyGroupRef.test(audienceRef)) {
      // MSGR-23.10-DESKTOP: a group ref: unknown / stale / no longer offered = refused, an unreadable state (or no groups service) = unavailable.
      const groups = ports.groups?.() ?? null;
      if (!groups) return 'unavailable';
      let group: ReturnType<StoryGroups['resolve']>;
      try { group = groups.resolve(audienceRef); } catch { return 'unavailable'; }
      return group ? { audience: [group.groupId], audienceKey: `group:${group.groupId}`, groupId: group.groupId } : 'refused';
    }
    if (audienceRef === 'my-story') {
      try { audience = myStoryAudience(store, own, () => ports.members()); } catch { return 'unavailable'; }
    } else {
      // A list ref: unknown / stale = refused, an unreadable record (or no lists service) = unavailable, never a silent `posted`.
      const lists = ports.lists?.() ?? null;
      if (!lists) return 'unavailable';
      let list: ReturnType<StoryLists['resolve']>;
      try { list = lists.resolve(audienceRef); } catch { return 'unavailable'; }
      if (!list) return 'refused';
      try { audience = customListAudience(store, own, () => ports.members(), list.members); } catch { return 'unavailable'; }
      audienceKey = `list:${list.id}`;
    }
    return { audience, audienceKey };
  }
  let mediaPending: { store: StoriesStore; ref: string; audienceKey: string; caption: string; timestamp: number; upload: MediaUpload; reached: Set<string> } | null = null;
  function clearMedia() {
    mediaPending?.upload.file.key.fill(0);
    mediaPending?.upload.sealed.fill(0);
    mediaPending = null;
  }
  return Object.freeze({
    post: (input: StoryPostInput) => serial(async (): Promise<StoryPostState> => {
      const story = storyInput(input);
      if (!story) return 'refused';
      const store = ports.store(), own = ports.ownAci(), lane = ports.lane();
      if (!store || !own || !lane) return 'unavailable';
      const target = audienceFor(store, own, story.audience);
      if (typeof target === 'string') return target;
      const { audience, audienceKey, groupId } = target;
      const key = createHash('sha256').update(JSON.stringify([story.text.body, story.text.background, story.text.font, story.link, audienceKey])).digest('hex');
      if (pending?.store !== store || pending.key !== key) {
        const timestamp = Math.max(ports.now(), last + 1);
        pending = { store, key, timestamp, reached: new Set() };
      }
      const post = pending;
      last = Math.max(last, post.timestamp);
      // A group story's document names its group (encodeStory writes the id last); a stored id that is no lowercase uuid is refused, never encoded.
      let doc: Buffer;
      try { doc = encodeStory(post.timestamp, story.text, { link: story.link, ...(groupId ? { groupId } : {}) }); } catch { return 'refused'; }
      try {
        const unreached = audience.filter((aci) => !post.reached.has(aci));
        // MSGR-11.240-DESKTOP nit 1: a sliding pool, so a slot freed by one recipient takes the next at once (never a fixed batch held by its slowest).
        let next = 0;
        const worker = async () => {
          while (next < unreached.length) { const aci = unreached[next++] as string; if (await reach(lane, aci, post.timestamp, doc, groupId)) post.reached.add(aci); }
        };
        await Promise.all(Array.from({ length: Math.min(storyConcurrency, unreached.length) }, worker));
      } finally { doc.fill(0); }
      if (audience.some((aci) => !post.reached.has(aci))) return 'failed';
      if (pending === post) pending = null;
      // MSGR-23.19-DESKTOP: the relay already delivered, so a copy that cannot be kept never turns `posted` into `failed`. A group story is not kept (as postMedia).
      if (!groupId) { try { await ports.media?.saveText?.(store, own, post.timestamp, story.text, story.link); } catch { /* kept nowhere, still posted */ } }
      return 'posted';
    }),
    clear: () => serial(async () => { pending = null; clearMedia(); }),
    // MSGR-11.279-DESKTOP nit 2: on the same chain as postMedia, so an upload an in-flight post still uses is never zeroed under it; a ref that is not the held one changes nothing.
    forgetMedia: (ref: string) => serial(async () => { if (mediaPending?.ref === ref) clearMedia(); }),
    postMedia: ({ ref, audience: audienceRef, caption: rawCaption }: { ref: string; audience: string; caption: string }) => serial(async (): Promise<StoryPostState> => {
      if (typeof audienceRef === 'string' && storyGroupRef.test(audienceRef)) return 'refused'; // MSGR-23.10-DESKTOP: a photo / video story to a group is not offered (named gap), refused before any upload
      // MSGR-23.21-DESKTOP: the whole input re-validated before any upload: a trimmed caption of at most maxStoryCaptionLength.
      const caption = typeof rawCaption === 'string' ? rawCaption.trim() : null;
      if (caption === null || caption.length > maxStoryCaptionLength) return 'refused';
      const store = ports.store(), own = ports.ownAci(), lane = ports.lane(), media = ports.media;
      if (!store || !own || !lane || !media || !storiesEnabled(store)) return 'unavailable';
      if (!/^[0-9a-f]{32}$/.test(ref)) return 'refused';
      // Only a pick the main process made (OS dialog, 30 s rule) is posted: a ref staged through the chat's attachments.begin / append is not.
      if (media.owns?.(ref) !== true) { if (mediaPending?.ref === ref) clearMedia(); return 'refused'; }
      const target = audienceFor(store, own, audienceRef);
      if (typeof target === 'string') return target;
      if (mediaPending?.store !== store || mediaPending.ref !== ref) {
        clearMedia();
        // A refused or dropped signed PUT rejects: that is `failed` (the staged pick survives, the retry uploads again), never a thrown post.
        const upload = await media.upload(ref).catch(() => null);
        if (!upload) return 'failed';
        last = Math.max(ports.now(), last + 1);
        mediaPending = { store, ref, audienceKey: target.audienceKey, caption, timestamp: last, upload, reached: new Set() };
      } else if (mediaPending.audienceKey !== target.audienceKey || mediaPending.caption !== caption) {
        // The same upload with other content is a NEW story: a new timestamp, nobody reached yet, and no second upload.
        last = Math.max(ports.now(), last + 1);
        Object.assign(mediaPending, { audienceKey: target.audienceKey, caption, timestamp: last, reached: new Set<string>() });
      }
      const item = mediaPending;
      let document: Buffer;
      try { document = encodeMediaStory(item.timestamp, item.upload.file, { caption: item.caption }); } catch { return 'refused'; }
      try {
        for (const aci of target.audience.filter((recipient) => !item.reached.has(recipient))) {
          if (ports.store() !== store || !storiesEnabled(store)) { clearMedia(); return 'unavailable'; }
          if (await reach(lane, aci, item.timestamp, document)) item.reached.add(aci);
        }
      } finally { document.fill(0); }
      if (target.audience.some((aci) => !item.reached.has(aci))) return 'failed';
      if (!(await media.save(store, own, item.timestamp, item.upload, item.caption === '' ? null : item.caption))) return 'failed';
      clearMedia();
      try { media.release?.(ref); } catch { /* the post landed; a pick that cannot be released stays until the next pick */ }
      return 'posted';
    }),
  });
}
