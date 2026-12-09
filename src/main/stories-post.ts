import { createHash } from 'node:crypto';
import type { ChatMember } from './chats.js';
import type { SendAnswer } from './delivery-codec.js';
import type { StoryLane } from './messages-api.js';
import { encodeStory, httpsUrl, maxStoryBodyLength, storyBackgrounds, storyFonts, type StoryText } from './messages-codec.js';
import { settledWithin } from './messages-group.js';
import { myStoryAudience, type StoriesStore } from './stories.js';
import { storyBackgroundNames } from './stories-security.js';

/**
 * Posting a text story to "My story" from this computer (MSGR-23.20-DESKTOP), main process only; the ONE audience-resolution and
 * fan-out path later story pieces extend. post():
 *   - re-validates the whole input (never trusting the renderer or the dispatcher alone): audience exactly 'my-story', a
 *     non-blank body of at most maxStoryBodyLength, a background WORD (stories-security.ts storyBackgroundNames, mapped here to
 *     the producer's wire hex), a font of the producer's set, link '' or https (encodeStory's rules); anything else is `refused`
 *     with nothing sent.
 *   - the audience is stories.ts myStoryAudience(): every aci with an accepted, unblocked direct conversation (acceptedDirect,
 *     the SAME rule a received story is admitted by), never this account's own. An unreadable store is `unavailable`.
 *   - ONE document encoded once (messages-codec.ts encodeStory, the producer's field order) at max(now, last + 1); per
 *     recipient: messages.ts storyLane() seal (every known device, envelope type `story`), then delivery.ts sendNow (ephemeral,
 *     never the outbox). A 409/410 answer is corrected as a message's (storyLane correct, messages-policy.ts
 *     correctDirectDevices), then re-sealed and re-sent, at most maxStoryCorrections times; any other answer, no socket (sendNow
 *     null), a send not answered within storySendDeadlineMs on the injected timer (a stalled socket) or a seal that cannot be made
 *     fails that recipient. Recipients are reached storyConcurrency at a time, so one slow recipient never serializes the rest.
 *   - every recipient reached = `posted` (none to reach = `posted` with no request). Otherwise `failed`, and ONE in-memory pending
 *     post is kept (bound to the store, keyed by a sha-256 of the content): an identical retry reuses its timestamp and sends only
 *     to recipients not yet reached (receivers already drop a duplicate (authorAci, timestamp)), so a retry never posts twice;
 *     other content replaces it. Posts run one at a time. The document bytes are zeroed after use. Nothing logs.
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
}
export interface StoryPoster { post(input: StoryPostInput): Promise<StoryPostState> }

/** The renderer's input as encodeStory will take it, or null (refused whole). */
export function storyInput(input: unknown): { text: StoryText; link: string | null } | null {
  if (typeof input !== 'object' || input === null) return null;
  const { text, background, font, link, audience } = input as Record<string, unknown>;
  const hex = storyBackgrounds[(storyBackgroundNames as readonly unknown[]).indexOf(background)];
  if (typeof text !== 'string' || text.trim() === '' || text.length > maxStoryBodyLength || audience !== 'my-story' || hex === undefined
    || !(storyFonts as readonly unknown[]).includes(font)
    || typeof link !== 'string' || (link !== '' && !httpsUrl(link))) return null;
  return { text: { body: text, background: hex, font: font as StoryText['font'] }, link: link === '' ? null : link };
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
  return Object.freeze({
    post: (input: StoryPostInput) => serial(async (): Promise<StoryPostState> => {
      const story = storyInput(input);
      if (!story) return 'refused';
      const store = ports.store(), own = ports.ownAci(), lane = ports.lane();
      if (!store || !own || !lane) return 'unavailable';
      let audience: string[];
      try { audience = myStoryAudience(store, own, () => ports.members()); } catch { return 'unavailable'; }
      const key = createHash('sha256').update(JSON.stringify([story.text.body, story.text.background, story.text.font, story.link])).digest('hex');
      if (pending?.store !== store || pending.key !== key) {
        const timestamp = Math.max(ports.now(), last + 1);
        pending = { store, key, timestamp, reached: new Set() };
      }
      const post = pending;
      last = Math.max(last, post.timestamp);
      const doc = encodeStory(post.timestamp, story.text, { link: story.link });
      try {
        const unreached = audience.filter((aci) => !post.reached.has(aci));
        for (let i = 0; i < unreached.length; i += storyConcurrency) {
          await Promise.all(unreached.slice(i, i + storyConcurrency).map(async (aci) => { if (await reach(lane, aci, post.timestamp, doc)) post.reached.add(aci); }));
        }
      } finally { doc.fill(0); }
      if (audience.some((aci) => !post.reached.has(aci))) return 'failed';
      if (pending === post) pending = null;
      return 'posted';
    }),
  });
}
