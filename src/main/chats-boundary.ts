import type { Chats, ChatRow } from './chats.js';
import type { CapabilityContract, CapabilityHandlersFor } from './security.js';

/**
 * The chat list capabilities (MSGR-13.2-DESKTOP), reached only through dispatchCapability(). They return no aci, number,
 * number hash, username of a titled conversation, conversation id, profile/group key or other key: a row is its title
 * (empty when the phone has none; the renderer shows "Unknown"), kind, `onTop` (pinned), a time label, the unread count,
 * the mention flag, a one-line draft preview and an opaque `ref`.
 *   - chats.status: linked, how many rows / message requests / picker contacts, and a `revision` that changes whenever
 *     anything a row shows changes (the renderer refetches rows only then);
 *   - chats.list {index}: one row (pinned first, then newest), found: false outside the list;
 *   - chats.contact {index}: one New message picker contact as its display name only, found: false outside the list;
 *   - chats.start {index}: opens that picker contact's conversation (the existing thread, else exactly one new one) and
 *     returns its row's ref. The only write; it sends nothing (no search query or lookup leaves the machine).
 */
export const maxListedChats = 500, maxPickerContacts = 1000;
const maxPreview = 80;
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
/** Local time: "HH:MM" today (or ahead of us), "Yesterday", a weekday within the week, else "D Mon" (+ year if not this year). */
export function timeLabel(at: number | null, now: number): string {
  if (at === null) return '';
  const d = new Date(at), today = new Date(now);
  const daysAgo = Math.round((midnight(today) - midnight(d)) / 86_400_000);
  if (daysAgo <= 0) return `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (daysAgo === 1) return 'Yesterday';
  if (daysAgo < 7) return days[d.getDay()] ?? '';
  return `${d.getDate()} ${months[d.getMonth()] ?? ''}${d.getFullYear() === today.getFullYear() ? '' : ` ${d.getFullYear()}`}`;
}
/** The draft's first non-empty line, whitespace collapsed, at most maxPreview characters. */
const preview = (text: string) => {
  const line = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).find((l) => l !== '') ?? '';
  return line.length > maxPreview ? `${line.slice(0, maxPreview - 1)}…` : line;
};
type ListView = CapabilityContract['chats.list']['response'];
const view = (r: ChatRow, now: number): ListView => ({ schemaVersion: 1, found: true, ref: r.ref, title: r.title, kind: r.kind, onTop: r.pinned,
  timeLabel: timeLabel(r.lastActivityAt, now), unreadCount: r.unreadCount, mentioned: r.mentioned, draftPreview: preview(r.draft) });
const missing: ListView = Object.freeze({ schemaVersion: 1, found: false, ref: '', title: '', kind: '', onTop: false, timeLabel: '', unreadCount: 0,
  mentioned: false, draftPreview: '' });
/** 32-bit FNV-1a: a change detector over what the rows show, not a secret. */
const fnv = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return h; };
const inRange = (index: number, max: number) => Number.isInteger(index) && index >= 0 && index < max;

export function chatsBoundary(chats: () => Chats, now: () => number): CapabilityHandlersFor<'chats.status' | 'chats.list' | 'chats.contact' | 'chats.start'> {
  return Object.freeze({
    'chats.status': () => {
      const o = chats().overview(), at = now(), rows = o.rows.slice(0, maxListedChats).map((r) => view(r, at)), requests = o.requests;
      const contacts = o.contacts.slice(0, maxPickerContacts);
      return { schemaVersion: 1, linked: o.linked, rows: rows.length, requests, contacts: contacts.length,
        revision: fnv(JSON.stringify([rows, requests, contacts])) };
    },
    'chats.list': ({ index }: { index: number }) => {
      const row = inRange(index, maxListedChats) ? chats().rows()[index] : undefined;
      return row ? view(row, now()) : missing;
    },
    'chats.contact': ({ index }: { index: number }) => {
      const contact = inRange(index, maxPickerContacts) ? chats().contacts()[index] : undefined;
      return contact ? { schemaVersion: 1, found: true, name: contact.name } : { schemaVersion: 1, found: false, name: '' };
    },
    'chats.start': async ({ index }: { index: number }) => {
      const ref = inRange(index, maxPickerContacts) ? await chats().start(index) : null;
      return { schemaVersion: 1, started: ref !== null, ref: ref ?? '' };
    },
  });
}
