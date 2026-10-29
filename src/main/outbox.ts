import { randomUUID } from 'node:crypto';
import { decodeEnvelope, isGuid, maxBatchMessages, validOutgoing, type CompatAdvice, type DeliveredEnvelope, type OutgoingMessage,
  type SendAnswer } from './delivery-codec.js';

/**
 * The local mailbox (MSGR-12.12-DESKTOP): three records in the encrypted device store's `session` namespace (AES-256-GCM,
 * MSGR-12.4-DESKTOP), main process only, no renderer capability reads them.
 *   - outbox  {format: msgr-outbox/1, entries}: queued sends, each already-encrypted ciphertext per recipient device (the
 *     session layer that produces it is MSGR-12.7/12.8's); oldest first. `pending` until PUT /v1/messages/:aci answered
 *     200, then `sent` (persisted, kept as local history and never sent again); a 409/410/404/400 answer `parked` with
 *     its typed reason (kept, shown, never dropped and never retried in a hot loop).
 *   - inbox   {format: msgr-inbox/1, envelopes}: every envelope the server pushed, stored as received ciphertext, keyed by
 *     its server guid: a redelivered guid is a duplicate and creates no second record.
 *   - drafts  {format: msgr-drafts/1, drafts}: unsent compose text per conversation (the compose UI is epic 13's).
 * Records are validated on every read and fail closed: an off-schema record makes the mailbox refuse (never a partial
 * read) and is never overwritten. Writes are serialized; nothing here logs or touches the network.
 *
 * Idempotence ceiling (named, not hidden): PUT /v1/messages carries no client dedup key (the server mints the guids),
 * so a quit or crash between the server's 200 and the `sent` write sends that entry again on the next flush.
 */
export const mailboxNamespace = 'session';
export const outboxRecordId = 'outbox', inboxRecordId = 'inbox', draftsRecordId = 'drafts';
export const outboxFormat = 'msgr-outbox/1', inboxFormat = 'msgr-inbox/1', draftsFormat = 'msgr-drafts/1';
export const outboxEntryFields = Object.freeze(['id', 'destinationAci', 'timestamp', 'messages', 'state', 'reason'] as const);
export const outboxStates = Object.freeze(['pending', 'sent', 'parked'] as const);
export const parkReasons = Object.freeze(['mismatched-devices', 'stale-devices', 'unknown-recipient', 'refused'] as const);
export const maxDraftLength = 65536;

export type OutboxState = (typeof outboxStates)[number];
export type ParkReason = (typeof parkReasons)[number];
export type OutboxEntry = Readonly<{ id: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[];
  state: OutboxState; reason: ParkReason | null }>;
export type Draft = Readonly<{ conversationId: string; text: string; updatedAt: number }>;
export type FlushResult = Readonly<{ sent: number; parked: number; stopped: null | 'retry' | 'incompatible'; advice: CompatAdvice | null }>;
export interface MailboxStore { get(namespace: 'session', id: string): unknown; put(namespace: 'session', id: string, value: unknown): Promise<void> }
export interface Mailbox {
  /** Queues one send (idempotent on `id`) as pending; resolves once it is persisted. */
  enqueue(input: { id?: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[] }): Promise<OutboxEntry>;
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
  if (!isObject(v) || !keysAre(v, outboxEntryFields)) return false;
  const { id, destinationAci, timestamp, messages, state, reason } = v;
  const devices = Array.isArray(messages) ? new Set(messages.map((m: { destinationDeviceId?: unknown }) => m?.destinationDeviceId)) : null;
  return typeof id === 'string' && id.length > 0 && id.length <= 64 && isGuid(destinationAci) && safeTime(timestamp)
    && Array.isArray(messages) && messages.length > 0 && messages.length <= maxBatchMessages && devices?.size === messages.length
    && messages.every(validOutgoing) && (outboxStates as readonly unknown[]).includes(state)
    && (state === 'parked' ? (parkReasons as readonly unknown[]).includes(reason) : reason === null);
}
const validDraft = (v: unknown): v is Draft => isObject(v) && keysAre(v, ['conversationId', 'text', 'updatedAt'])
  && typeof v.conversationId === 'string' && v.conversationId.length > 0 && v.conversationId.length <= 128
  && typeof v.text === 'string' && v.text.length <= maxDraftLength && safeTime(v.updatedAt);
/** Reads one record: missing -> empty list; anything off-schema throws (fail closed, never overwritten). */
function readList<T>(store: MailboxStore, id: string, format: string, field: string, valid: (v: unknown) => boolean): T[] {
  const value = store.get(mailboxNamespace, id);
  if (value === undefined) return [];
  if (!isObject(value) || !keysAre(value, ['format', field]) || value.format !== format || !Array.isArray(value[field])
    || !(value[field] as unknown[]).every(valid)) throw unreadable();
  return value[field] as T[];
}
const validStoredEnvelope = (v: unknown) => { const decoded = decodeEnvelope(v); return decoded !== null && decoded.guid === (v as { guid: unknown }).guid; };

export function createMailbox(current: () => MailboxStore | null): Mailbox {
  const store = () => { const s = current(); if (!s) throw new Error('device store closed'); return s; };
  let queue: Promise<unknown> = Promise.resolve(), flushing: Promise<FlushResult> | null = null;
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const outbox = () => readList<OutboxEntry>(store(), outboxRecordId, outboxFormat, 'entries', validEntry);
  const inbox = () => readList<DeliveredEnvelope>(store(), inboxRecordId, inboxFormat, 'envelopes', validStoredEnvelope);
  const drafts = () => readList<Draft>(store(), draftsRecordId, draftsFormat, 'drafts', validDraft);
  const saveOutbox = (entries: OutboxEntry[]) => store().put(mailboxNamespace, outboxRecordId, { format: outboxFormat, entries });
  /** Rewrites one entry in place (re-read inside the queue, so a concurrent enqueue is never lost). */
  const update = (id: string, next: Pick<OutboxEntry, 'state' | 'reason'>) => serial(async () => {
    const entries = outbox();
    await saveOutbox(entries.map((e) => (e.id === id ? { ...e, state: next.state, reason: next.reason } : e)));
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
    enqueue: (input: { id?: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[] }) => serial(async () => {
      const entry: OutboxEntry = { id: input.id ?? randomUUID(), destinationAci: String(input.destinationAci).toLowerCase(),
        timestamp: input.timestamp, messages: (input.messages ?? []).map((m) => ({ destinationDeviceId: m.destinationDeviceId,
          destinationRegistrationId: m.destinationRegistrationId, type: m.type, content: m.content })), state: 'pending', reason: null };
      if (!validEntry(entry)) throw new Error('outbox entry refused');
      const entries = outbox(), known = entries.find((e) => e.id === entry.id);
      if (known) return known;
      await saveOutbox([...entries, entry]);
      return entry;
    }),
    outbox: () => outbox(),
    counts: () => {
      const entries = outbox();
      return Object.freeze({ pending: entries.filter((e) => e.state === 'pending').length, parked: entries.filter((e) => e.state === 'parked').length });
    },
    receive: (envelope: DeliveredEnvelope) => serial(async () => {
      const checked = decodeEnvelope(envelope);
      if (!checked) throw new Error('envelope refused');
      const envelopes = inbox();
      if (envelopes.some((e) => e.guid === checked.guid)) return 'duplicate' as const;
      await store().put(mailboxNamespace, inboxRecordId, { format: inboxFormat, envelopes: [...envelopes, checked] });
      return 'stored' as const;
    }),
    history: () => Object.freeze({ received: inbox(), sent: outbox().filter((e) => e.state === 'sent') }),
    saveDraft: (conversationId: string, text: string, updatedAt: number) => serial(async () => {
      const draft = { conversationId, text, updatedAt };
      if (!validDraft(draft)) throw new Error('draft refused');
      const rest = drafts().filter((d) => d.conversationId !== conversationId);
      await store().put(mailboxNamespace, draftsRecordId, { format: draftsFormat, drafts: text === '' ? rest : [...rest, draft] });
    }),
    drafts: () => drafts(),
    flush(send: (entry: OutboxEntry) => Promise<SendAnswer>): Promise<FlushResult> {
      flushing ??= runFlush(send).finally(() => { flushing = null; });
      return flushing;
    },
  });
}
