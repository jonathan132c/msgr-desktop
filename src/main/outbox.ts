import type { RecordingStep, RecordingBatch } from './recording-publication.js';
import { randomUUID } from 'node:crypto';
import { decodeEnvelope, isGuid, maxBatchMessages, validGroupBatch, validOutgoing, type CompatAdvice, type DeliveredEnvelope,
  type GroupOutgoingMessage, type OutgoingMessage, type SendAnswer } from './delivery-codec.js';

/**
 * The local mailbox (MSGR-12.12-DESKTOP): records in the encrypted device store (AES-256-GCM, MSGR-12.4-DESKTOP), main
 * process only, no renderer capability reads them.
 *   - outbox  session/outbox {format: msgr-outbox/1, entries}: queued sends, each already-encrypted ciphertext per
 *     recipient device (the session layer that produces it is MSGR-12.7/12.8's); oldest first. `pending` until PUT
 *     /v1/messages/:aci answered 200, then `sent` (persisted, kept as local history and never sent again); a
 *     409/410/404/400 answer `parked` with its typed reason (kept, shown, never dropped and never retried in a hot loop).
 *     The record holds only pending and parked entries: it shares the whole-namespace `session` seal with drafts, chat
 *     activity and the idle record, so every one of those writes re-seals it.
 *   - sent    inbox/outbox-sent-NNNNNNNN {format: msgr-outbox-sent/1, entries} (MSGR-11.120-DESKTOP): the sent history, in
 *     segments of at most sentSegmentEntries entries in the per-record `inbox` namespace, so a session write never re-seals
 *     sent payloads (up to maxBatchMessages ciphertexts each). Only the newest maxSentHistory sent entries are kept
 *     (MSGR-14.1-DESKTOP: every text, sentSync and draftSync is an entry); the oldest goes first, a pending or parked one
 *     never. A sent transition appends to the newest segment (or opens the next), then drops the one overflowing oldest
 *     entry (a segment emptied that way becomes a null tombstone: the store has no delete), and only then rewrites
 *     session/outbox without the entry, so a stop in between leaves it pending as well as recorded: the pending copy wins
 *     (re-sent, see the ceiling below) and the recorded one is not appended again, so history holds it once. Segment IDs
 *     form a contiguous sequence from zero whose tombstones all precede the live segments; a gap, a tombstone after a live
 *     segment, an empty or oversized segment, a non-sent entry or a repeated id is unreadable. Entry ids are never reused
 *     (each is minted per send), so dropping a sent one cannot make anything send twice. A session/outbox written before
 *     this change that still holds sent entries reads as before (they are history, oldest first, ahead of the segments),
 *     and the first outbox write moves them: segments first, then ONE session/outbox rewrite without them. outbox() lists
 *     the sent history and the unsent entries merged by timestamp, each keeping its own order.
 *   - inbox   inbox/segment-NNNNNNNN {format: msgr-inbox/1, envelopes}: every envelope the server pushed, stored as
 *     received ciphertext, keyed by its server guid (a redelivered guid is a duplicate and creates no second record).
 *     Envelopes are appended to numbered segments of at most inboxSegmentEnvelopes envelopes / inboxSegmentChars
 *     content characters, in the device store's per-record `inbox` namespace: a received frame seals and writes only
 *     its own segment, never the lifetime inbox and never the `session` namespace (outbox, drafts, idle record).
 *     The authenticated canonical (8-digit) record IDs must form a contiguous sequence from zero: a gap refuses history
 *     and receives, leaving every surviving segment intact (MSGR-11.119-DESKTOP); a non-canonical segment-* ID is an
 *     unrelated record, neither a segment nor a gap, and is never rewritten (MSGR-11.146-DESKTOP).
 *   - drafts  session/drafts {format: msgr-drafts/1, drafts}: unsent compose text per conversation (the compose UI is
 *     epic 13's).
 * Records are validated when first read from an opened store and fail closed: an off-schema record makes the mailbox
 * refuse (never a partial read) and is never overwritten. A validated record is then served from a frozen in-memory copy
 * (the inbox with a guid index) that is replaced only after each validated write landed, so polling, flushing and
 * receiving never re-read or re-validate history. Writes are serialized; nothing here logs or touches the network.
 *
 * Idempotence ceiling (named, not hidden): PUT /v1/messages carries no client dedup key (the server mints the guids),
 * so a quit or crash between the server's 200 and the `sent` write sends that entry again on the next flush.
 */
export const mailboxNamespace = 'session', inboxNamespace = 'inbox';
export const outboxRecordId = 'outbox', draftsRecordId = 'drafts';
export const inboxSegmentEnvelopes = 64, inboxSegmentChars = 1024 * 1024;
export const inboxSegmentId = (n: number) => `segment-${String(n).padStart(8, '0')}`;
export const outboxFormat = 'msgr-outbox/1', inboxFormat = 'msgr-inbox/1', draftsFormat = 'msgr-drafts/1';
export const sentFormat = 'msgr-outbox-sent/1', sentSegmentEntries = 8;
export const sentSegmentId = (n: number) => `outbox-sent-${String(n).padStart(8, '0')}`;
export const outboxEntryFields = Object.freeze(['id', 'destinationAci', 'timestamp', 'messages', 'state', 'reason'] as const);
export const outboxStates = Object.freeze(['pending', 'sent', 'parked'] as const);
export const parkReasons = Object.freeze(['mismatched-devices', 'stale-devices', 'unknown-recipient', 'refused'] as const);
export const maxDraftLength = 65536, maxSentHistory = 64;

export type OutboxState = (typeof outboxStates)[number];
export type ParkReason = (typeof parkReasons)[number];
/**
 * MSGR-14.1-DESKTOP: a GROUP entry carries the trailing `group: true` (outboxEntryFields + groupEntryField): its
 * destinationAci is the group id and each item names its own destinationAci (delivery-codec validGroupOutgoing); it is
 * flushed as PUT /v1/groups/<id>/messages. A 1:1 entry has no `group` key at all (the record shape is unchanged).
 */
export const groupEntryField = 'group';
export type OutboxEntry = Readonly<{ id: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[];
  state: OutboxState; reason: ParkReason | null; group?: true }>;
export type Draft = Readonly<{ conversationId: string; text: string; updatedAt: number }>;
export type FlushResult = Readonly<{ sent: number; parked: number; stopped: null | 'retry' | 'incompatible'; advice: CompatAdvice | null }>;
type MailboxNamespace = typeof mailboxNamespace | typeof inboxNamespace;
export interface MailboxStore {
  get(namespace: MailboxNamespace, id: string): unknown;
  ids(namespace: MailboxNamespace): readonly string[];
  put(namespace: MailboxNamespace, id: string, value: unknown, batch?: RecordingBatch): Promise<void>;
}
export interface Mailbox {
  /** Queues one send (idempotent on `id`) as pending; resolves once it is persisted. */
  enqueue(input: { id?: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[]; group?: true; commit?: RecordingStep }): Promise<OutboxEntry>;
  outbox(): readonly OutboxEntry[];
  counts(): Readonly<{ pending: number; parked: number }>;
  /** Persists one pushed envelope; resolves only after the encrypted write landed. A known guid is a duplicate. */
  receive(envelope: DeliveredEnvelope): Promise<'stored' | 'duplicate'>;
  /** Local history: received envelopes (ciphertext as delivered) and this computer's sent entries. */
  history(): Readonly<{ received: readonly DeliveredEnvelope[]; sent: readonly OutboxEntry[] }>;
  saveDraft(conversationId: string, text: string, updatedAt: number): Promise<void>;
  drafts(): readonly Draft[];
  /**
   * MSGR-33.14-DESKTOP (group-wipe.ts): drops every pending and parked GROUP entry addressed to `groupId` (a disbanded group's
   * unsent sealed messages); sent history is kept (it is undecryptable ciphertext once the keys go). Idempotent; resolves to how many left.
   */
  discardGroup(groupId: string): Promise<number>;
  discardDirect(peer: string, cutoff: number): Promise<number>;
  /** Sends every pending entry oldest first through `send`; one flush at a time (a second call joins the first). */
  flush(send: (entry: OutboxEntry) => Promise<SendAnswer>): Promise<FlushResult>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, fields: readonly string[]) => {
  const keys = Object.keys(v);
  return keys.length === fields.length && fields.every((k, i) => keys[i] === k);
};
const safeTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const unreadable = () => new Error('mailbox unreadable');

export function validEntry(v: unknown): v is OutboxEntry {
  if (!isObject(v)) return false;
  const group = keysAre(v, [...outboxEntryFields, groupEntryField]);
  if (!group && !keysAre(v, outboxEntryFields)) return false;
  const { id, destinationAci, timestamp, messages, state, reason } = v;
  const devices = Array.isArray(messages) ? new Set(messages.map((m: { destinationDeviceId?: unknown }) => m?.destinationDeviceId)) : null;
  const batch = group ? v.group === true && Array.isArray(messages) && validGroupBatch(messages)
    : Array.isArray(messages) && messages.length > 0 && messages.length <= maxBatchMessages && devices?.size === messages.length && messages.every(validOutgoing);
  return typeof id === 'string' && id.length > 0 && id.length <= 64 && isGuid(destinationAci) && safeTime(timestamp)
    && batch && (outboxStates as readonly unknown[]).includes(state)
    && (state === 'parked' ? (parkReasons as readonly unknown[]).includes(reason) : reason === null);
}
const validDraft = (v: unknown): v is Draft => isObject(v) && keysAre(v, ['conversationId', 'text', 'updatedAt'])
  && typeof v.conversationId === 'string' && v.conversationId.length > 0 && v.conversationId.length <= 128
  && typeof v.text === 'string' && v.text.length <= maxDraftLength && safeTime(v.updatedAt);
/** Reads one record: missing -> undefined; anything off-schema throws (fail closed, never overwritten). */
function readRecord<T>(store: MailboxStore, ns: MailboxNamespace, id: string, format: string, field: string, valid: (v: unknown) => boolean): T[] | undefined {
  const value = store.get(ns, id);
  if (value === undefined) return undefined;
  if (!isObject(value) || !keysAre(value, ['format', field]) || value.format !== format || !Array.isArray(value[field])
    || !(value[field] as unknown[]).every(valid)) throw unreadable();
  return value[field] as T[];
}
const readList = <T>(store: MailboxStore, id: string, format: string, field: string, valid: (v: unknown) => boolean): T[] =>
  readRecord<T>(store, mailboxNamespace, id, format, field, valid) ?? [];
const contentChars = (envelopes: readonly DeliveredEnvelope[]) => envelopes.reduce((n, e) => n + e.content.length, 0);
type InboxCache = { all: DeliveredEnvelope[]; guids: Set<string>; last: { index: number; envelopes: readonly DeliveredEnvelope[]; chars: number } | null };
/** Reads the complete canonical sequence from authenticated IDs; a gap, empty or oversized segment is unreadable. */
function readInbox(store: MailboxStore, ids: readonly string[]): InboxCache {
  const segments = new Set(ids.filter((id) => /^segment-\d{8}$/.test(id)));
  const all: DeliveredEnvelope[] = [];
  let last: InboxCache['last'] = null;
  // Bound validation by the canonical record count, never an arbitrary highest index. Unrelated inbox records, including
  // a non-canonical segment-* id (not inboxSegmentId's 8 digits, MSGR-11.146-DESKTOP), are not segments.
  for (let index = 0; index < segments.size; index++) {
    const id = inboxSegmentId(index);
    if (!segments.has(id)) throw unreadable();
    const segment = readRecord<DeliveredEnvelope>(store, inboxNamespace, id, inboxFormat, 'envelopes', validStoredEnvelope);
    if (segment === undefined || segment.length === 0 || segment.length > inboxSegmentEnvelopes) throw unreadable();
    const envelopes = Object.freeze(segment.map((e) => Object.freeze({ ...e })));
    all.push(...envelopes);
    last = { index, envelopes, chars: contentChars(envelopes) };
  }
  return { all, guids: new Set(all.map((e) => e.guid)), last };
}
const validStoredEnvelope = (v: unknown) => { const decoded = decodeEnvelope(v); return decoded !== null && decoded.guid === (v as { guid: unknown }).guid; };
/** The sent history's segments by index (null = an evicted tombstone) and the ids they hold. */
type SentCache = { segments: (readonly OutboxEntry[] | null)[]; ids: Set<string> };
const sentIdsOf = (segments: SentCache['segments']) => new Set(segments.flatMap((s) => (s ?? []).map((e) => e.id)));
/** Reads the sent segments (see the header): contiguous from zero, tombstones first, each live one bounded; else unreadable. */
function readSent(store: MailboxStore, ids: readonly string[]): SentCache {
  const present = new Set(ids.filter((id) => /^outbox-sent-\d{8}$/.test(id)));
  const segments: SentCache['segments'] = [];
  let count = 0;
  for (let index = 0; index < present.size; index++) {
    const id = sentSegmentId(index);
    if (!present.has(id)) throw unreadable();
    if (store.get(inboxNamespace, id) === null) {
      if (count > 0) throw unreadable();
      segments.push(null);
      continue;
    }
    const list = readRecord<OutboxEntry>(store, inboxNamespace, id, sentFormat, 'entries', (v) => validEntry(v) && v.state === 'sent');
    if (list === undefined || list.length === 0 || list.length > sentSegmentEntries) throw unreadable();
    segments.push(freezeAll(list, freezeEntry));
    count += list.length;
  }
  const sent = sentIdsOf(segments);
  if (sent.size !== count) throw unreadable();
  return { segments, ids: sent };
}
/** Two oldest-first lists merged by timestamp, each keeping its own order (ties: the first list's entry first). */
function mergeByTime(a: readonly OutboxEntry[], b: readonly OutboxEntry[]): OutboxEntry[] {
  const out: OutboxEntry[] = [];
  let i = 0, j = 0;
  for (let x = a[0], y = b[0]; x !== undefined || y !== undefined; x = a[i], y = b[j]) {
    if (x !== undefined && (y === undefined || x.timestamp <= y.timestamp)) { out.push(x); i++; } else if (y !== undefined) { out.push(y); j++; }
  }
  return out;
}

const freezeEntry = (e: OutboxEntry): OutboxEntry => Object.freeze({ ...e, messages: Object.freeze(e.messages.map((m) => Object.freeze({ ...m }))) });
const freezeAll = <T>(list: readonly T[], each: (v: T) => T = (v) => Object.freeze(v)): readonly T[] => Object.freeze(list.map(each));

export function createMailbox(current: () => MailboxStore | null): Mailbox {
  const store = () => { const s = current(); if (!s) { cache = null; throw new Error('device store closed'); } return s; };
  let queue: Promise<unknown> = Promise.resolve(), flushing: Promise<FlushResult> | null = null;
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  // Each record is read and validated ONCE per opened store and then served from a frozen in-memory copy (plus the inbox's
  // guid index), so a status poll, a flush pass or a received frame costs nothing proportional to history. The mailbox is
  // the only writer of these records and validates everything it writes; the copy is replaced only after a put landed. A
  // different store object (restart, relink) drops the copy. An off-schema record is never cached, so it keeps refusing.
  // The inbox namespace's IDs are enumerated once per opened store, at the first read of either the inbox or the sent
  // segments: after that both are served from memory, and only this mailbox writes those records.
  type View = { all: readonly OutboxEntry[]; sent: readonly OutboxEntry[] };
  let cache: { store: MailboxStore; lists: Map<string, readonly unknown[]>; ids: readonly string[] | null; inbox: InboxCache | null;
    received: readonly DeliveredEnvelope[] | null; sent: SentCache | null; view: View | null } | null = null;
  const cached = () => {
    const s = store();
    if (cache?.store !== s) cache = { store: s, lists: new Map(), ids: null, inbox: null, received: null, sent: null, view: null };
    return cache;
  };
  const inboxIds = () => { const c = cached(); c.ids ??= c.store.ids(inboxNamespace); return c.ids; };
  function read<T>(id: string, format: string, field: string, valid: (v: unknown) => boolean, freeze: (v: T) => T): readonly T[] {
    const c = cached(), hit = c.lists.get(id);
    if (hit) return hit as readonly T[];
    const list = freezeAll(readList<T>(c.store, id, format, field, valid), freeze);
    c.lists.set(id, list);
    return list;
  }
  async function write<T>(id: string, format: string, field: string, list: readonly T[], commit?: RecordingStep): Promise<void> {
    const c = cached();
    await c.store.put(mailboxNamespace, id, { format, [field]: list }, commit?.batch);
    if (commit && !await commit.finish()) throw new Error('outbox entry refused');
    // Only session/outbox feeds view() (the sent segments clear it in appendSent), so a drafts write keeps the merged view.
    if (cache === c) { c.lists.set(id, Object.freeze([...list])); if (id === outboxRecordId) c.view = null; }
  }
  /** session/outbox as stored: pending and parked entries (plus, until migrated, legacy sent ones). */
  const stored = () => read<OutboxEntry>(outboxRecordId, outboxFormat, 'entries', validEntry, freezeEntry);
  const sentState = () => { const c = cached(); c.sent ??= readSent(c.store, inboxIds()); return c.sent; };
  /** The sent history (legacy, then segments; an id still unsent in session/outbox is not history yet) and the merged list. */
  const view = (): View => {
    const c = cached();
    if (c.view) return c.view;
    const raw = stored(), state = sentState(), unsent = raw.filter((e) => e.state !== 'sent'), unsentIds = new Set(unsent.map((e) => e.id));
    const sent = Object.freeze([...raw.filter((e) => e.state === 'sent' && !state.ids.has(e.id)), ...state.segments.flatMap((s) => s ?? [])]
      .filter((e) => !unsentIds.has(e.id)));
    c.view = { all: Object.freeze(mergeByTime(sent, unsent)), sent };
    return c.view;
  };
  const outbox = () => view().all;
  const inbox = () => { const c = cached(); c.inbox ??= readInbox(c.store, inboxIds()); return c.inbox; };
  const received = () => { const c = cached(), state = inbox(); c.received ??= Object.freeze([...state.all]); return c.received; };
  const drafts = () => read<Draft>(draftsRecordId, draftsFormat, 'drafts', validDraft, (d) => Object.freeze({ ...d }));
  /** Appends sent entries to the segments, then evicts past maxSentHistory; each put is reflected in memory once it landed. */
  async function appendSent(entries: readonly OutboxEntry[]): Promise<void> {
    const c = cached(), state = sentState(), segments = [...state.segments], queue = [...entries];
    const put = async (index: number, list: readonly OutboxEntry[] | null) => {
      await c.store.put(inboxNamespace, sentSegmentId(index), list === null ? null : { format: sentFormat, entries: list });
      segments[index] = list === null ? null : Object.freeze([...list]);
      if (cache === c && c.sent === state) { state.segments = [...segments]; state.ids = sentIdsOf(segments); c.view = null; }
    };
    const tail = segments.length - 1, last = tail >= 0 ? segments[tail] : null;
    if (last && last.length < sentSegmentEntries) await put(tail, [...last, ...queue.splice(0, sentSegmentEntries - last.length)]);
    while (queue.length > 0) await put(segments.length, queue.splice(0, sentSegmentEntries));
    // Deliberate trade-off: the store has no delete and readSent requires contiguous ids from 0, so an emptied segment
    // stays a payload-free null tombstone (as sync-progress and chat-purge do); about one per sentSegmentEntries lifetime
    // sends. Bounding them (a ring of ceil(maxSentHistory / 8) + 1 slots or a persisted low-water index) changes the
    // on-disk format and is a follow-up, not this ticket.
    let extra = segments.reduce((n, s) => n + (s?.length ?? 0), 0) - maxSentHistory;
    for (let index = 0; extra > 0 && index < segments.length; index++) {
      const segment = segments[index];
      if (!segment) continue;
      const drop = Math.min(extra, segment.length);
      await put(index, drop === segment.length ? null : segment.slice(drop));
      extra -= drop;
    }
  }
  /** Every outbox write records sent entries in the segments FIRST, then keeps only pending and parked ones (see the header). */
  const saveOutbox = async (entries: readonly OutboxEntry[], commit?: RecordingStep) => {
    const state = sentState(), moving = entries.filter((e) => e.state === 'sent' && !state.ids.has(e.id));
    if (moving.length > 0) await appendSent(moving);
    await write(outboxRecordId, outboxFormat, 'entries', entries.filter((e) => e.state !== 'sent'), commit);
  };
  /** Rewrites one entry in place (read inside the queue, so a concurrent enqueue is never lost). */
  const update = (id: string, next: Pick<OutboxEntry, 'state' | 'reason'>) => serial(async () => {
    const entries = outbox();
    await saveOutbox(entries.map((e) => (e.id === id ? Object.freeze({ ...e, state: next.state, reason: next.reason }) : e)));
  });
  async function runFlush(send: (entry: OutboxEntry) => Promise<SendAnswer>): Promise<FlushResult> {
    let sent = 0, parked = 0;
    for (const entry of outbox().filter((e) => e.state === 'pending')) {
      const answer: SendAnswer = await send(entry).catch((): SendAnswer => ({ kind: 'retry' }));
      if (answer.kind === 'retry') return { sent, parked, stopped: 'retry', advice: null };
      if (answer.kind === 'incompatible') return { sent, parked, stopped: 'incompatible', advice: answer.advice };
      if (answer.kind === 'sent') { await update(entry.id, { state: 'sent', reason: null }); sent++; continue; }
      await update(entry.id, { state: 'parked', reason: answer.kind }); parked++;
    }
    return { sent, parked, stopped: null, advice: null };
  }
  return Object.freeze({
    enqueue: (input: Parameters<Mailbox['enqueue']>[0]) => serial(async () => {
      const group = input.group === true;
      const entry: OutboxEntry = { id: input.id ?? randomUUID(), destinationAci: String(input.destinationAci).toLowerCase(),
        timestamp: input.timestamp, messages: (input.messages ?? []).map((m) => ({
          ...(group ? { destinationAci: (m as Partial<GroupOutgoingMessage>).destinationAci as string } : {}), destinationDeviceId: m.destinationDeviceId,
          destinationRegistrationId: m.destinationRegistrationId, type: m.type, content: m.content })), state: 'pending', reason: null,
        ...(group ? { group: true as const } : {}) };
      if (!validEntry(entry)) throw new Error('outbox entry refused');
      const entries = outbox(), known = entries.find((e) => e.id === entry.id);
      if (known) return known;
      const frozen = freezeEntry(entry);
      await saveOutbox([...entries, frozen], input.commit);
      return frozen;
    }),
    outbox: () => outbox(),
    counts: () => {
      let pending = 0, parked = 0;
      for (const e of outbox()) { if (e.state === 'pending') pending++; else if (e.state === 'parked') parked++; }
      return Object.freeze({ pending, parked });
    },
    receive: (envelope: DeliveredEnvelope) => serial(async () => {
      const checked = decodeEnvelope(envelope);
      if (!checked) throw new Error('envelope refused');
      const state = inbox(), c = cached();
      if (state.guids.has(checked.guid)) return 'duplicate' as const;
      const frozen = Object.freeze({ ...checked }), chars = frozen.content.length, last = state.last;
      // Append to the newest segment while it has room, else open the next one: only that one bounded segment is written.
      const next = last && last.envelopes.length < inboxSegmentEnvelopes && last.chars + chars <= inboxSegmentChars
        ? { index: last.index, envelopes: Object.freeze([...last.envelopes, frozen]), chars: last.chars + chars }
        : { index: (last?.index ?? -1) + 1, envelopes: Object.freeze([frozen]), chars };
      await c.store.put(inboxNamespace, inboxSegmentId(next.index), { format: inboxFormat, envelopes: next.envelopes });
      if (cache === c && c.inbox === state) { state.all.push(frozen); state.guids.add(frozen.guid); state.last = next; c.received = null; }
      return 'stored' as const;
    }),
    history: () => Object.freeze({ received: received(), sent: view().sent }),
    saveDraft: (conversationId: string, text: string, updatedAt: number) => serial(async () => {
      const draft = { conversationId, text, updatedAt };
      if (!validDraft(draft)) throw new Error('draft refused');
      const rest = drafts().filter((d) => d.conversationId !== conversationId);
      await write(draftsRecordId, draftsFormat, 'drafts', text === '' ? rest : [...rest, Object.freeze(draft)]);
    }),
    drafts: () => drafts(),
    discardDirect: (peer: string, cutoff: number) => serial(async () => {
      const entries = outbox(), kept = entries.filter((e) =>
        e.group === true || e.destinationAci !== peer || e.timestamp > cutoff || e.state === 'sent');
      if (kept.length !== entries.length) await saveOutbox(kept);
      return entries.length - kept.length;
    }),
    discardGroup: (groupId: string) => serial(async () => {
      const entries = outbox(), kept = entries.filter((e) => !(e.group === true && e.destinationAci === groupId && e.state !== 'sent'));
      if (kept.length === entries.length) return 0;
      await saveOutbox(kept);
      return entries.length - kept.length;
    }),
    flush(send: (entry: OutboxEntry) => Promise<SendAnswer>): Promise<FlushResult> {
      flushing ??= runFlush(send).finally(() => { flushing = null; });
      return flushing;
    },
  });
}
