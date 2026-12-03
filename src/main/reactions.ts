import type { LinkedEvent } from './account-sync-codec.js';
import type { ChatMember } from './chats.js';
import { emojiBounded, encodeReaction, type PeerReaction } from './messages-codec.js';
import type { SendState } from './messages.js';
import type { MessageSearch, TranscriptMessage } from './search.js';
import type { Ready } from './sync.js';

/**
 * Reactions (MSGR-14.5-DESKTOP), main process only: the pure rules both seats apply over the published content-schema
 * `reaction` document (msgr-ios docs/content-schema.md, MSGR-5.7-IOS: {v, kind, timestamp, targetTimestamp, targetAuthorAci,
 * emoji, remove}; the same nested document an MSGR-7.5-IOS sentSync carries) and search.ts reactToMessage() (the reactions of a
 * message live in ITS OWN sealed history slot, so they go with its tombstone and never outlive it).
 *   - STATE: per message, ONE entry per reactor aci, [at, emoji] ('' = removed, kept as a dated tombstone so an older
 *     reaction arriving later never re-adds it), last-writer-wins: a newer `at` wins; an equal one, the emoji sorting later by
 *     UTF-8 bytes (account-sync-reducers.ts supersedes(), the producer's tie-break, restated here so search.ts can import it).
 *     So duplicates, replays and out-of-order deliveries converge to the same slot whatever the order.
 *   - EMOJI: exactly one emoji grapheme of at most maxEmojiBytes UTF-8 bytes (content-schema.md "Reaction emoji validation":
 *     presentation, skin tones, ZWJ sequences, regional-indicator flags, tag flags and keycaps; free text, controls and
 *     oversized sequences are not); the same rule guards the local write, a received reaction and a phone sentSync.
 *   - SENDING (messages.ts react(), from messages.react): sendReaction() re-derives the chat (a row the chat list lists NOW: a
 *     pending request is never one) and the target (a LIVE message of that chat in the encrypted history, by its opaque
 *     ref; a deleted, pruned or expired one is gone) in the main process and refuses the whole call on any doubt; a group is
 *     `unsupported` (content-schema.md "Group messages": a group envelope carries only text) and so is a blocked peer, both
 *     before anything is written or fetched. It applies the reaction locally FIRST, seals the document 1:1 through the
 *     message outbox (direct chats: retained offline, SafetyGate-held like every 1:1 seal) and emits the published sentSync
 *     reaction to this account's other devices (Note to Self: the sentSync only).
 *   - RECEIVING (messages.ts process(), after authorize-before-decrypt, 1:1 envelopes only): applyPeerReaction() writes the
 *     ENVELOPE sender's reaction (never a payload-named reactor) to a live message of that sender's own chat whose author is
 *     the sender or this account (a 1:1 reaction names nothing else); an unknown, deleted or expired target is dropped and
 *     nothing is recorded.
 *   - OWN DEVICES (account-sync-reducers.ts `reaction`): a phone's (or this computer's own, applied locally first) sentSync
 *     reaction writes this account's entry by the same rule; a deleted message keeps none (its key was dropped, its slot is a
 *     tombstone). replayOwnReaction() applies a converged own reaction to a message that arrived after it (an out-of-order backlog).
 * The renderer only ever sees summarize()'s {emoji, count, own}: no reactor identity crosses. Nothing here logs.
 */
/** The context menu's quick row (msgr-ios ConversationPresenter.quickReactions, in its order). */
export const quickReactions = Object.freeze(['❤️', '👍', '👎', '😂', '😮', '😢'] as const);
/** The full picker (msgr-ios ConversationPresenter.moreReactions, in its order). */
export const pickerReactions = Object.freeze(['❤️', '👍', '👎', '😂', '😮', '😢', '🙏', '🎉', '🔥', '👏', '😍', '🤔',
  '😅', '😡', '💯', '✅', '👀', '🙌', '😴', '🤝', '💔', '✨', '😬', '🥲'] as const);
/** A bound a relay or a bug cannot exceed: reactors kept on one message (a 1:1 chat has two). */
export const maxReactors = 16;
export type ReactionEntry = readonly [at: number, emoji: string];
export type SlotReactions = Readonly<Record<string, ReactionEntry>>;
export type ReactionSummary = Readonly<{ emoji: string; count: number; own: boolean }>;

const aciShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
// One pictograph (a lone regional indicator is half a flag, never an emoji of its own), then its presentation / skin tone.
const piece = '(?!\\p{Regional_Indicator})(?:\\p{Extended_Pictographic}|\\p{Emoji_Presentation})(?:\\uFE0F|\\p{Emoji_Modifier})?';
const emojiShape = new RegExp(`^(?:\\p{Regional_Indicator}{2}|[#*0-9]\\uFE0F?\\u20E3|${piece}(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?(?:\\u200D${piece})*)$`, 'u');
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
/** Exactly ONE emoji grapheme, at most maxEmojiBytes UTF-8 bytes (content-schema.md); anything else refused. */
export function validEmoji(v: unknown): v is string {
  if (!emojiBounded(v) || !emojiShape.test(v)) return false;
  let n = 0;
  for (const _ of graphemes.segment(v)) if (++n > 1) return false;
  return n === 1;
}
/** A stored reactions map (search.ts slot validation): lowercase-uuid reactors, at most maxReactors, [at, '' | an emoji]. */
export function validReactions(v: unknown): v is SlotReactions {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const entries = Object.entries(v);
  return entries.length > 0 && entries.length <= maxReactors && entries.every(([k, x]) => aciShape.test(k) && Array.isArray(x) && x.length === 2 && time(x[0])
    && typeof x[1] === 'string' && (x[1] === '' || validEmoji(x[1])));
}
/** Last-writer-wins: newer `at`, or equal and the emoji sorts later by UTF-8 bytes (account-sync-reducers.ts supersedes()). */
export function supersedes(stored: ReactionEntry | undefined, next: ReactionEntry): boolean {
  if (!stored) return true;
  return next[0] > stored[0] || (next[0] === stored[0] && Buffer.compare(Buffer.from(next[1], 'utf8'), Buffer.from(stored[1], 'utf8')) > 0);
}
/**
 * The slot's reactions after `reactor` reacted `emoji` ('' = removed) at `at`; `unchanged` for an older or equal entry (a
 * replay), `refused` for a malformed reactor / time / emoji or a slot already holding maxReactors other reactors. Reactor
 * keys stay sorted (byte-stable records).
 */
export function nextReactions(current: SlotReactions | undefined, reactor: string, emoji: string, at: number): SlotReactions | 'unchanged' | 'refused' {
  if (!aciShape.test(reactor) || !time(at) || (emoji !== '' && !validEmoji(emoji))) return 'refused';
  const entry: ReactionEntry = [at, emoji], stored = current?.[reactor];
  if (!supersedes(stored, entry)) return 'unchanged';
  if (!stored && Object.keys(current ?? {}).length >= maxReactors) return 'refused';
  const next: Record<string, ReactionEntry> = { ...current, [reactor]: entry };
  return Object.fromEntries(Object.keys(next).sort().map((k) => [k, next[k] as ReactionEntry]));
}
/** messages.list's view: each emoji shown once with how many reacted with it and whether this account did, most first then by emoji. */
export function summarize(reactions: SlotReactions | null | undefined, ownAci: string): readonly ReactionSummary[] {
  const by = new Map<string, { count: number; own: boolean }>();
  for (const [reactor, [, emoji]] of Object.entries(reactions ?? {})) {
    if (emoji === '') continue;
    const s = by.get(emoji) ?? { count: 0, own: false };
    s.count++; if (reactor === ownAci) s.own = true;
    by.set(emoji, s);
  }
  return Object.freeze([...by].sort(([a, x], [b, y]) => y.count - x.count || Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .map(([emoji, s]) => Object.freeze({ emoji, count: s.count, own: s.own })));
}
/** The flat string messages.list carries: `<emoji>:<count>:<1|0>` entries, space-joined ('' = none). An emoji holds no ':' or space. */
export const reactionsValue = (list: readonly ReactionSummary[]) => list.map((s) => `${s.emoji}:${s.count}:${s.own ? 1 : 0}`).join(' ');
/** <author aci>:<timestamp> split, or null. */
export function idParts(id: string): { author: string; at: number } | null {
  const i = id.lastIndexOf(':'), author = id.slice(0, i), at = Number(id.slice(i + 1));
  return i > 0 && aciShape.test(author) && time(at) && String(at) === id.slice(i + 1) ? { author, at } : null;
}

type Writer = Partial<Pick<MessageSearch, 'reactToMessage'>>;
/**
 * Receiver-side: the peer `senderAci`'s decrypted reaction in its own chat `conversationId`, to a message authored by the
 * sender or this account. `applied` when the slot changed; `unchanged` for a replay or an older reaction; `dropped` for an
 * invalid emoji, another author, no history, or a target that is not live here (unknown, deleted, expired: nothing recorded).
 */
export async function applyPeerReaction(history: Writer | null, conversationId: string, senderAci: string, ownAci: string, doc: PeerReaction)
  : Promise<'applied' | 'unchanged' | 'dropped'> {
  if (!history?.reactToMessage || (!doc.remove && !validEmoji(doc.emoji)) || (doc.targetAuthorAci !== senderAci && doc.targetAuthorAci !== ownAci)) return 'dropped';
  const r = await history.reactToMessage(conversationId, `${doc.targetAuthorAci}:${doc.targetTimestamp}`, senderAci, doc.remove ? null : doc.emoji, doc.timestamp);
  return r === 'refused' ? 'dropped' : r;
}
/**
 * A converged own reaction (the account state's reaction:<id>, e.g. a phone sentSync that arrived before the text it names)
 * applied to the message `id` just recorded in `conversationId`; idempotent (the slot's LWW decides).
 */
export async function replayOwnReaction(versions: Readonly<Record<string, readonly [number, string]>>, history: Writer | null, conversationId: string, id: string, ownAci: string) {
  const v = versions[`reaction:${id}`];
  if (v && history?.reactToMessage && (v[1] === '' || validEmoji(v[1]))) await history.reactToMessage(conversationId, id, ownAci, v[1] === '' ? null : v[1], v[0]);
}

/** What messages.ts lends the send lane (its own state stays there). */
export interface ReactLane {
  member(rowRef: string): ChatMember | null;
  ready(): Ready | null;
  history(): (Partial<Pick<MessageSearch, 'transcript'>> & Writer) | null;
  blocked(r: Ready, aci: string): boolean;
  /** A unique outgoing stamp (messages.ts stamp()). */
  stamp(): number;
  /** Seals and queues one 1:1 item on the lane, else retains it (messages.ts queue()); `first` bounds its bundle wait (firstFetchWaitMs). */
  queue(r: Ready, item: { peerAci: string; timestamp: number; doc: string }, first?: boolean): Promise<SendState>;
  /** account-sync.ts emit, never nested in the lane (tracked by messages.ts). */
  emit(event: LinkedEvent): void;
  unsupported(): void;
}
/** MSGR-14.5-DESKTOP: `state` as a send's; `reacted` false only when nothing could be done (unsupported / unavailable). */
export type ReactResult = Readonly<{ state: SendState }>;
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
/** The live message `messageRef` of the listed chat `chatRef` (re-derived from the encrypted history), or null. */
export function findReactionTarget(history: Pick<MessageSearch, 'transcript'>, chatRef: string, messageRef: string): TranscriptMessage | null {
  const t = history.transcript(chatRef, messageRef), m = t && t.focus >= 0 ? t.messages[t.focus] ?? null : null;
  return m && m.messageRef === messageRef && idParts(m.id) ? m : null;
}
/**
 * React with `emoji` (or, `remove`, clear this account's reaction) to the message `messageRef` of the listed chat `rowRef`.
 * Throws (refused whole) on an unknown / malformed ref, a target that is not a live message of that chat, or an emoji that
 * is not one emoji grapheme (a remove takes '' or the emoji shown).
 */
export async function sendReaction(lane: ReactLane, rowRef: string, messageRef: string, emoji: string, remove: boolean): Promise<ReactResult> {
  const m = lane.member(rowRef);
  if (!m || !isRef(messageRef) || typeof remove !== 'boolean' || !(remove ? emoji === '' || validEmoji(emoji) : validEmoji(emoji))) throw new Error('reaction refused');
  const r = lane.ready(), history = lane.history();
  if (!r || !history?.reactToMessage || !history.transcript) return Object.freeze({ state: 'unavailable' });
  // Named gap: a group envelope carries only text (content-schema.md); never a blocked peer. Both before anything is written.
  if (m.row.kind === 'group' || (m.row.kind === 'direct' && (!m.aci || lane.blocked(r, m.aci)))) { lane.unsupported(); return Object.freeze({ state: 'unsupported' }); }
  const target = findReactionTarget(history as Pick<MessageSearch, 'transcript'>, m.row.ref, messageRef), parts = target ? idParts(target.id) : null;
  if (!target || !parts) throw new Error('reaction refused');
  const own = r.ctx.aci, mine = target.reactions?.[own] ?? null;
  // Nothing to change: the same emoji again, or a remove with no reaction of this account (nothing written or sent).
  if ((remove && (mine === null || mine[1] === '')) || (!remove && mine?.[1] === emoji)) return Object.freeze({ state: 'queued' });
  const wire = remove ? (mine as ReactionEntry)[1] : emoji, timestamp = Math.max(lane.stamp(), (mine?.[0] ?? 0) + 1);
  // Applied locally FIRST; a target that went (deleted / expired) since the lookup refuses the whole call, nothing sent.
  if (await history.reactToMessage(m.id, target.id, own, remove ? null : emoji, timestamp) === 'refused') throw new Error('reaction refused');
  const doc = encodeReaction(timestamp, parts.at, parts.author, wire, remove);
  const state = m.row.kind === 'direct' && m.aci ? await lane.queue(r, { peerAci: m.aci, timestamp, doc: doc.toString('base64') }) : 'queued';
  doc.fill(0);
  // This account's other devices get the published sentSync reaction (applied locally first: the same entry, a no-op here).
  lane.emit({ v: 1, kind: 'sentSync', destinationAci: m.aci ?? own, timestamp,
    content: { v: 1, kind: 'reaction', timestamp, targetTimestamp: parts.at, targetAuthorAci: parts.author, emoji: wire, remove } });
  return Object.freeze({ state });
}
