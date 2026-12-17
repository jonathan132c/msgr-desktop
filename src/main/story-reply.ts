import { messageKey } from './account-sync-reducers.js';
import type { ChatMember, Chats } from './chats.js';
import { encodeReaction, encodeText, maxSendLength, type PeerReaction } from './messages-codec.js';
import type { SendState } from './messages-api.js';
import type { LinkedEvent } from './account-sync-codec.js';
import type { PinLane } from './pins.js';
import { validEmoji } from './reactions.js';
import type { MessageSearch } from './search.js';
import type { Stories, StoredStory } from './stories.js';
import { storyReactions } from './stories-security.js';
import { storyKind } from './stories-viewer.js';

/**
 * Replying to a story and reacting to it (MSGR-23.7-DESKTOP), main process only, reached only through stories-viewer.ts reply() / react()
 * (opaque story refs; the renderer never names an aci or a timestamp). The published bytes are msgr-ios MSGR-23.6-IOS's (docs/content-schema.md
 * vectors `story-reply` / `story-reaction`): a text carrying `storyContext {authorAci, timestamp}` and a reaction carrying `story: true`.
 *   - PRIVATE to the author: exactly ONE 1:1 envelope to the story author's aci through messages.ts's persisted outbox lane (a `message-` id,
 *     sealed by the native libsignal peer sessions), for a GROUP story too: the group's sender-key path is never taken (the group id is never read
 *     here). The author's direct chat is the listed one, else the one started from the offered contact; none, a blocked author or this account's
 *     own aci is `unsupported` and nothing is written or sent. Viewing sends nothing: only an explicit reply / react reaches this module.
 *   - a reply writes ONE outgoing history row carrying `story` (search.ts) beside the text, so the transcript reads "Story · <first line, Photo or
 *     Video>"; its sentSync to this account's other devices is the PUBLISHED text WITHOUT storyContext (the closed msgr-linked-account-state-v1 text).
 *     A reaction writes ONE system row "You reacted <emoji> to <Name>'s story" (no sentSync: the target is a story, not a message the phone holds).
 *   - receiving a story reaction (receivedStoryReaction): kept ONLY when it names this account as the story's author; it writes ONE system row
 *     "<Name> reacted <emoji> to your story" (id system-story-reaction:<reactor>:<its time>, so a replay writes nothing more), never a reactions-table
 *     chip and never a reaction notification. Anything else is dropped.
 * Nothing here logs; the sealed documents are zeroed after use.
 */
export type StoryReplies = Readonly<{
  /** Whether this story's author has a direct chat (or an offered contact) and is not blocked: the reply bar is enabled. */
  canReply(story: StoredStory, members?: readonly ChatMember[]): boolean;
  reply(story: StoredStory, text: string): Promise<SendState>;
  react(story: StoredStory, emoji: string): Promise<SendState>;
}>;
export interface StoryReplyPorts {
  lane(): PinLane;
  /** account-sync.ts emit (the published sentSync text of a reply); never nested in the lane. */
  emit(event: LinkedEvent): Promise<unknown>;
  chats(): Pick<Chats, 'members' | 'overview' | 'start' | 'recordConversationActivity'> | null;
  history(): Pick<MessageSearch, 'recordMessageHistory'> | null;
  /** screenshot-compose.ts: whether this account requires the direct peer to block screenshots (stamped on every outgoing 1:1 text). */
  ownRequired(peerAci: string): boolean;
}
const noName = 'Someone';

/** The first line of a text story's body (its excerpt), else 'Photo' or 'Video'. */
export function storyExcerpt(story: StoredStory): string {
  if (story.text) return (story.text.body.split(/\r?\n/)[0] ?? '').trim().slice(0, maxSendLength);
  return storyKind(story) === 'video' ? 'Video' : 'Photo';
}

/**
 * This account's OWN story `timestamp` while stories.ts still holds it unexpired on `now` (null when gone: expired by the clock, deleted by
 * Stories off, or never held here, e.g. posted from the phone). The ONE read both the receive-time excerpt and the read-time "Your story" use.
 */
export function ownStory(stories: Pick<Stories, 'stored'> | null, own: string | null, now: number, timestamp: number): StoredStory | null {
  try { return own === null ? null : (stories?.stored() ?? []).find((e) => e.authorAci === own && e.timestamp === timestamp && e.expiresAt > now) ?? null; } catch { return null; }
}

export function createStoryReplies(ports: StoryReplyPorts): StoryReplies {
  const direct = (acis: string) => ports.chats()?.members().find((m) => m.row.kind === 'direct' && m.aci === acis) ?? null;
  /** The author's direct chat: the listed one, else the one the offered picker contact starts; null when neither. */
  const target = async (authorAci: string) => {
    const chats = ports.chats();
    if (!chats) return null;
    const listed = direct(authorAci);
    if (listed) return listed;
    const view = chats.overview(), at = view.contactAcis.indexOf(authorAci), contact = at < 0 ? undefined : view.contacts[at];
    const ref = contact ? await chats.start(contact.ref) : null;
    return ref === null ? null : chats.members().find((m) => m.row.ref === ref && m.row.kind === 'direct' && m.aci === authorAci) ?? null;
  };
  /** The resolved author chat when a send may go now; null (counted unsupported) on any doubt. */
  const open = async (story: StoredStory) => {
    const lane = ports.lane(), r = lane.ready();
    if (!r) return 'unavailable' as const;
    const m = story.authorAci === r.ctx.aci ? null : await target(story.authorAci);
    if (!m?.aci || lane.blocked(r, m.aci)) { lane.unsupported(); return 'unsupported' as const; }
    return { lane, r, m, aci: m.aci };
  };
  const notice = async (id: string, at: number, conversationId: string, text: string) => {
    await ports.history()?.recordMessageHistory([{ conversationId, id, at, outgoing: false, text: '', expiresAt: null, notice: text }]);
  };
  return Object.freeze({
    // MSGR-11.276-DESKTOP nit 2: a caller that already holds the chat list passes it, so the common path (the author has a listed direct chat) scans once.
    // DECLINED: the overview() contactAcis fallback (reached only when the author has NO listed direct chat): the picker contacts are a different source members() does not carry, and overview() costs more than members().
    canReply: (story: StoredStory, members?: readonly ChatMember[]) => {
      try {
        const lane = ports.lane(), r = lane.ready(), m = members ? members.find((c) => c.row.kind === 'direct' && c.aci === story.authorAci) ?? null : direct(story.authorAci);
        if (m) return r !== null && m.aci !== null && !lane.blocked(r, m.aci);
        return r !== null && story.authorAci !== r.ctx.aci && ports.chats()?.overview().contactAcis.includes(story.authorAci) === true;
      } catch { return false; }
    },
    reply: async (story: StoredStory, text: string): Promise<SendState> => {
      if (typeof text !== 'string' || text.trim() === '' || text.length > maxSendLength) throw new Error('story reply refused');
      const history = ports.history(), chats = ports.chats(), o = await open(story);
      if (!history || !chats) return 'unavailable';
      if (typeof o === 'string') return o;
      const { lane, r, m, aci } = o, timestamp = lane.stamp(), timer = m.timerSeconds;
      const doc = encodeText(timestamp, text, timer, null, null, ports.ownRequired(aci), { authorAci: story.authorAci, timestamp: story.timestamp });
      await history.recordMessageHistory([{ conversationId: m.id, id: messageKey(r.ctx.aci, timestamp), at: timestamp, outgoing: true, text,
        expiresAt: timer > 0 ? timestamp + timer * 1000 : null, story: { authorAci: story.authorAci, timestamp: story.timestamp, excerpt: storyExcerpt(story) }, sending: true }]);
      await chats.recordConversationActivity(m.id, { at: timestamp, unreadCount: 0, mentioned: false });
      let state: SendState;
      try { state = await lane.queue(r, { peerAci: aci, timestamp, doc: doc.toString('base64') }, true); } finally { doc.fill(0); }
      // The account's other devices get the PUBLISHED text, without storyContext (the closed account-state text; a named gap).
      void ports.emit({ v: 1, kind: 'sentSync', destinationAci: aci, timestamp, content: { v: 1, kind: 'text', timestamp, body: text, ...(timer > 0 ? { expireTimerSeconds: timer } : {}) } }).catch(() => undefined);
      return state;
    },
    react: async (story: StoredStory, emoji: string): Promise<SendState> => {
      if (!(storyReactions as readonly unknown[]).includes(emoji)) throw new Error('story reaction refused');
      const o = await open(story);
      if (typeof o === 'string') return o;
      const { lane, r, m, aci } = o, timestamp = lane.stamp(), doc = encodeReaction(timestamp, story.timestamp, story.authorAci, emoji, false, true);
      let state: SendState;
      try { state = await lane.queue(r, { peerAci: aci, timestamp, doc: doc.toString('base64') }, true); } finally { doc.fill(0); }
      if (state === 'queued' || state === 'waiting' || state === 'held') {
        await notice(`system-story-reaction:${r.ctx.aci}:${timestamp}`, timestamp, m.id, `You reacted ${emoji} to ${m.row.title || noName}'s story`);
      }
      return state;
    },
  });
}

/**
 * A decrypted story reaction (doc.story === true) of the envelope sender `senderAci` in its own direct chat `conversationId` (messages.ts, 1:1
 * envelopes only, after authorize-before-decrypt). `applied` = the row was written; `unchanged` = a replay; `dropped` = it does not name this
 * account as the story's author, is a removal or carries an invalid emoji (nothing is recorded).
 */
export async function receivedStoryReaction(history: Pick<MessageSearch, 'recordMessageHistory'> | null, nameOf: (conversationId: string) => string,
  conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction, now: number): Promise<'applied' | 'unchanged' | 'dropped'> {
  if (!history || doc.story !== true || doc.remove || doc.targetAuthorAci !== ownAci || !validEmoji(doc.emoji)) return 'dropped';
  const fresh = await history.recordMessageHistory([{ conversationId, id: `system-story-reaction:${senderAci}:${doc.timestamp}`, at: now, outgoing: false, text: '',
    expiresAt: null, notice: `${nameOf(conversationId) || noName} reacted ${doc.emoji} to your story` }]);
  return fresh === 0 ? 'unchanged' : 'applied';
}
