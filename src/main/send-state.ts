import { messageIdPrefix } from './messages.js';
import { readMessagesProgress } from './messages-progress.js';
import type { Mailbox, OutboxEntry } from './outbox.js';
import type { Ready } from './sync.js';

/**
 * Whether the relay has acknowledged this account's own messages yet (MSGR-14.25-DESKTOP), for messages.list's `pending`
 * state: the renderer shows a sent message at once (compose.js's optimistic bubble) and its bubble reaches `sent` only once
 * the relay answered. Pure reads of what messages.ts and outbox.ts already persist; nothing is written, sent or logged.
 *   - An own message <own aci>:<timestamp> is UNACKNOWLEDGED while messages.ts still retains it unsealed (profile/messages
 *     `outbound`: offline, held for a changed safety number, waiting for a bundle), or while one of its text outbox entries
 *     (message-<timestamp>-<n> / message-group-<timestamp>-<n>, the ids messages.ts mints) is `pending`, or parked with none
 *     of them `sent` (a 409/410 whose corrected re-send has not been answered yet; a refused send never was acknowledged).
 *   - Everything else is acknowledged: an entry answered 200, and an old message whose sent entry left the bounded outbox
 *     history (outbox.ts keeps every pending and parked entry, so nothing unacknowledged can age out).
 * The outbox is served from outbox.ts's in-memory copy; the progress record is one store read per messages.open.
 */
const textEntry = new RegExp(`^${messageIdPrefix}(?:group-)?(\\d+)-\\d+$`);

/** The timestamps of own messages the relay has not acknowledged (see above). */
export function unackedTimestamps(entries: readonly OutboxEntry[], retained: readonly { timestamp: number }[]): ReadonlySet<number> {
  const seen = new Map<number, { pending: boolean; parked: boolean; sent: boolean }>();
  for (const e of entries) {
    const m = textEntry.exec(e.id);
    if (!m || Number(m[1]) !== e.timestamp) continue;
    const s = seen.get(e.timestamp) ?? { pending: false, parked: false, sent: false };
    s[e.state] = true; seen.set(e.timestamp, s);
  }
  const out = new Set(retained.map((o) => o.timestamp));
  for (const [ts, s] of seen) if (s.pending || (s.parked && !s.sent)) out.add(ts);
  return out;
}

export interface UnackedPorts {
  /** This account's aci while linked, else null. */
  own(): string | null;
  mailbox(): Pick<Mailbox, 'outbox'> | null;
  store(): Pick<Ready['store'], 'get'> | null;
}
/**
 * The composition main.ts hands search-boundary.ts: a test over own message ids (<own aci>:<timestamp>), true while the
 * relay has not acknowledged that message; null when unlinked or anything is unreadable (the rows then carry their receipt
 * state alone, as before this ticket).
 */
export function createUnacked(ports: UnackedPorts): () => ((id: string) => boolean) | null {
  return () => {
    const own = ports.own(), mailbox = ports.mailbox(), store = ports.store();
    if (!own || !mailbox || !store) return null;
    let waiting: ReadonlySet<number>;
    try { waiting = unackedTimestamps(mailbox.outbox(), readMessagesProgress(store).outbound); } catch { return null; }
    const prefix = `${own}:`;
    return (id: string) => id.startsWith(prefix) && waiting.has(Number(id.slice(prefix.length)));
  };
}
