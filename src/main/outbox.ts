import { randomUUID } from 'node:crypto';
import { decodeEnvelope, isGuid, maxBatchMessages, validGroupBatch, validOutgoing, type CompatAdvice, type DeliveredEnvelope,
  type GroupOutgoingMessage, type OutgoingMessage, type SendAnswer } from './delivery-codec.js';

/**
 * The local mailbox (MSGR-12.12-DESKTOP): records in the encrypted device store (AES-256-GCM, MSGR-12.4-DESKTOP), main
 * process only, no renderer capability reads them.
 *   - outbox  inbox/outbox-index + inbox/outbox-slot-N: queued sends, each already-encrypted ciphertext per
 *     recipient device (the session layer that produces it is MSGR-12.7/12.8's); oldest first. `pending` until PUT
 *     /v1/messages/:aci answered 200, then `sent` (persisted, kept as local history and never sent again); a
 *     409/410/404/400 answer `parked` with its typed reason (kept, shown, never dropped and never retried in a hot loop).
 *     Only the newest maxSentHistory `sent` entries are kept (MSGR-14.1-DESKTOP: every text, sentSync and draftSync is an
 *     entry). Complete batches live in separate sealed slots; the ordered index carries only slot numbers and allocation
 *     metadata. Draft and idle writes never re-seal them. The oldest sent entry goes first, a pending or parked one never. Entry ids are
 *     never reused (each is minted per send), so dropping a sent one cannot make anything send twice.
 *   - inbox   inbox/segment-NNNNNNNN {format: msgr-inbox/1, envelopes}: every envelope the server pushed, stored as
 *     received ciphertext, keyed by its server guid (a redelivered guid is a duplicate and creates no second record).
 *     Envelopes are appended to numbered segments of at most inboxSegmentEnvelopes envelopes / inboxSegmentChars
 *     content characters, in the device store's per-record `inbox` namespace: a received frame seals and writes only
 *     its own segment, never the lifetime inbox and never the `session` namespace (drafts, idle record).
 *     The authenticated record IDs must form a contiguous sequence from zero: a gap refuses history and receives,
 *     leaving every surviving segment intact (MSGR-11.119-DESKTOP). Other inbox records (the outbox index and
 *     slots) are not segments.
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
export const outboxEntryFields = Object.freeze(['id', 'destinationAci', 'timestamp', 'messages', 'state', 'reason'] as const);
export const outboxStates = Object.freeze(['pending', 'sent', 'parked'] as const);
export const parkReasons = Object.freeze(['mismatched-devices', 'stale-devices', 'unknown-recipient', 'refused'] as const);
export const maxDraftLength = 65536, maxSentHistory = 64;
export const outboxIndexId = 'outbox-index', outboxIndexFormat = 'msgr-outbox-index/1', outboxSlotFormat = 'msgr-outbox-slot/1';
export const outboxSlotId = (n: number) => `outbox-slot-${n}`;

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
  put(namespace: MailboxNamespace, id: string, value: unknown): Promise<void>;
}
export interface Mailbox {
  /** Queues one send (idempotent on `id`) as pending; resolves once it is persisted. */
  enqueue(input: { id?: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[]; group?: true }): Promise<OutboxEntry>;
  outbox(): readonly OutboxEntry[];
  counts(): Readonly<{ pending: number; parked: number }>;
  /** Persists one pushed envelope; resolves only after the encrypted write landed. A known guid is a duplicate. */
  receive(envelope: DeliveredEnvelope): Promise<'stored' | 'duplicate'>;
  /** Local history: received envelopes (ciphertext as delivered) and this computer's sent entries. */
  history(): Readonly<{ received: readonly DeliveredEnvelope[]; sent: readonly OutboxEntry[] }>;
  saveDraft(conversationId: string, text: string, updatedAt: number): Promise<void>;
  drafts(): readonly Draft[];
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
function readInbox(store: MailboxStore): InboxCache {
  const segments = new Set(store.ids(inboxNamespace).filter((id) => /^segment-\d+$/.test(id)));
  const all: DeliveredEnvelope[] = [];
  let last: InboxCache['last'] = null;
  // Bound validation by the record count, never an arbitrary highest index. Unrelated inbox records are not segments.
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

const freezeEntry = (e: OutboxEntry): OutboxEntry => Object.freeze({ ...e, messages: Object.freeze(e.messages.map((m) => Object.freeze({ ...m }))) });
const freezeAll = <T>(list: readonly T[], each: (v: T) => T = (v) => Object.freeze(v)): readonly T[] => Object.freeze(list.map(each));

type OutboxIndex = Readonly<{ format: typeof outboxIndexFormat; slots: readonly number[]; free: readonly number[]; nextSlot: number; retireLegacy: boolean }>;
type OutboxData = { index: OutboxIndex | null; entries: readonly OutboxEntry[]; records: Map<number, OutboxEntry | null | undefined> };
type Repository = { data: OutboxData | null; queue: Promise<unknown> };
// One authority/queue per opened store, including preparation and callers using more than one Mailbox facade.
const repositories = new WeakMap<MailboxStore, Repository>();
const repository = (store: MailboxStore): Repository => {
  let r = repositories.get(store);
  if (!r) { r = { data: null, queue: Promise.resolve() }; repositories.set(store, r); }
  return r;
};
const exclusive = <T>(r: Repository, work: () => Promise<T>): Promise<T> => {
  const next = r.queue.then(work); r.queue = next.catch(() => undefined); return next;
};
const retain = (entries: readonly OutboxEntry[]) => {
  let extra = entries.filter((e) => e.state === 'sent').length - maxSentHistory;
  return entries.filter((e) => e.state !== 'sent' || extra-- <= 0);
};
const uniqueIds = (entries: readonly OutboxEntry[]) => new Set(entries.map((e) => e.id)).size === entries.length;
function legacyEntries(store: MailboxStore): readonly OutboxEntry[] {
  const entries = readList<OutboxEntry>(store, outboxRecordId, outboxFormat, 'entries', validEntry);
  if (!uniqueIds(entries)) throw unreadable();
  return freezeAll(entries, freezeEntry);
}
function validIndex(v: unknown): v is OutboxIndex {
  if (!isObject(v) || !keysAre(v, ['format', 'slots', 'free', 'nextSlot', 'retireLegacy']) || v.format !== outboxIndexFormat
    || !Array.isArray(v.slots) || !Array.isArray(v.free) || !safeTime(v.nextSlot) || typeof v.retireLegacy !== 'boolean') return false;
  const all: unknown[] = [...v.slots, ...v.free];
  // The arrays partition the allocated range. This also rejects huge forged high-water values without looping over them.
  return all.length === v.nextSlot && all.every((n) => safeTime(n) && n < (v.nextSlot as number)) && new Set(all).size === all.length;
}
function readSlot(store: MailboxStore, slot: number): OutboxEntry | null | undefined {
  const v = store.get(inboxNamespace, outboxSlotId(slot));
  if (v === undefined) return undefined;
  if (!isObject(v) || !keysAre(v, ['format', 'entry']) || v.format !== outboxSlotFormat || (v.entry !== null && !validEntry(v.entry))) throw unreadable();
  return v.entry === null ? null : freezeEntry(v.entry as OutboxEntry);
}
function outboxData(store: MailboxStore, r = repository(store)): OutboxData {
  if (r.data) return r.data;
  const raw = store.get(inboxNamespace, outboxIndexId), records = new Map<number, OutboxEntry | null | undefined>();
  if (raw === undefined) {
    // Validate ALL legacy entries, even the old sent entries that retention will discard, before the first copy.
    const entries = Object.freeze(retain(legacyEntries(store)));
    entries.forEach((entry, slot) => {
      const copy = readSlot(store, slot);
      // An interrupted pre-commit migration may have copied this exact entry already. Never overwrite other data.
      if (copy !== undefined && JSON.stringify(copy) !== JSON.stringify(entry)) throw unreadable();
      records.set(slot, copy);
    });
    return r.data = { index: null, entries, records };
  }
  if (!validIndex(raw)) throw unreadable();
  const index: OutboxIndex = Object.freeze({ ...raw, slots: Object.freeze([...raw.slots]), free: Object.freeze([...raw.free]) });
  for (const slot of [...index.slots, ...index.free]) records.set(slot, readSlot(store, slot));
  const entries = index.slots.map((slot) => { const entry = records.get(slot); if (!entry) throw unreadable(); return entry; });
  if (!uniqueIds(entries)) throw unreadable();
  if (index.retireLegacy) legacyEntries(store);
  return r.data = { index, entries: Object.freeze(entries), records };
}
async function putOutbox(store: MailboxStore, r: Repository, ns: MailboxNamespace, id: string, value: unknown): Promise<void> {
  try { await store.put(ns, id, value); } catch (error) {
    // A rejected write can be ambiguous (e.g. interruption after rename). Reload the authoritative records on retry.
    r.data = null; throw error;
  }
}
async function putIndex(store: MailboxStore, r: Repository, data: OutboxData, next: OutboxIndex): Promise<void> {
  const index = Object.freeze({ ...next, slots: Object.freeze([...next.slots]), free: Object.freeze([...next.free]) });
  await putOutbox(store, r, inboxNamespace, outboxIndexId, index);
  data.index = index;
  data.entries = Object.freeze(index.slots.map((slot) => data.records.get(slot) as OutboxEntry));
}
/** Called only on the repository queue. Free slots double as persisted cleanup work, including unpublished enqueues. */
async function prepare(store: MailboxStore, r: Repository, check: () => void): Promise<OutboxData> {
  check();
  const data = outboxData(store, r);
  if (!data.index) {
    for (const [slot, entry] of data.entries.entries()) {
      if (data.records.get(slot) === undefined) {
        check(); await putOutbox(store, r, inboxNamespace, outboxSlotId(slot), { format: outboxSlotFormat, entry });
        data.records.set(slot, entry); check();
      }
    }
    // This commit is the authority switch. Once it lands, legacy data is NEVER merged into the index again.
    await putIndex(store, r, data, { format: outboxIndexFormat, slots: data.entries.map((_, n) => n), free: [], nextSlot: data.entries.length, retireLegacy: true });
    check();
  }
  let index = data.index!;
  if (index.retireLegacy) {
    check(); await putOutbox(store, r, mailboxNamespace, outboxRecordId, { format: outboxFormat, entries: [] }); check();
    await putIndex(store, r, data, { ...index, retireLegacy: false }); check();
    index = data.index!;
  }
  const kept = new Set(retain(data.entries).map((e) => e.id));
  const evicted = index.slots.filter((slot) => !kept.has(data.records.get(slot)!.id));
  if (evicted.length) {
    check(); await putIndex(store, r, data, { ...index, slots: index.slots.filter((slot) => !evicted.includes(slot)), free: [...index.free, ...evicted] }); check();
    index = data.index!;
  }
  for (const slot of index.free) {
    if (data.records.get(slot) != null) {
      // Unreference first, clear second, recycle last. A crash at any point leaves explicit, retryable cleanup work.
      check(); await putOutbox(store, r, inboxNamespace, outboxSlotId(slot), { format: outboxSlotFormat, entry: null });
      data.records.set(slot, null); check();
    }
  }
  return data;
}
/** Startup barrier: retire legacy shared-session payloads BEFORE any session consumer can write (including idle). */
export function prepareMailboxStore(store: MailboxStore): Promise<void> {
  const r = repository(store);
  return exclusive(r, async () => { await prepare(store, r, () => {}); });
}

/** `current` returns the stable opened store object, or null while closed/wiping. */
export function createMailbox(current: () => MailboxStore | null): Mailbox {
  const store = () => { const s = current(); if (!s) { cache = null; throw new Error('device store closed'); } return s; };
  let queue: Promise<unknown> = Promise.resolve(), flushing: Promise<FlushResult> | null = null;
  const serial = <T>(work: (s: MailboxStore, r: Repository, data: OutboxData, check: () => void) => Promise<T>, expected?: MailboxStore): Promise<T> => {
    const captured = current();
    const next = queue.then(() => {
      const s = store();
      if (s !== captured) { cache = null; throw new Error('device store changed'); }
      const r = repository(s);
      const check = () => { if (current() !== s || (expected && expected !== s)) { cache = null; throw new Error('device store changed'); } };
      return exclusive(r, async () => { check(); const data = await prepare(s, r, check); check(); return work(s, r, data, check); });
    });
    queue = next.catch(() => undefined); return next;
  };
  // Each record is read and validated ONCE per opened store and then served from a frozen in-memory copy (plus the inbox's
  // guid index), so a status poll, a flush pass or a received frame costs nothing proportional to history. The mailbox is
  // the only writer of these records and validates everything it writes; the copy is replaced only after a put landed. A
  // different store object (restart, relink) drops the copy. An off-schema record is never cached, so it keeps refusing.
  let cache: { store: MailboxStore; lists: Map<string, readonly unknown[]>; inbox: InboxCache | null; received: readonly DeliveredEnvelope[] | null } | null = null;
  const cached = () => {
    const s = store();
    if (cache?.store !== s) cache = { store: s, lists: new Map(), inbox: null, received: null };
    return cache;
  };
  function read<T>(id: string, format: string, field: string, valid: (v: unknown) => boolean, freeze: (v: T) => T): readonly T[] {
    const c = cached(), hit = c.lists.get(id);
    if (hit) return hit as readonly T[];
    const list = freezeAll(readList<T>(c.store, id, format, field, valid), freeze);
    c.lists.set(id, list);
    return list;
  }
  async function write<T>(id: string, format: string, field: string, list: readonly T[]): Promise<void> {
    const c = cached();
    await c.store.put(mailboxNamespace, id, { format, [field]: list });
    if (cache === c && current() === c.store) c.lists.set(id, Object.freeze([...list]));
    else throw new Error('device store changed');
  }
  const outbox = () => outboxData(store()).entries;
  const inbox = () => { const c = cached(); c.inbox ??= readInbox(c.store); return c.inbox; };
  const received = () => { const c = cached(), state = inbox(); c.received ??= Object.freeze([...state.all]); return c.received; };
  const drafts = () => read<Draft>(draftsRecordId, draftsFormat, 'drafts', validDraft, (d) => Object.freeze({ ...d }));
  /** The state-marker write is authoritative independently of later retention maintenance. */
  const update = (s: MailboxStore, id: string, next: Pick<OutboxEntry, 'state' | 'reason'>) => serial(async (s, r, data, check) => {
    const slot = data.index!.slots.find((slot) => data.records.get(slot)!.id === id);
    if (slot === undefined) throw unreadable();
    const entry = freezeEntry({ ...data.records.get(slot)!, ...next });
    await putOutbox(s, r, inboxNamespace, outboxSlotId(slot), { format: outboxSlotFormat, entry });
    data.records.set(slot, entry);
    data.entries = Object.freeze(data.index!.slots.map((slot) => data.records.get(slot) as OutboxEntry));
    check(); await prepare(s, r, check);
  }, s);
  async function runFlush(send: (entry: OutboxEntry) => Promise<SendAnswer>): Promise<FlushResult> {
    const s = store();
    await serial(async () => {}, s);
    if (current() !== s) throw new Error('device store changed');
    let sent = 0, parked = 0;
    for (const entry of outbox().filter((e) => e.state === 'pending')) {
      if (current() !== s) throw new Error('device store changed');
      const answer: SendAnswer = await send(entry).catch((): SendAnswer => ({ kind: 'retry' }));
      if (current() !== s) throw new Error('device store changed');
      if (answer.kind === 'retry') return { sent, parked, stopped: 'retry', advice: null };
      if (answer.kind === 'incompatible') return { sent, parked, stopped: 'incompatible', advice: answer.advice };
      if (answer.kind === 'sent') { await update(s, entry.id, { state: 'sent', reason: null }); sent++; continue; }
      await update(s, entry.id, { state: 'parked', reason: answer.kind }); parked++;
    }
    return { sent, parked, stopped: null, advice: null };
  }
  return Object.freeze({
    enqueue: (input: { id?: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[]; group?: true }) => serial(async (s, r, data, check) => {
      const group = input.group === true;
      const entry: OutboxEntry = { id: input.id ?? randomUUID(), destinationAci: String(input.destinationAci).toLowerCase(),
        timestamp: input.timestamp, messages: (input.messages ?? []).map((m) => ({
          ...(group ? { destinationAci: (m as Partial<GroupOutgoingMessage>).destinationAci as string } : {}), destinationDeviceId: m.destinationDeviceId,
          destinationRegistrationId: m.destinationRegistrationId, type: m.type, content: m.content })), state: 'pending', reason: null,
        ...(group ? { group: true as const } : {}) };
      if (!validEntry(entry)) throw new Error('outbox entry refused');
      const known = data.entries.find((e) => e.id === entry.id);
      if (known) return known;
      const frozen = freezeEntry(entry);
      let index = data.index!, slot = index.free[0];
      if (slot === undefined) {
        slot = index.nextSlot;
        if (s.get(inboxNamespace, outboxSlotId(slot)) !== undefined) throw unreadable();
        // Reserve before writing the payload, so even a failed publication cannot leave an untracked file.
        await putIndex(s, r, data, { ...index, free: [slot], nextSlot: slot + 1 }); check();
        index = data.index!;
      }
      await putOutbox(s, r, inboxNamespace, outboxSlotId(slot), { format: outboxSlotFormat, entry: frozen });
      data.records.set(slot, frozen); check();
      await putIndex(s, r, data, { ...index, slots: [...index.slots, slot], free: index.free.filter((n) => n !== slot) }); check();
      return frozen;
    }),
    outbox: () => outbox(),
    counts: () => {
      let pending = 0, parked = 0;
      for (const e of outbox()) { if (e.state === 'pending') pending++; else if (e.state === 'parked') parked++; }
      return Object.freeze({ pending, parked });
    },
    receive: (envelope: DeliveredEnvelope) => serial(async (_s, _r, _data, check) => {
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
      check();
      if (cache === c && c.inbox === state) { state.all.push(frozen); state.guids.add(frozen.guid); state.last = next; c.received = null; }
      return 'stored' as const;
    }),
    history: () => Object.freeze({ received: received(), sent: Object.freeze(outbox().filter((e) => e.state === 'sent')) }),
    saveDraft: (conversationId: string, text: string, updatedAt: number) => serial(async () => {
      const draft = { conversationId, text, updatedAt };
      if (!validDraft(draft)) throw new Error('draft refused');
      const rest = drafts().filter((d) => d.conversationId !== conversationId);
      await write(draftsRecordId, draftsFormat, 'drafts', text === '' ? rest : [...rest, Object.freeze(draft)]);
    }),
    drafts: () => drafts(),
    flush(send: (entry: OutboxEntry) => Promise<SendAnswer>): Promise<FlushResult> {
      flushing ??= runFlush(send).finally(() => { flushing = null; });
      return flushing;
    },
  });
}
