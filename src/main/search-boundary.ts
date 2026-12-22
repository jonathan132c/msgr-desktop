import { createHash } from 'node:crypto';
import type { ChatMember, Chats } from './chats.js';
import { timeLabel } from './chats-boundary.js';
import { noQuote, storyQuoteView, unavailable, type QuoteAuthors } from './quotes.js';
import { editWindowMs } from './message-edit.js';
import { systemRowText } from './disappearing.js';
import { reactionsValue, summarize } from './reactions.js';
import { timeGapRows } from './time-gaps.js';
import { maxQueryLength, maxResults, maxTranscript, type MessageSearch, type SearchHit } from './search.js';
import type { Receipts } from './receipts.js';
import type { CapabilityContract, CapabilityHandlersFor } from './security.js';

/**
 * The on-device search capabilities (MSGR-13.3-DESKTOP), reached only through dispatchCapability(). The query is answered
 * in THIS process by search.ts over the encrypted store; no channel here sends anything. They return no aci, number, hash,
 * conversation id, message id or key: a chat and a message are opaque 32-hex refs (chats.ts chatRef, search.ts
 * messageRef), and what the renderer shows is the chat's title, a one-line snippet of the message, a time label and
 * whether the message is outgoing.
 *   - search.run {text, chatRef}: runs the query over every listed chat (chatRef '') or one listed chat, and keeps the
 *     newest-first results as the snapshot search.result indexes into; returns how many. Only chats the chat list shows
 *     (chats.ts rows) are searched, so every result navigates to a row that exists. Over-long text or a non-ref chatRef
 *     is refused.
 *   - search.result {index}: one result of the latest search.run snapshot, found: false outside it;
 *   - messages.open {chatRef, messageRef}: derives a listed chat's transcript (oldest first, the window around messageRef
 *     when given, else the newest) as the snapshot messages.list indexes into; `focus` is the asked-for message's index
 *     there (-1 when none was asked for or it no longer exists, e.g. deleted or disappeared). MSGR-13.10-DESKTOP: `revision`
 *     ('' when not found) is the derive's revision plus the local day the time labels are relative to (timeLabel's only
 *     dependence on now: HH:MM today, Yesterday, a weekday, a date), so an equal revision means equal rows and the renderer's
 *     once-a-second re-derive skips messages.list; an unchanged revision re-points the rows built for it, building nothing;
 *     MSGR-14.2-DESKTOP: the revision also carries receipts.ts revision(), which moves only when a peer's receipt changed a
 *     state, so a delivered/read change (and only a change) repaints (MSGR-11.82-DESKTOP: revision(ids) of the window's own
 *     messages, so a receipt for another chat's message leaves this revision as it was); MSGR-14.10-DESKTOP: and the attachment revision of the
 *     window's messages, so an attachment state change in THIS window (and only there) repaints;
 *   - messages.list {index}: one transcript row of that snapshot, found: false outside it; `state` is an outgoing row's
 *     state (sending before a local text's relay ack, then sent | delivered | read), '' for an incoming one. MSGR-14.10-DESKTOP: `kind` text |
 *     attachment, and for an attachment message its file label, size label and state (sent | downloading | ready | transport
 *     | decrypt), from the sealed attachment record; never a path, URL, attachment id or key. MSGR-14.4-DESKTOP: a quoting
 *     row's quoteState (available | unavailable; '' when it quotes nothing), the QUOTED author's name, the live original's
 *     text and opaque ref, resolved at read time (search.ts + quotes.ts views: no snapshot; a gone original or an author
 *     who is no participant of the chat is `unavailable`). messages.open's `revision` also carries a digest of the window's
 *     quote attributions (only when it has quoting rows), so a renamed quoted author repaints; a gone original already
 *     moved the derive's revision. Every row also carries `sender`, its SENDER's name by the same rule a quote of it is
 *     attributed with ('You', the direct peer's title, a group member's name, else Someone; '' for a sender who is no
 *     participant), so the composer chip names a group member as the sent quote will (a group's names join that digest),
 *     and `quotable` (false for a view-once message, which messages.send refuses as a quote). MSGR-14.6-DESKTOP: `editable` (a
 *     text message this account sent, under 24 h old by now(): the renderer offers Edit, the main process re-checks on
 *     messages.edit) and `edited`; the revision also carries how many shown messages are still editable, so a row crossing
 *     its 24 h repaints without the Edit offer. MSGR-14.5-DESKTOP: `reactions`, the row's reactions as reactions.ts
 *     reactionsValue(summarize()) gives them (`<emoji>:<count>:<1|0 this account's>` space-joined; no reactor identity), and
 *     `reactable` (a direct chat or Note to Self: messages.react applies; a group is the named gap); a reaction change moves
 *     the derive's revision (search.ts), so the row repaints in place. MSGR-14.9-DESKTOP: a timer-change system row is `kind`
 *     system, its text the sentence disappearing.ts systemRowText() gives ("Disappearing messages set to 1 hour"), incoming,
 *     never quotable, editable or reactable.
 *     MSGR-19.3-DESKTOP: no stored timestamp crosses (in-app notifications order chats by chats.list's opaque `activity`
 *     token). `sequence` is the immutable per-chat append position; it keeps
 *     older window backfill behind the arrival baseline even when sender timestamps arrive out of order or are equal.
 *     messages.open also returns the whole chat's sequence frontier, including history outside the 200-row window.
 *     MSGR-34.3-DESKTOP: every row also carries `gapAbove` (default | wide | pause; '' only on found: false) and `dayLabel`
 *     (non-empty exactly for `pause`: the day-and-time separator text), computed here by time-gaps.ts from the row's send time
 *     and the previous message's (Transcript.before for row 0); still no raw timestamp. The revision needs no new part: the
 *     tiers depend on the window's times and `before` (both move the derive's revision) and the label on the local day.
 * Each run / open derives ONCE, so reading N rows costs one derivation, not N.
 */
export const maxSnippet = 120;
type ResultView = CapabilityContract['search.result']['response'];
type MessageView = CapabilityContract['messages.list']['response'];
const missingResult: ResultView = Object.freeze({ schemaVersion: 1, found: false, chatRef: '', messageRef: '', title: '', snippet: '', timeLabel: '' });
const missingMessage: MessageView = Object.freeze({ schemaVersion: 1, found: false, messageRef: '', text: '', timeLabel: '', sequence: 0, outgoing: false, state: '',
  kind: '', fileLabel: '', sizeLabel: '', attachmentState: '', editable: false, edited: false, ...noQuote, sender: '', quotable: false, reactions: '', reactable: false, gapAbove: '', dayLabel: '' });
/** MSGR-14.10-DESKTOP: the attachment view of a transcript row (attachments.ts row()) and the revision its states move. */
export interface AttachmentRows {
  row(messageRef: string): Readonly<{ fileLabel: string; sizeLabel: string; state: string; voice?: boolean; video?: boolean; viewOnce?: 'unopened' | 'opened' }> | null;
  /** Moves only when the attachment state of one of `messageRefs` changed. */
  revision(messageRefs: readonly string[]): number;
}
/** MSGR-33.11-DESKTOP: the screenshot lock as this boundary reads it (screenshot-compose.ts searchLocks). */
export interface SearchLocks {
  /** One listed chat is locked now (builds no chat list). */
  ref(chatRef: string): boolean;
  /** The locked row refs among the listed chats; `list` (one build) is called only when something can be locked. */
  among(list: () => readonly ChatMember[]): ReadonlySet<string>;
  /** Moves whenever the lock may have moved, so a snapshot built before re-checks. */
  stamp(): unknown;
}
const noLocks: SearchLocks = Object.freeze({ ref: () => false, among: () => new Set<string>(), stamp: () => null });
const isRef = (v: string) => /^[0-9a-f]{32}$/.test(v);
const inRange = (index: number, max: number) => Number.isInteger(index) && index >= 0 && index < max;
const refused = () => new Error('search refused');
/** The local calendar day of `at` (yyyymmdd): every timeLabel() over a fixed message changes only when this does. */
const localDay = (at: number) => { const d = new Date(at); return d.getFullYear() * 10_000 + (d.getMonth() + 1) * 100 + d.getDate(); };

/** The message on one line, whitespace collapsed; a long one is cut to maxSnippet around the first query term it contains. */
export function snippet(text: string, query: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= maxSnippet) return line;
  const lower = line.toLowerCase();
  const first = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t !== '').map((t) => lower.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, Math.min(first - 30, line.length - maxSnippet));
  const lead = start > 0 ? '…' : '', room = maxSnippet - lead.length;
  const body = line.slice(start, start + room);
  return start + room < line.length ? `${lead}${body.slice(0, -1)}…` : `${lead}${body}`;
}

export function searchBoundary(search: () => MessageSearch, chats: () => Chats, now: () => number,
  receipts: () => Pick<Receipts, 'states' | 'revision'> | null = () => null, attachments: () => AttachmentRows | null = () => null,
  quotes: () => QuoteAuthors | null = () => null, own: () => string | null = () => null,
  profileRevision: () => number = () => 0,
  /** MSGR-33.11-DESKTOP: a listed chat LOCKED here (screenshot-lock.ts lockedConversation): no row, text or hit of it leaves this boundary. */
  locks: SearchLocks = noLocks,
  /** MSGR-23.7-DESKTOP: whether this account's own story (author, timestamp) is still held unexpired (stories.ts), for "Your story" vs "Story no longer available". */
  storyLive: (authorAci: string, timestamp: number) => boolean = () => false)
  : CapabilityHandlersFor<'search.run' | 'search.result' | 'messages.open' | 'messages.list'> {
  let results: readonly ResultView[] = [], transcript: readonly MessageView[] = [];
  // MSGR-33.11-DESKTOP: the lock stamp each snapshot was built under and the chat the transcript shows; a moved stamp re-checks the
  // snapshot before serving it, so a chat that locked after its open / search serves no further row or result.
  let resultsStamp: unknown = null, transcriptStamp: unknown = null, opened = '';
  const freshResults = () => {
    const s = locks.stamp();
    if (s === resultsStamp) return;
    resultsStamp = s;
    const shut = results.length ? locks.among(() => chats().members()) : null;
    if (shut?.size) results = results.map((r) => (shut.has(r.chatRef) ? missingResult : r)); // positions kept: the renderer indexes by them
  };
  const freshTranscript = () => {
    const s = locks.stamp();
    if (s === transcriptStamp) return;
    transcriptStamp = s;
    if (opened !== '' && locks.ref(opened)) { transcript = []; opened = ''; }
  };
  let built: { key: string; rows: readonly MessageView[] } | null = null, attached: { key: string; refs: ReadonlySet<string> } | null = null;
  const view = (hit: SearchHit, title: string, query: string, at: number): ResultView => ({ schemaVersion: 1, found: true, chatRef: hit.chatRef,
    messageRef: hit.messageRef, title, snippet: snippet(hit.text, query), timeLabel: timeLabel(hit.at, at) });
  return Object.freeze({
    'search.run': ({ text, chatRef }: { text: string; chatRef: string }) => {
      if (text.length > maxQueryLength || (chatRef !== '' && !isRef(chatRef))) throw refused();
      // MSGR-33.11-DESKTOP: the chat list is built ONCE per call; the locked chats are worked out from it once, not per hit.
      resultsStamp = locks.stamp();
      let members: readonly ChatMember[] | null = null;
      const shut = locks.among(() => (members = chats().members())); // builds only when something can be locked
      const rows: readonly { ref: string; title: string }[] = members === null ? chats().rows() : (members as readonly ChatMember[]).map((m) => m.row);
      const titles = new Map(rows.map((r) => [r.ref, r.title])), at = now();
      results = search().query(text, chatRef === '' ? {} : { chatRef }).flatMap((hit) => {
        const title = titles.get(hit.chatRef);
        return title === undefined || shut.has(hit.chatRef) ? [] : [view(hit, title, text, at)];
      }).slice(0, maxResults);
      return { schemaVersion: 1, count: results.length };
    },
    'search.result': ({ index }: { index: number }) => { freshResults(); return (inRange(index, maxResults) ? results[index] : undefined) ?? missingResult; },
    'messages.open': ({ chatRef, messageRef }: { chatRef: string; messageRef: string }) => {
      if (!isRef(chatRef) || (messageRef !== '' && !isRef(messageRef))) throw refused();
      transcript = []; opened = ''; transcriptStamp = locks.stamp();
      // MSGR-33.11-DESKTOP: a locked chat is answered found with NO row and no text; its revision moves with the lock, so the renderer re-asks.
      if (locks.ref(chatRef)) return chats().rows().some((r) => r.ref === chatRef) ? { schemaVersion: 1, found: true, count: 0, focus: -1, revision: 'locked', sequence: 0 }
        : { schemaVersion: 1, found: false, count: 0, focus: -1, revision: '', sequence: 0 };
      // MSGR-11.89-DESKTOP: the chat list is built ONCE per call (this runs every second): with quote attribution on, the one
      // members() build gives the row and is handed to quotes.ts views() / authors(); without it, rows() alone.
      const q = quotes(), members = q ? chats().members() : null, member = members?.find((m) => m.row.ref === chatRef);
      const row = members ? member?.row : chats().rows().find((r) => r.ref === chatRef), listed = row !== undefined, reactable = row?.kind === 'direct' || row?.kind === 'noteToSelf';
      const t = listed ? search().transcript(chatRef, messageRef === '' ? null : messageRef) : null;
      if (!t) return { schemaVersion: 1, found: false, count: 0, focus: -1, revision: '', sequence: 0 };
      // MSGR-14.10-DESKTOP: an attachment state change (downloaded, failed, retried) of a message in THIS window moves the
      // revision too; another chat's attachment activity does not, so an unchanged chat still fetches no rows.
      const r = receipts(), files = attachments(), at = now(), refs = t.messages.map((m) => m.messageRef);
      // MSGR-14.6-DESKTOP: own text messages still inside their 24 h edit window. Like the label day, how many there are is a
      // function of now, so it joins the clock part (day * 1000 + count, at most maxTranscript): a row leaving its window repaints.
      // The own attachment rows (never editable) are looked up only when the history or this window's attachments changed, so
      // the steady once-a-second poll reads no attachment record; it only compares each row's age against the window.
      const filesRevision = files ? `.${files.revision(refs)}` : '', attachedKey = `${chatRef} ${messageRef} ${t.revision}${filesRevision}`;
      if (attached === null || attached.key !== attachedKey) {
        attached = { key: attachedKey, refs: new Set(t.messages.filter((m) => m.outgoing && files?.row(m.messageRef)).map((m) => m.messageRef)) };
      }
      const attachedRefs = attached.refs;
      const editable = new Set(t.messages.filter((m) => m.outgoing && at - m.at < editWindowMs && !attachedRefs.has(m.messageRef)).map((m) => m.messageRef));
      // MSGR-14.4-DESKTOP: the window's quote views (only rows that quote); their attribution digest joins the revision.
      // Each row's `sender` (its SENDER, named by the same rule as a quote of it: the composer chip's attribution) too; in a
      // group the members' names can change with a sync, so their digest joins the revision as well.
      const quoted = t.messages.some((m) => !!m.quote);
      const views = !quoted ? null : q && member && members ? q.views(member, t.messages.map((m) => m.quote ?? null), members) : t.messages.map((m) => (m.quote ? unavailable : noQuote));
      const authors = q && member && members ? q.authors(member, t.messages.map((m) => m.id), members) : null, group = member?.row.kind === 'group';
      // MSGR-23.7-DESKTOP: a story reply's quote words (read time: the own story's expiry moves them with no history write) join the digest.
      // MSGR-11.276-DESKTOP nit 1: storyLive is asked at most once per DISTINCT story per call (a memo local to this call). The one read per distinct story
      // per poll is DECLINED: the stored list has no write epoch (stories.ts row() decline, MSGR-11.274 nit 6) and a memo across polls would miss an expiry repaint.
      const lives = new Map<string, boolean>(), live = (a: string, ts: number) => { const k = `${a}\0${ts}`; let v = lives.get(k); if (v === undefined) lives.set(k, v = storyLive(a, ts)); return v; };
      const storyViews = t.messages.map((m) => (m.story ? storyQuoteView(m, live) : null)), storied = storyViews.some((v) => v !== null);
      const said = views || storied || (authors && group) ? `.${createHash('sha256').update([...(views ?? []).map((v) => `${v.quoteState}\0${v.quoteSender}`),
        ...storyViews.flatMap((v) => (v ? [`${v.quoteSender}\0${v.quoteText}`] : [])), ...(group ? authors ?? [] : [])].join('\0'), 'utf8').digest('hex').slice(0, 12)}` : '';
      // MSGR-11.82-DESKTOP: only this window's own messages' receipt revision, so another chat's receipt rebuilds nothing here.
      const receiptsRevision = r ? `.${r.revision(t.messages.filter((m) => m.outgoing).map((m) => m.id))}` : '';
      // MSGR-15.18-DESKTOP: a decrypted profile change (names in sender / quote attribution) joins once profiles moved.
      const profiles = profileRevision(), profilesRevision = profiles ? `.${profiles}` : '';
      const revision = `${t.revision}.${localDay(at) * 1000 + editable.size}${receiptsRevision}${filesRevision}${said}${profilesRevision}`;
      const me = own() ?? '', key = `${chatRef} ${messageRef} ${revision} ${me}`;
      if (built === null || built.key !== key) {
        // MSGR-14.2-DESKTOP: an outgoing row's receipt state (sent / delivered / read); '' for incoming rows.
        const own = t.messages.filter((m) => m.outgoing), states = r?.states(own.map((m) => m.id)) ?? own.map(() => 'sent' as const);
        const stateOf = new Map(own.map((m, i) => [m.messageRef, states[i] ?? 'sent']));
        // MSGR-34.3-DESKTOP: each row's gap tier and day label (time-gaps.ts), once per build: they depend only on the window's
        // send times, the message before it and the label day (all already in the revision).
        const gaps = timeGapRows(t.messages, t.before, at);
        built = { key, rows: Object.freeze(t.messages.map((m, i): MessageView => {
          const gap = gaps[i] as { gapAbove: string; dayLabel: string };
          // MSGR-14.9-DESKTOP: a timer-change system row: kind `system`, its sentence as the text, nothing to quote, edit or react to.
          // MSGR-15.6-DESKTOP: a notice row ("You added Mara") is the same kind, its stored sentence the text.
          const sentence = typeof m.system === 'number' ? systemRowText(m.system) : typeof m.notice === 'string' ? m.notice : null;
          if (sentence !== null) return Object.freeze({ ...missingMessage, found: true, messageRef: m.messageRef, text: sentence, timeLabel: timeLabel(m.at, at), sequence: m.sequence, kind: 'system', ...gap });
          const file = files?.row(m.messageRef) ?? null, receiptState = stateOf.get(m.messageRef) ?? 'sent';
          return Object.freeze({ schemaVersion: 1, found: true, messageRef: m.messageRef, text: m.text, timeLabel: timeLabel(m.at, at), sequence: m.sequence, outgoing: m.outgoing,
            state: m.outgoing ? (m.sending === true && receiptState === 'sent' ? 'sending' : receiptState) : '',
            // MSGR-14.14-DESKTOP: a view-once row is kind `viewOnce` (never voice / video / attachment); its state is unopened | opened once the file is ready, else the file's own state
            kind: file?.viewOnce ? 'viewOnce' : file?.voice && m.quotable && (!m.outgoing || file.state === 'sent') ? 'voice' : file?.video ? 'video' : file ? 'attachment' : 'text', fileLabel: file?.fileLabel ?? '', sizeLabel: file?.sizeLabel ?? '',
            attachmentState: file?.viewOnce === 'opened' ? 'opened' : file?.viewOnce && file.state === 'ready' ? 'unopened' : file?.state ?? '',
            editable: editable.has(m.messageRef), edited: m.edited === true, ...(storyViews[i] ?? views?.[i] ?? noQuote), sender: authors?.[i] ?? '', quotable: m.quotable,
            reactions: reactionsValue(summarize(m.reactions, me)), reactable, ...gap });
        })) };
      }
      transcript = built.rows; opened = chatRef;
      return { schemaVersion: 1, found: true, count: transcript.length, focus: t.focus, revision, sequence: t.sequence };
    },
    'messages.list': ({ index }: { index: number }) => { freshTranscript(); return (inRange(index, maxTranscript) ? transcript[index] : undefined) ?? missingMessage; },
  });
}
