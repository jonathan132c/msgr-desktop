import { callOutcomes, type CallOutcome, type CallRecord } from './call.js';
import { timeLabel } from './chats-boundary.js';
import type { Chats, ChatsStore } from './chats.js';
import { messageRef } from './search.js';
import type { MessageSearch } from './search-api.js';

/**
 * MSGR-15.15-DESKTOP: the call history, main process only, pure over injected ports (no electron import; nothing logs). ONE sealed
 * record of the encrypted device store: inbox/call-history, exactly {format: msgr-call-history/1, entries, seen}. `entries` holds at most
 * maxCallHistory calls (one per callId: call.ts hears each terminal transition once); an evicted, expired or deleted entry's callId moves
 * to `seen` (at most maxSeenCalls callIds, nothing else), so a re-delivered invite of a recorded call never rings, records or busies again.
 * An absent record reads as empty; an off-schema one fails closed (`unavailable`) and is never overwritten. Writes are serialized, and the
 * record goes with the store on unlink (wipe.ts) and is dropped from memory by release().
 *   - record(event) is idempotent per callId: the id joins the in-memory known set SYNCHRONOUSLY (a racing duplicate offer is dropped before
 *     the write lands), then, on the serial chain, a MISSED call of a listed direct chat writes ONE search.ts `notice` row under the
 *     deterministic id system-call:<callId> ("Missed voice call" / "Missed video call"; expiring with the chat's disappearing timer when one
 *     is set), moves the chat row up (recordConversationActivity, unread unchanged) and LAST seals the entry: the commit point, so a crash
 *     replays only idempotent steps (search.ts never stores a known or tombstoned id again). Every other outcome writes only the entry.
 *   - view() lists the unexpired entries of chats listed now, newest first: label, time label, outcome word and the chat's opaque row ref
 *     (never an aci, callId, conversation id or SDP). A missed call's messageRef opens its system row while that row is live, else ''.
 *   - forgetConversation(id) (a deleted chat, inside chat-actions.ts's journalled purge) and sweep(now) (disappearing.ts) drop entries and keep
 *     their callIds in `seen`. Account sync never writes here: msgr-ios's linked-account-state inventory has no call-history event.
 */
export const callHistoryNamespace = 'inbox', callHistoryRecordId = 'call-history', callHistoryFormat = 'msgr-call-history/1';
export const maxCallHistory = 500, maxSeenCalls = 1024;
export const missedCopy = Object.freeze({ voice: 'Missed voice call', video: 'Missed video call' });

export type CallEntry = Readonly<{ callId: string; peerAci: string; conversationId: string | null; direction: 'incoming' | 'outgoing'; video: boolean;
  outcome: CallOutcome; startedAt: number; connectedAt: number | null; endedAt: number | null; expiresAt: number | null }>;
type Stored = { entries: CallEntry[]; seen: string[] };
/** One visible row (main process); `peerAci` and `conversationId` never reach a boundary. */
export type CallHistoryRow = Readonly<{ chatRef: string; messageRef: string; title: string; label: string; timeLabel: string; outcome: CallOutcome;
  direction: 'incoming' | 'outgoing'; video: boolean }>;
export type CallHistoryView = Readonly<{ state: 'ready' | 'unavailable'; rows: readonly CallHistoryRow[]; revision: number }>;
export interface CallHistoryPorts {
  /** The open device store, or null (closed, wiping). */
  store(): ChatsStore | null;
  linked(): boolean;
  now(): number;
  chats(): Pick<Chats, 'members' | 'activity' | 'recordConversationActivity'>;
  search(): Pick<MessageSearch, 'recordMessageHistory' | 'holds'> | null;
}
export interface CallHistoryService {
  /** Idempotent per callId; never throws (a failed write forgets the id so a replay completes it). */
  record(event: CallRecord): void;
  /** True for a callId that has an entry or a tombstone (false when unlinked, closed or unreadable). */
  known(callId: string): boolean;
  view(): CallHistoryView;
  forgetConversation(conversationId: string): Promise<void>;
  sweep(now: number): Promise<void>;
  release(): void;
  settled(): Promise<void>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, fields: readonly string[]) => { const k = Object.keys(v); return k.length === fields.length && fields.every((f, i) => k[i] === f); };
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const timeOrNull = (v: unknown): v is number | null => v === null || time(v);
const entryFields = ['callId', 'peerAci', 'conversationId', 'direction', 'video', 'outcome', 'startedAt', 'connectedAt', 'endedAt', 'expiresAt'] as const;
const validEntry = (v: unknown): v is CallEntry => isObject(v) && keysAre(v, entryFields) && uuid(v.callId) && uuid(v.peerAci)
  && (v.conversationId === null || (typeof v.conversationId === 'string' && v.conversationId.length > 0 && v.conversationId.length <= 128))
  && (v.direction === 'incoming' || v.direction === 'outgoing') && typeof v.video === 'boolean' && (callOutcomes as readonly unknown[]).includes(v.outcome)
  && time(v.startedAt) && timeOrNull(v.connectedAt) && timeOrNull(v.endedAt) && timeOrNull(v.expiresAt);
/** The stored record: undefined when absent, null when off-schema. */
function read(store: ChatsStore): Stored | undefined | null {
  const v = store.get(callHistoryNamespace, callHistoryRecordId);
  if (v === undefined) return undefined;
  if (!isObject(v) || !keysAre(v, ['format', 'entries', 'seen']) || v.format !== callHistoryFormat || !Array.isArray(v.entries) || !Array.isArray(v.seen)
    || v.entries.length > maxCallHistory || v.seen.length > maxSeenCalls || !v.entries.every(validEntry) || !v.seen.every(uuid)) return null;
  const ids = [...(v.entries as CallEntry[]).map((e) => e.callId), ...(v.seen as string[])];
  return new Set(ids).size === ids.length ? { entries: v.entries as CallEntry[], seen: v.seen as string[] } : null;
}
const validEvent = (e: unknown): e is CallRecord => isObject(e) && uuid(e.callId) && uuid(e.peerAci) && (e.direction === 'incoming' || e.direction === 'outgoing')
  && typeof e.video === 'boolean' && (callOutcomes as readonly unknown[]).includes(e.outcome) && time(e.startedAt) && timeOrNull(e.connectedAt) && timeOrNull(e.endedAt);

const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
/** The row's words (msgr-ios CallHistoryModel.detail); the duration is connectedAt..endedAt. */
export function callLabel(e: Pick<CallEntry, 'direction' | 'video' | 'outcome' | 'connectedAt' | 'endedAt'>): string {
  const kind = e.video ? 'video' : 'voice', head = `${e.direction === 'incoming' ? 'Incoming' : 'Outgoing'} ${kind} call`;
  switch (e.outcome) {
    case 'completed': return `${head} · ${clock((e.endedAt ?? 0) - (e.connectedAt ?? 0))}`;
    case 'declined': return `${head} · Declined`;
    case 'missed': return missedCopy[kind];
    case 'unanswered': return `${head} · No answer`;
    case 'busy': return `${head} · Busy`;
    default: return `${head} · Failed`;
  }
}
const digest = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return h; };

export function createCallHistory(ports: CallHistoryPorts): CallHistoryService {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  /** The callIds with an entry or a tombstone, for the store they were read from. */
  let known: { store: ChatsStore; ids: Set<string> } | null = null;
  const store = () => { try { return ports.linked() ? ports.store() : null; } catch { return null; } };
  const readable = (s: ChatsStore): Stored | undefined | null => { try { return read(s); } catch { return null; } };
  const ids = (s: ChatsStore): Set<string> | null => {
    if (known?.store === s) return known.ids;
    const r = readable(s);
    if (r === null) return null;
    known = { store: s, ids: new Set([...(r?.entries ?? []).map((e) => e.callId), ...(r?.seen ?? [])]) };
    return known.ids;
  };
  /** Seals the stored record with `entries`, newest first; the entries past the cap and the oldest tombstones past theirs are dropped. */
  const seal = async (s: ChatsStore, entries: CallEntry[], seen: string[]) => {
    const kept = [...entries].sort((a, b) => b.startedAt - a.startedAt || (a.callId < b.callId ? -1 : 1)).slice(0, maxCallHistory);
    const dropped = entries.filter((e) => !kept.includes(e)).map((e) => e.callId);
    const tombstones = [...seen, ...dropped].slice(-maxSeenCalls);
    await s.put(callHistoryNamespace, callHistoryRecordId, { format: callHistoryFormat, entries: kept, seen: tombstones });
  };
  async function write(s: ChatsStore, event: CallRecord) {
    if (readable(s) === null) throw new Error('call history unreadable'); // refused BEFORE any system row is written
    const member = ports.chats().members().find((m) => m.row.kind === 'direct' && m.aci === event.peerAci) ?? null;
    const expiresAt = member && member.timerSeconds > 0 ? event.startedAt + member.timerSeconds * 1000 : null;
    if (event.outcome === 'missed' && member) {
      const kind = event.video ? 'video' : 'voice';
      await ports.search()?.recordMessageHistory([{ conversationId: member.id, id: `system-call:${event.callId}`, at: event.startedAt, outgoing: false, text: '', expiresAt,
        notice: missedCopy[kind] }]);
      const before = ports.chats().activity(member.id);
      await ports.chats().recordConversationActivity(member.id, { at: event.startedAt, unreadCount: before?.unreadCount ?? 0, mentioned: before?.mentioned ?? false });
    }
    const stored = readable(s);
    if (stored === null) throw new Error('call history unreadable');
    const entry: CallEntry = Object.freeze({ callId: event.callId, peerAci: event.peerAci, conversationId: member?.id ?? null, direction: event.direction, video: event.video,
      outcome: event.outcome, startedAt: event.startedAt, connectedAt: event.connectedAt, endedAt: event.endedAt, expiresAt });
    await seal(s, [...(stored?.entries ?? []), entry], stored?.seen ?? []);
  }
  return Object.freeze({
    record: (event: CallRecord) => {
      const s = store();
      if (!s || !validEvent(event)) return;
      const set = ids(s);
      if (set === null || set.has(event.callId)) return; // unreadable: refused, never overwritten; known: a duplicate
      set.add(event.callId);
      void serial(() => write(s, event)).catch(() => { if (known?.store === s) known.ids.delete(event.callId); });
    },
    known: (callId: string) => { const s = store(); return s !== null && (ids(s)?.has(callId) ?? false); },
    view: (): CallHistoryView => {
      const s = store();
      const stored = s ? readable(s) : null;
      if (!s || stored === null) return Object.freeze({ state: 'unavailable', rows: Object.freeze([]), revision: 0 });
      const now = ports.now(), members = ports.chats().members();
      const rows: CallHistoryRow[] = [];
      for (const e of [...(stored?.entries ?? [])].sort((a, b) => b.startedAt - a.startedAt || (a.callId < b.callId ? -1 : 1))) {
        if (e.expiresAt !== null && e.expiresAt <= now) continue;
        const member = members.find((m) => m.row.kind === 'direct' && m.aci === e.peerAci);
        if (!member) continue;
        let ref = '';
        if (e.outcome === 'missed') {
          const candidate = messageRef(member.id, `system-call:${e.callId}`);
          try { ref = ports.search()?.holds(member.row.ref, candidate) === true ? candidate : ''; } catch { ref = ''; }
        }
        rows.push(Object.freeze({ chatRef: member.row.ref, messageRef: ref, title: member.row.title || 'Unknown', label: callLabel(e), timeLabel: timeLabel(e.startedAt, now),
          outcome: e.outcome, direction: e.direction, video: e.video }));
      }
      return Object.freeze({ state: 'ready', rows: Object.freeze(rows), revision: digest(JSON.stringify(rows)) });
    },
    forgetConversation: (conversationId: string) => serial(async () => {
      const s = store();
      if (!s) return;
      const stored = readable(s);
      if (!stored || !stored.entries.some((e) => e.conversationId === conversationId)) return;
      await seal(s, stored.entries.filter((e) => e.conversationId !== conversationId), [...stored.seen, ...stored.entries.filter((e) => e.conversationId === conversationId).map((e) => e.callId)]);
    }),
    sweep: (now: number) => serial(async () => {
      const s = store();
      if (!s) return;
      const stored = readable(s);
      const gone = (stored?.entries ?? []).filter((e) => e.expiresAt !== null && e.expiresAt <= now);
      if (!stored || gone.length === 0) return;
      await seal(s, stored.entries.filter((e) => !gone.includes(e)), [...stored.seen, ...gone.map((e) => e.callId)]);
    }),
    release: () => { known = null; },
    settled: async () => { await queue.catch(() => undefined); },
  });
}
