import type { Chats, ChatMember, ChatRow, PickerContact } from './chats.js';
import type { CapabilityContract, CapabilityHandlersFor } from './security.js';
import { calendarBucket } from './calendar-days.js';
import type { NotifyLevel } from './chat-mute.js';
import { notifyWords } from './chat-mute-security.js';

/**
 * The chat list capabilities (MSGR-13.2-DESKTOP), reached only through dispatchCapability(). They return no aci, number,
 * number hash, username of a titled conversation, conversation id, profile/group key or other key: a row is its title
 * (empty when the phone has none; the renderer shows "Unknown"), kind, `onTop` (pinned), a time label, the unread count,
 * the mention flag, a one-line draft preview, an opaque `ref`, (MSGR-19.3-DESKTOP) an opaque per-launch `activity` token and
 * (MSGR-22.5-DESKTOP) the boolean `composing`: the direct peer is typing and may show it now (typing.ts rowRefs(); no name or
 * aci; not named `typing`, since no capability field may contain "pin", as privacy.status's `indicators`); MSGR-22.3-DESKTOP:
 * the REQUIRED string `composingPhrase`, '' for a direct or idle row, a typing group row's copy ("Ines is typing", "Ines and
 * Jonas are typing", "3 people are typing": first names only, never an aci); MSGR-30.3-DESKTOP: the REQUIRED boolean `verified`, on a row
 * and on a picker contact: the contact's safety number is marked verified now (safety-numbers.ts verifiedPeers(), ONE read for the direct
 * rows' peers and the contacts together; no aci or key crosses). Only a DIRECT row with a peer can be verified: a group, Note to Self, a
 * missing row, an unavailable reader and a reader that throws are all false. It is digested into chats.status's revision, so a
 * verification change (here, the phone, a superseding verify or a safety number change) moves the revision once.
 *   - chats.status: linked, how many rows / message requests / picker contacts, and a `revision` that changes whenever
 *     anything a row or the picker shows changes, or a row's activity token moves (MSGR-19.3-DESKTOP: the renderer
 *     refetches rows only then, and its in-app notifications look for new messages only then);
 *   - chats.list {index}: one row (pinned first, then newest) of the latest status snapshot, found: false outside it;
 *   - chats.contact {index}: one New message picker contact of that snapshot as its display name and opaque contact ref
 *     only, found: false outside it;
 *   - chats.start {ref}: opens the conversation of the contact offered under that ref NOW (the existing thread, else
 *     exactly one new one) and returns its row's ref; a ref no longer offered starts nothing. The only write; it sends
 *     nothing (no search query or lookup leaves the machine).
 * Each chats.status derives the list ONCE (one store read, one sort) and keeps it as the snapshot that the following
 * chats.list / chats.contact calls index into, so reading N rows costs one derivation, not N, and the indices are those
 * of the revision the renderer just saw. A start drops the snapshot (the next read derives a fresh one), and so does an unlink
 * or wipe (MSGR-11.71-DESKTOP: a linked snapshot is never served once this computer is no longer linked).
 */
export const maxListedChats = 500, maxPickerContacts = 1000;
const maxPreview = 80;
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');
/** Local time: "HH:MM" today (or ahead of us), "Yesterday", a weekday within the week, else "Mon D" (+ ", YYYY" if not this year).
 * MSGR-34.4-DESKTOP: the cutoffs are calendar-days.ts calendarBucket(), their one owner. */
export function timeLabel(at: number | null, now: number): string {
  if (at === null) return '';
  const d = new Date(at), { bucket, otherYear } = calendarBucket(at, now);
  if (bucket === 'today') return `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (bucket === 'yesterday') return 'Yesterday';
  if (bucket === 'days2to6') return days[d.getDay()] ?? '';
  return `${months[d.getMonth()] ?? ''} ${d.getDate()}${otherYear ? `, ${d.getFullYear()}` : ''}`;
}
/** The draft's first non-empty line, whitespace collapsed, at most maxPreview characters. */
const preview = (text: string) => {
  const line = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).find((l) => l !== '') ?? '';
  return line.length > maxPreview ? `${line.slice(0, maxPreview - 1)}…` : line;
};
type ListView = CapabilityContract['chats.list']['response'];
const view = (r: ChatRow, now: number, activity: number, phrase: string | undefined, verified: boolean, allowsShots: boolean, locked: boolean, redacted: boolean, notify: NotifyLevel): ListView => ({ schemaVersion: 1, found: true, ref: r.ref, title: r.title,
  kind: r.kind, onTop: r.pinned, timeLabel: timeLabel(r.lastActivityAt, now), unreadCount: r.unreadCount, mentioned: r.mentioned, draftPreview: locked || redacted ? '' : preview(r.draft), activity,
  composing: !locked && phrase !== undefined, composingPhrase: locked ? '' : phrase ?? '', verified, allowsShots, locked, notify });
const missing: ListView = Object.freeze({ schemaVersion: 1, found: false, ref: '', title: '', kind: '', onTop: false, timeLabel: '', unreadCount: 0,
  mentioned: false, draftPreview: '', activity: 0, composing: false, composingPhrase: '', verified: false, allowsShots: false, locked: false, notify: 'all' });
/**
 * MSGR-33.11-DESKTOP: screenshot-lock.ts lockedConversation() (main process only): whether a listed chat is LOCKED now (its requirement
 * applies and this computer cannot block screenshots). Each row carries the REQUIRED boolean `locked` (false only when no reader is
 * composed or a row has no member; a reader that throws reads LOCKED: fail closed), digested into the revision. A locked row's draft
 * preview is withheld (''), so the renderer shows only its own "Locked: screenshots allowed" copy. MSGR-33.12-DESKTOP: the optional
 * `redacted` reader (screenshot-lock.ts requires(): the requirement applies, locked OR protected) withholds the draft preview too, since
 * the list stays visible while the window's content protection is off; a reader that throws withholds it (fail closed).
 * MSGR-11.269 nit 3: a LOCKED row's typing is withheld the same way (composing false, composingPhrase ''), so typing never replaces the
 * lock copy; the revision digest already covers the rows, so typing in a locked row moves none.
 */
export type ChatsLocked = (member: ChatMember) => boolean;
/**
 * MSGR-16.7-DESKTOP: chat-mute-compose.ts notify() (main process only): what a listed chat does with an incoming message NOW (all | mentions | muted),
 * read at derive time on `now`, so a timed mute's end shows on the next poll with no timer. Each row carries the REQUIRED closed word `notify`
 * (a missing reader reads `all`; a reader that throws or answers off the closed words reads `muted`: fail toward no alert), digested into the revision.
 */
export type ChatsNotify = (member: ChatMember) => NotifyLevel;
/** MSGR-22.5-DESKTOP: the typing service's chat-list read (MSGR-22.3-DESKTOP: typing.ts rowViews(), ref -> group phrase or ''). */
export type ChatsTyping = Readonly<{ rowViews(members?: readonly ChatMember[]): ReadonlyMap<string, string> }>;
/** MSGR-30.3-DESKTOP: safety-numbers.ts verifiedPeers() (main process only): the subset of the asked acis whose safety number is marked verified now. */
export type ChatsVerified = Readonly<{ verifiedPeers(acis: readonly string[]): ReadonlySet<string> }>;
/**
 * MSGR-33.8-DESKTOP: profile.ts allowsShots() (main process only): the subset of the asked acis whose stored profile carries the "allow
 * screenshots" flag. derive() asks ONCE, for the same deduped acis as verifiedPeers(); only a DIRECT row's peer or a picker contact can
 * show it (a group, Note to Self, a missing row, a reader that throws or answers anything but a Set show nobody). Digested into the revision.
 */
export type ChatsShots = Readonly<{ allowsShots(acis: readonly string[]): ReadonlySet<string> }>;
/** 32-bit FNV-1a: a change detector over what the rows show, not a secret. */
const fnv = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return h; };
const inRange = (index: number, max: number) => Number.isInteger(index) && index >= 0 && index < max;

type SnapshotContact = PickerContact & Readonly<{ verified: boolean; allowsShots: boolean }>;
type Snapshot = { linked: boolean; rows: readonly ListView[]; requests: number; contacts: readonly SnapshotContact[]; revision: number };

export function chatsBoundary(chats: () => Chats, now: () => number, profileRevision: () => number = () => 0,
  typing: () => ChatsTyping | null = () => null, verified: () => ChatsVerified | null = () => null,
  shots: () => ChatsShots | null = () => null, locked: () => ChatsLocked | null = () => null,
  redacted: () => ChatsLocked | null = () => null, notify: () => ChatsNotify | null = () => null): CapabilityHandlersFor<'chats.status' | 'chats.list' | 'chats.contact' | 'chats.start'> {
  let snapshot: Snapshot | null = null, tokens = 0;
  // MSGR-19.3-DESKTOP: a row's `activity` is an opaque per-launch token, never a time: it takes the next number whenever
  // the row's latest activity time moves (rows that moved together numbered oldest first), so the renderer can see which
  // rows moved and in what order without a clock-relative label or a stored timestamp crossing IPC.
  const marks = new Map<string, { at: number | null; token: number }>();
  const activityOf = (listed: readonly ChatRow[]): number[] => {
    const refs = new Set(listed.map((r) => r.ref));
    for (const ref of marks.keys()) if (!refs.has(ref)) marks.delete(ref);
    const moved = listed.filter((r) => r.lastActivityAt !== null && marks.get(r.ref)?.at !== r.lastActivityAt)
      .sort((a, b) => (a.lastActivityAt as number) - (b.lastActivityAt as number));
    for (const r of moved) marks.set(r.ref, { at: r.lastActivityAt, token: ++tokens });
    return listed.map((r) => marks.get(r.ref)?.token ?? 0);
  };
  const derive = (): Snapshot => {
    const o = chats().overview(), at = now(), listed = o.rows.slice(0, maxListedChats), activity = activityOf(listed);
    // MSGR-22.5-DESKTOP: rows carry `composing`, so a typing change moves the revision exactly when a row's shown state changes
    // (a repeated start, or typing in a row that may not show it, moves nothing). Unavailable = nobody is typing (fail closed).
    // MSGR-22.3-DESKTOP: a group row's phrase is in the row too, so its change (a second typer) moves the revision once.
    let typingViews: ReadonlyMap<string, string> = new Map();
    // MSGR-11.213-DESKTOP nit 2: the members overview() already built, so a poll while anyone types builds the list ONCE.
    try { typingViews = typing()?.rowViews(o.members) ?? typingViews; } catch { /* fail closed */ }
    // MSGR-30.3-DESKTOP: ONE verifiedPeers() read for the direct rows' peers and the picker contacts (never a second chat-list build), so a
    // verification change moves the digest below exactly once. A group or Note to Self row has no aci here and is never verified, and an
    // unavailable reader verifies nobody (fail closed).
    const directAci = (i: number): string | null => (listed[i]?.kind === 'direct' ? o.members[i]?.aci ?? null : null);
    const contactAcis = o.contactAcis.slice(0, maxPickerContacts);
    let verifiedAcis: ReadonlySet<string> = new Set();
    try {
      // MSGR-11.243-DESKTOP nit 3: a peer who is a direct row AND a picker contact is asked once (the answer is a Set, so rows, contacts
      // and the revision are unchanged), so each peer is evaluated once per poll.
      const answer = verified()?.verifiedPeers([...new Set([...listed.flatMap((_, i) => directAci(i) ?? []), ...contactAcis])]);
      if (answer instanceof Set) verifiedAcis = answer;
    } catch { /* nobody verified */ }
    // MSGR-33.8-DESKTOP: ONE allowsShots() read over the same deduped acis; a reader that throws or answers anything but a Set shows nobody.
    let shotsAcis: ReadonlySet<string> = new Set();
    try {
      const answer = shots()?.allowsShots([...new Set([...listed.flatMap((_, i) => directAci(i) ?? []), ...contactAcis])]);
      if (answer instanceof Set) shotsAcis = answer;
    } catch { /* nobody shows the dot */ }
    // MSGR-33.11-DESKTOP: each row's lock, from the main-process rule over the member the row was built from; a throwing rule reads LOCKED.
    const ruleOf = (read: ChatsLocked | null, i: number): boolean => { const m = o.members[i]; if (!read || !m) return false; try { return read(m); } catch { return true; } };
    const isLocked = locked(), isRedacted = redacted(), readNotify = notify();
    const notifyOf = (i: number): NotifyLevel => { const m = o.members[i]; if (!readNotify || !m) return 'all'; try { const w = readNotify(m); return (notifyWords as readonly unknown[]).includes(w) ? w : 'muted'; } catch { return 'muted'; } };
    const rows = listed.map((r, i) => { const aci = directAci(i);
      return view(r, at, activity[i] ?? 0, typingViews.get(r.ref), aci !== null && verifiedAcis.has(aci), aci !== null && shotsAcis.has(aci), ruleOf(isLocked, i), ruleOf(isRedacted, i), notifyOf(i)); }), requests = o.requests;
    const contacts = o.contacts.slice(0, maxPickerContacts).map((c, i): SnapshotContact =>
      Object.freeze({ ...c, verified: verifiedAcis.has(contactAcis[i] ?? ''), allowsShots: shotsAcis.has(contactAcis[i] ?? '') }));
    // MSGR-19.3-DESKTOP: rows carry the activity token, so a message that leaves a row looking the same (the same minute, an
    // unread count read back to where it was) still moves the revision once.
    snapshot = { linked: o.linked, rows, requests, contacts, revision: fnv(JSON.stringify([rows, requests, contacts, profileRevision()])) };
    return snapshot;
  };
  // MSGR-11.71-DESKTOP: a linked snapshot no longer holds once this computer is unlinked (an unlink or wipe resets the link):
  // it is dropped at once, so chats.list / chats.contact answer found: false without waiting for the next chats.status. The
  // check is the cheap link-state read only (no store read, no derive), so reading N rows still costs one derivation.
  const stillLinked = () => { try { return chats().linked(); } catch { return false; } };
  const current = () => {
    if (snapshot !== null && snapshot.linked && !stillLinked()) snapshot = null;
    return snapshot ?? derive();
  };
  return Object.freeze({
    'chats.status': () => {
      const s = derive();
      return { schemaVersion: 1, linked: s.linked, rows: s.rows.length, requests: s.requests, contacts: s.contacts.length, revision: s.revision };
    },
    'chats.list': ({ index }: { index: number }) => (inRange(index, maxListedChats) ? current().rows[index] : undefined) ?? missing,
    'chats.contact': ({ index }: { index: number }) => {
      const contact = inRange(index, maxPickerContacts) ? current().contacts[index] : undefined;
      return contact ? { schemaVersion: 1, found: true, ref: contact.ref, name: contact.name, verified: contact.verified, allowsShots: contact.allowsShots }
        : { schemaVersion: 1, found: false, ref: '', name: '', verified: false, allowsShots: false };
    },
    'chats.start': async ({ ref }: { ref: string }) => {
      const row = await chats().start(ref);
      if (row !== null) snapshot = null;
      return { schemaVersion: 1, started: row !== null, ref: row ?? '' };
    },
  });
}
