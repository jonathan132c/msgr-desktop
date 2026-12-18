import type { ChatMember } from './chats.js';
import type { PeerQuote } from './messages-codec.js';
import { maxSendLength } from './messages-codec.js';
import type { TranscriptMessage, TranscriptQuote } from './search.js';
import { isLowerUuid } from './sync-codec.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * Quoted replies (MSGR-14.4-DESKTOP), main process only; pure policy over the encrypted history search.ts derives.
 *   - send: quoteOf() turns the LIVE original search.ts quotable() re-derived for the relayed opaque message ref (in the SAME
 *     listed chat) into the published content-schema.md quote {timestamp, authorAci, text}: the timestamp and author come
 *     from the original's id <author aci>:<timestamp>, the text from the encrypted history here, never from the renderer.
 *     No live original (unknown, foreign chat, deleted, pruned, expired) = throws, so messages.send is refused whole.
 *   - store: a quote is kept as the quoted id only (search.ts `quote`), never its text: there is no plaintext snapshot or
 *     cache to invalidate, so a deleted or disappeared original cannot reappear through a quote. A view-once original (a
 *     received attachment with a viewOnce file, search.ts `viewOnce`) is never quotable and a quote naming it is always
 *     `unavailable`, consumed (MSGR-14.14-DESKTOP) or not: its text never surfaces through a quote.
 *   - chip: authors() names each row's SENDER by the same rule as a quote of it (messages.list `sender`), so the renderer's
 *     composer chip attributes a group member exactly as the sent quote will.
 *   - show: quoteView() resolves a row's quote at read time: `available` with the original's live text, its opaque ref (the
 *     renderer locates it with the existing messages.open focus) and the QUOTED author's name (never the replying sender's):
 *     'You' for this account, a direct chat's peer by its title, a group member by its direct chat's title, else its synced
 *     username, else 'Someone' (named gap: the synced state carries no member names, as typing.ts); an author who is not a
 *     participant of THAT chat (not the peer, not a synced member of the group, not this account) is never named:
 *     `unavailable`, as is an original that is gone. A row that quotes nothing is ''.
 * Nothing here logs, stores or returns an aci or id outside the main process.
 */
export const quoteStates = Object.freeze(['', 'available', 'unavailable', 'story'] as const);
export type QuoteState = (typeof quoteStates)[number];
export const youLabel = 'You', someoneLabel = 'Someone', unknownLabel = 'Unknown';
export type QuoteView = Readonly<{ quoteState: QuoteState; quoteSender: string; quoteText: string; quoteRef: string }>;
export const noQuote: QuoteView = Object.freeze({ quoteState: '', quoteSender: '', quoteText: '', quoteRef: '' });
export const unavailable: QuoteView = Object.freeze({ quoteState: 'unavailable', quoteSender: '', quoteText: '', quoteRef: '' });

/**
 * MSGR-23.7-DESKTOP: a text row that replies to a story (search.ts `story`) reads as the non-navigable quote state `story`, resolved at
 * read time: the sender's own copy "Story · <excerpt>"; a received reply "Your story · <excerpt>" while this computer still holds that own
 * story unexpired (`live`), else "Story no longer available" (an expired, deleted or never-held story: the excerpt is not shown).
 */
export const storyLabel = 'Story', yourStoryLabel = 'Your story', storyGoneText = 'Story no longer available';
export function storyQuoteView(m: Readonly<{ outgoing: boolean; story: Readonly<{ authorAci: string; timestamp: number; excerpt: string }> | null }>,
  live: (authorAci: string, timestamp: number) => boolean): QuoteView {
  if (m.story === null) return noQuote;
  if (m.outgoing) return Object.freeze({ quoteState: 'story', quoteSender: storyLabel, quoteText: m.story.excerpt, quoteRef: '' });
  return live(m.story.authorAci, m.story.timestamp) && m.story.excerpt !== ''
    ? Object.freeze({ quoteState: 'story', quoteSender: yourStoryLabel, quoteText: m.story.excerpt, quoteRef: '' })
    : Object.freeze({ quoteState: 'story', quoteSender: '', quoteText: storyGoneText, quoteRef: '' });
}

/** <author aci>:<timestamp> (account-sync-reducers.ts messageKey) -> its parts; null for anything else. */
export function parseMessageId(id: string): Readonly<{ authorAci: string; timestamp: number }> | null {
  if (typeof id !== 'string') return null;
  const at = id.lastIndexOf(':'), authorAci = id.slice(0, at), digits = id.slice(at + 1);
  if (at < 0 || !isLowerUuid(authorAci) || !/^\d{1,16}$/.test(digits)) return null;
  const timestamp = Number(digits);
  return Number.isSafeInteger(timestamp) ? Object.freeze({ authorAci, timestamp }) : null;
}

/** The protocol quote of a live original (search.ts quotable()); throws when there is none or its id is not a message id. */
export function quoteOf(original: TranscriptMessage | null): PeerQuote {
  const id = original ? parseMessageId(original.id) : null;
  if (!original || !id || typeof original.text !== 'string' || original.text.length > maxSendLength) throw new Error('quote refused');
  return Object.freeze({ timestamp: id.timestamp, authorAci: id.authorAci, text: original.text });
}

import { displayName, phoneLabels } from './profile.js';

export interface QuotePorts {
  profileName?(aci: string): string | undefined;
  /** This account's aci, or null when not linked. */
  own(): string | null;
  /** The open device store (the synced state's groups, conversations and contacts), or null. */
  store(): Pick<SyncStore, 'get'> | null;
  /** The chats listed now (chats.ts members(): a direct chat's title by peer aci). */
  members(): readonly ChatMember[];
}
export interface QuoteAuthors {
  /** The display name of `aci` as an author in the listed chat `m`, or null when it is not a participant there. */
  author(m: ChatMember, aci: string): string | null;
  /** The quote views of one window's rows (resolved at read time; the synced state and the chat list each read at most once).
   * MSGR-11.89-DESKTOP: `listed`, when given, is the chat list (members()) the caller already built, used instead of a fresh read. */
  views(m: ChatMember, quotes: readonly (TranscriptQuote | null)[], listed?: readonly ChatMember[]): QuoteView[];
  /**
   * The SENDER names of one window's rows by message id (<author aci>:<timestamp>), by the same rule a quote of that row is
   * attributed with (so the composer's quote chip names exactly who the sent quote will name); '' when the sender is not a
   * participant of the chat (or the id is no message id). The synced state and the chat list are each read at most once
   * (MSGR-11.89-DESKTOP: the chat list not at all when the caller hands over the `listed` one it already built).
   */
  authors(m: ChatMember, ids: readonly string[], listed?: readonly ChatMember[]): string[];
}

type Applied = ReturnType<typeof readApplied>;
/** One call's lazily read inputs: the synced state and the listed direct chats' titles by peer aci, each read at most once. */
type Reads = Readonly<{ state: () => Applied; titles: () => ReadonlyMap<string, string>; labels: () => ReadonlyMap<string, string> }>;
export function createQuoteAuthors(ports: QuotePorts): QuoteAuthors {
  const readState = (): Applied => { try { const store = ports.store(); return store ? readApplied(store) : null; } catch { return null; } };
  // members() rebuilds the whole chat list (chats.ts view() -> readApplied), and messages.open runs authors() every second:
  // it is read once per call, never once per row.
  const readTitles = (listed?: readonly ChatMember[]): ReadonlyMap<string, string> => {
    const titles = new Map<string, string>();
    for (const x of listed ?? ports.members()) if (x.row.kind === 'direct' && x.aci && !titles.has(x.aci)) titles.set(x.aci, x.row.title);
    return titles;
  };
  const lazy = <T>(read: () => T): (() => T) => { let memo: { v: T } | null = null; return () => (memo ??= { v: read() }).v; };
  const reads = (listed?: readonly ChatMember[]): Reads => {
    const state = lazy(readState);
    return { state, titles: lazy(() => readTitles(listed)), labels: lazy(() => phoneLabels(state()?.conversations ?? [])) };
  };
  const nameOf = (m: ChatMember, aci: string, r: Reads): string | null => {
    if (!isLowerUuid(aci)) return null;
    if (aci === ports.own()) return youLabel;
    if (m.row.kind === 'direct') return aci === m.aci ? m.row.title || unknownLabel : null;
    if (m.row.kind !== 'group' || !m.groupId) return null;
    const applied = r.state(), group = applied?.groups.find((g) => g.groupId === m.groupId);
    if (!group || !group.members.some((x) => x.aci === aci && (!ports.profileName || x.role !== 'pending'))) return null;
    if (ports.profileName) return displayName(ports.profileName(aci), applied?.contacts.find((c) => c.aci === aci)?.username,
      r.labels().get(aci));
    return r.titles().get(aci) || applied?.contacts.find((c) => c.aci === aci)?.username || someoneLabel;
  };
  return Object.freeze({
    author: (m: ChatMember, aci: string) => nameOf(m, aci, reads()),
    authors: (m: ChatMember, ids: readonly string[], listed?: readonly ChatMember[]): string[] => {
      const r = reads(listed);
      return ids.map((id) => { const p = parseMessageId(id); return (p ? nameOf(m, p.authorAci, r) : null) ?? ''; });
    },
    views: (m: ChatMember, quotes: readonly (TranscriptQuote | null)[], listed?: readonly ChatMember[]): QuoteView[] => {
      const r = reads(listed);
      return quotes.map((quote) => {
        if (quote === null) return noQuote;
        const id = parseMessageId(quote.id), name = id ? nameOf(m, id.authorAci, r) : null;
        if (quote.messageRef === null || name === null) return unavailable;
        return Object.freeze({ quoteState: 'available', quoteSender: name, quoteText: quote.text, quoteRef: quote.messageRef });
      });
    },
  });
}
