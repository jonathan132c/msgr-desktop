import type { ChatMember } from './chats.js';
import type { PeerQuote } from './messages-codec.js';
import { maxSendLength } from './messages-codec.js';
import { displayName } from './profile.js';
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
 *     'You' for this account, a direct chat's peer by its resolved title, a group member by (MSGR-15.18-DESKTOP) its decrypted
 *     profile name, then synced username, then phone-synced conversation label (even with a pending or locally removed direct
 *     chat), else 'Someone' (only a member with no value at all); an author who is not an active
 *     participant of THAT chat (not the peer, not a synced member of the group, not this account) is never named:
 *     `unavailable`, as is an original that is gone. A row that quotes nothing is ''.
 * Nothing here logs, stores or returns an aci or id outside the main process.
 */
export const quoteStates = Object.freeze(['', 'available', 'unavailable'] as const);
export type QuoteState = (typeof quoteStates)[number];
export const youLabel = 'You', someoneLabel = 'Someone', unknownLabel = 'Unknown';
export type QuoteView = Readonly<{ quoteState: QuoteState; quoteSender: string; quoteText: string; quoteRef: string }>;
export const noQuote: QuoteView = Object.freeze({ quoteState: '', quoteSender: '', quoteText: '', quoteRef: '' });
export const unavailable: QuoteView = Object.freeze({ quoteState: 'unavailable', quoteSender: '', quoteText: '', quoteRef: '' });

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

export interface QuotePorts {
  /** This account's aci, or null when not linked. */
  own(): string | null;
  /** The open device store (the synced state's groups, conversations and contacts), or null. */
  store(): Pick<SyncStore, 'get'> | null;
  /** The chats listed now (chats.ts members(): a direct chat's title by peer aci). */
  members(): readonly ChatMember[];
  /** MSGR-15.18-DESKTOP profile.ts: the decrypted profile name of `aci`, or null (absent: none). */
  profileName?(aci: string): string | null;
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
/** One call's lazily read inputs: the synced state and the known direct chats' labels by peer aci, each read at most once. */
type Reads = Readonly<{ state: () => Applied; titles: () => ReadonlyMap<string, string> }>;
export function createQuoteAuthors(ports: QuotePorts): QuoteAuthors {
  const readState = (): Applied => { try { const store = ports.store(); return store ? readApplied(store) : null; } catch { return null; } };
  // members() rebuilds the whole chat list (chats.ts view() -> readApplied), and messages.open runs authors() every second:
  // it is read once per call, never once per row.
  const readTitles = (applied: Applied, listed?: readonly ChatMember[]): ReadonlyMap<string, string> => {
    const titles = new Map<string, string>();
    // A known label survives a pending request or local chat deletion. This map supplies names only; the active roster
    // below still authorizes attribution. Never discover another name or use a label to add a participant.
    for (const c of applied?.conversations ?? []) if (c.kind === 'direct' && c.recipientAci && c.title?.trim() && !titles.has(c.recipientAci)) titles.set(c.recipientAci, c.title);
    for (const x of listed ?? ports.members()) if (x.row.kind === 'direct' && x.aci && x.row.title.trim() && !titles.has(x.aci)) titles.set(x.aci, x.row.title);
    return titles;
  };
  const lazy = <T>(read: () => T): (() => T) => { let memo: { v: T } | null = null; return () => (memo ??= { v: read() }).v; };
  const reads = (listed?: readonly ChatMember[]): Reads => {
    const state = lazy(readState);
    return Object.freeze({ state, titles: lazy(() => readTitles(state(), listed)) });
  };
  const nameOf = (m: ChatMember, aci: string, r: Reads): string | null => {
    if (!isLowerUuid(aci)) return null;
    if (aci === ports.own()) return youLabel;
    if (m.row.kind === 'direct') return aci === m.aci ? m.row.title || unknownLabel : null;
    if (m.row.kind !== 'group' || !m.groupId) return null;
    const applied = r.state(), group = applied?.groups.find((g) => g.groupId === m.groupId);
    if (!group || !group.members.some((x) => x.aci === aci && x.role !== 'pending')) return null;
    // MSGR-15.18-DESKTOP: resolve at read time, even if the caller's direct-title snapshot predates the latest profile change.
    let profile: string | null = null;
    try { profile = ports.profileName?.(aci) ?? null; } catch { profile = null; }
    return displayName(profile, applied?.contacts.find((c) => c.aci === aci)?.username, r.titles().get(aci)) || someoneLabel;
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
