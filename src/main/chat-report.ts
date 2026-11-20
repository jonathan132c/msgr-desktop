import type { BlockSync } from './account-sync-codec.js';
import { readAccountState } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import { nullMessageRecords, purgeConversationMessages } from './chat-actions.js';
import type { Chats, RequestMember } from './chats.js';
import type { DeviceStore } from './device-store.js';
import type { MessageSearch } from './search.js';
import { isLowerUuid } from './sync-codec.js';

/**
 * Report a message request (MSGR-15.8-DESKTOP), main process only. The behavior of record is MSGR-5.7-IOS
 * (msgr-ios ConversationRequestActions.report): Report has NO server route. It blocks the sender, deletes the request's
 * messages on this device and records {aci, reportedAt} locally; only the BLOCK is account-wide, synced to this account's
 * other devices as the published msgr-linked-account-state-v1 blockSync (MSGR-7.5-IOS: "Never synced: Report's local wipe").
 * report(ref), serialized (one at a time), refuses the whole call (throws) on a malformed ref, a group request or an
 * off-schema account state / report record, and answers false when unlinked, the store is closed or the ref is no longer a
 * request listed NOW (re-derived here against chats.ts pending(), never an index or identity from the renderer). Then:
 *   1. the report record session/reports msgr-reports/1 {format, reports: [{aci, reportedAt}]} gains this peer once (keyed by
 *      aci, the first reportedAt kept; bounded to maxReports, the oldest going first); it never leaves this computer;
 *   2. this computer's copy of the request's messages is purged exactly as Delete (this device only) purges a chat
 *      (chat-actions.ts purgeConversationMessages, the one shared purge): the history and its index (search.ts deleteConversation), each removed message's
 *      attachment pointer and protected thumbnail (null tombstones), the draft (outbox.ts directly: no draftSync) and the
 *      unread count. Nothing of it is sent: there is no deleteSync and no upload of any history;
 *   3. ONE blockSync {v, kind, timestamp: max(now, stored block:<aci> + 1), peerAci, blocked: true} through account-sync.ts
 *      emit(): applied locally FIRST through the production reducer (block:<aci> = '1', the synced row's blocked flag), so
 *      pending() stops listing the request, then sealed as one own-aci `sync` outbox entry to this account's OTHER devices
 *      (offline: retained, sent once on the next authenticated connect). Nothing is ever addressed to the requester;
 *   4. once the block applied, ONE more sweep of the request's history (MSGR-11.111-DESKTOP): a message admitted between the
 *      purge and the block (authorization refuses the sender only from block:<aci> on) is purged too, with its attachment /
 *      thumbnail records and unread; a sweep that finds nothing writes nothing.
 * The purge runs BEFORE the block, so a retry after a failure part-way finds the request still listed and finishes it (every
 * step is idempotent); once the block applied, a duplicate or racing Report finds no request and does nothing (false), so one
 * Report never sends two blockSyncs or writes two report records. A reported peer is blocked and never accepted, so no
 * delivery / read receipt or typing indicator can address it (receipts.ts / messages-policy.ts read the same block), and
 * Report never touches the accept: key. Named gap: Report does not yet call the server-side block (iOS's PUT
 * /accounts/blocks/{aci}); since MSGR-15.7-DESKTOP desktop has that client (chat-block-ports.ts, used by Block / Unblock), and
 * Report keeps its MSGR-15.8 one-own-aci-PUT network edge until a ticket re-pins it. The phone's reconcile of a desktop blockSync
 * is a deferred observation. Nothing here logs.
 */
export const reportsNamespace = 'session', reportsRecordId = 'reports', reportsFormat = 'msgr-reports/1';
/** Bounds the local report record (a relay or a bug cannot grow it without limit). */
export const maxReports = 5000;
export type ReportRecord = Readonly<{ aci: string; reportedAt: number }>;
export interface ChatReportPorts {
  /** The open device store, or null (closed, wiping). */
  store(): Pick<DeviceStore, 'get' | 'put'> | null;
  linked(): boolean;
  /** chats.ts pending(): the requests listed now with their peer and conversation id (main process only). */
  pending(): readonly RequestMember[];
  chats(): Pick<Chats, 'activity' | 'recordConversationActivity' | 'settled'>;
  search(): Pick<MessageSearch, 'deleteConversation'>;
  /** outbox.ts saveDraft: the local draft record only (no draftSync). */
  saveDraft(conversationId: string, text: string, updatedAt: number): Promise<void>;
  /** account-sync.ts emit(): local apply first, then one sealed own-device send. Report's ONLY outward port. */
  emit(event: BlockSync): Promise<EmitResult>;
  now(): number;
}
export interface ChatReport {
  /** Reports the direct request listed under `ref` now: true once applied here (sent, or retained for a later send). */
  report(ref: string): Promise<boolean>;
  settled(): Promise<void>;
}

const refused = () => new Error('request report refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const validReport = (v: unknown): v is ReportRecord => isObject(v) && Object.keys(v).join() === 'aci,reportedAt' && isLowerUuid(v.aci) && time(v.reportedAt);
/** The local reports: missing -> []; off-schema -> throws (fail closed, never overwritten). */
export function readReports(store: Pick<DeviceStore, 'get'>): readonly ReportRecord[] {
  const v = store.get(reportsNamespace, reportsRecordId);
  if (v === undefined) return [];
  if (!isObject(v) || Object.keys(v).join() !== 'format,reports' || v.format !== reportsFormat || !Array.isArray(v.reports)
    || v.reports.length > maxReports || !(v.reports as unknown[]).every(validReport)) throw refused();
  return v.reports as ReportRecord[];
}

export function createChatReport(ports: ChatReportPorts): ChatReport {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const linked = () => { try { return ports.linked(); } catch { return false; } };
  const pending = (): readonly RequestMember[] => { try { return linked() ? ports.pending() : []; } catch { return []; } };
  /** Zeroes the request's unread count / mention (only when set) and waits for the chat list to settle. */
  const clearUnread = async (id: string) => {
    const chats = ports.chats(), activity = chats.activity(id);
    if (activity && (activity.unreadCount > 0 || activity.mentioned)) await chats.recordConversationActivity(id, { at: activity.at, unreadCount: 0, mentioned: false });
    await chats.settled();
  };
  /** Purges this computer's copy of the request's messages (idempotent; nothing is sent): chat-actions.ts's shared purge, then the unread. */
  const purge = async (store: Pick<DeviceStore, 'get' | 'put'>, id: string) => {
    await purgeConversationMessages(store, ports.search(), (c, text, at) => ports.saveDraft(c, text, at), id, ports.now());
    await clearUnread(id);
  };
  /** After the block applied: collects what arrived since purge() (its records and unread); an empty sweep writes nothing (no draft rewrite). */
  const sweep = async (store: Pick<DeviceStore, 'get' | 'put'>, id: string) => {
    const removed = await ports.search().deleteConversation(id);
    if (removed.length === 0) return;
    await nullMessageRecords(store, removed);
    await clearUnread(id);
  };
  return Object.freeze({
    report: (ref: string) => serial(async () => {
      if (!isRef(ref)) throw refused();
      const store = linked() ? ports.store() : null;
      if (!store) return false;
      // Off-schema account state or report record: refused whole, nothing applied, purged or sent (never overwritten).
      const state = readAccountState(store), reports = readReports(store);
      // Re-derived against the requests listed NOW: one that is no longer a request (reported, blocked, accepted, gone) does nothing.
      const request = pending().find((r) => r.ref === ref);
      if (!request) return false;
      if (request.kind !== 'direct' || !isLowerUuid(request.aci)) throw refused();
      const aci = request.aci, now = ports.now();
      if (!reports.some((r) => r.aci === aci)) await store.put(reportsNamespace, reportsRecordId, { format: reportsFormat, reports: [...reports, { aci, reportedAt: now }].slice(-maxReports) });
      await purge(store, request.id);
      const stored = state.versions[`block:${aci}`]?.[0] ?? -1;
      const outcome = await ports.emit({ v: 1, kind: 'blockSync', timestamp: Math.max(now, stored + 1), peerAci: aci, blocked: true });
      if (outcome === 'refused') throw refused();
      const done = outcome === 'sent' || outcome === 'unsent' || outcome === 'unchanged';
      if (done) await sweep(store, request.id);
      return done;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
