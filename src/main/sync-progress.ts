import { maxBatchMessages, maxDeviceId } from './delivery-codec.js';
import { isLowerUuid, maxChunks } from './sync-codec.js';

/**
 * The initial sync's progress record (sync.ts; MSGR-11.125-DESKTOP), split out so sync.ts stays under the size gate.
 * Progress lives in the per-record `inbox` namespace, where a put seals only its own record:
 *   - inbox/sync-progress (msgr-linked-state-sync/2): the scalars (pending response with its received-index bitmap,
 *     done/latest, request and backoff counts, the own-device set, the replay cursor) and `head`, the newest segment;
 *   - inbox/sync-processed-NNNNNNNN (msgr-linked-state-processed/1): the processed-guid dedup window in segments of at most
 *     processedSegmentSize guids. Remembering a guid rewrites only the newest segment; opening a new one overwrites the
 *     segment that falls out of the window (the newest processedSegments, at least rememberedEnvelopes guids) with a null
 *     tombstone (the store has no delete).
 * So persisting another chunk's progress never rewrites the processed-guid history, and never re-seals the `profile`
 * namespace, whose one sealed file also holds the applied snapshot (profile/linked-state).
 * Migration: the earlier profile/linked-state-sync record (msgr-linked-state-sync/1, the whole window in one record) is
 * read, validated as before, while no new record exists; the first save writes its window as segments, then the scalar
 * record, then tombstones the legacy record with null ONCE (a leftover is tombstoned by the next save). A null legacy record
 * reads as no progress. Any off-schema record (scalar, segment or legacy) throws 'sync state unreadable' and is never
 * overwritten: every writer reads first.
 */
export const legacyProgressNamespace = 'profile';
export const syncProgressRecordId = 'linked-state-sync', syncProgressFormat = 'msgr-linked-state-sync/1';
export const progressNamespace = 'inbox';
export const progressRecordId = 'sync-progress', progressFormat = 'msgr-linked-state-sync/2';
export const processedFormat = 'msgr-linked-state-processed/1', processedSegmentSize = 64;
export const processedSegmentId = (n: number) => `sync-processed-${String(n).padStart(8, '0')}`;
/** The phone is the account's primary, device 1: the only producer of the snapshot. */
export const primaryDeviceId = 1;
/** How many completed/superseded snapshot ids are remembered for replay safety. */
export const rememberedSnapshots = 64;
/** How many processed envelope guids are remembered at least (one maximal snapshot's worth; older ones are bounded by `done`/`latest`). */
export const rememberedEnvelopes = maxChunks;
/** Retained segments: the newest one plus enough full ones to hold rememberedEnvelopes guids. */
export const processedSegments = Math.ceil(rememberedEnvelopes / processedSegmentSize) + 1;

export type Key = Readonly<{ timestamp: number; snapshotId: string }>;
/** received: one '0'/'1' per index (the chunk bytes live in their own inbox records, never here). */
export type Pending = { timestamp: number; snapshotId: string; total: number; received: string };
/** devices: the other own devices a request addresses (always holds the phone); refresh: devices whose session must be re-installed;
 * unanswered: timer expiries since the last accepted chunk (the backoff exponent); cursor: the guid of the last inbox envelope
 * handled with every earlier one handled too, so start() replays only what follows it (the guid window alone is bounded);
 * head: the newest processed segment (-1: none); legacy: the unmigrated legacy window (null once migrated). */
export type Progress = { pending: Pending | null; done: string[]; latest: Key | null; requests: number; unanswered: number; devices: number[];
  refresh: number[]; cursor: string | null; head: number; legacy: string[] | null };
type ProgressNamespace = typeof legacyProgressNamespace | typeof progressNamespace;
export interface ProgressStore { get(namespace: ProgressNamespace, id: string): unknown; put(namespace: ProgressNamespace, id: string, value: unknown): Promise<void> }

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const unreadable = () => new Error('sync state unreadable');
export const validKey = (v: unknown): v is Key => isObject(v) && Number.isSafeInteger(v.timestamp) && isLowerUuid(v.snapshotId);
export const deviceId = (d: unknown): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= maxDeviceId;
/** Ascending, unique device ids, at most one batch's worth. */
export const deviceSet = (v: unknown): v is number[] => Array.isArray(v) && v.length <= maxBatchMessages && v.every(deviceId)
  && v.every((d, i) => i === 0 || (v[i - 1] as number) < d);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((g) => typeof g === 'string');

/** The scalar fields shared by both formats, validated exactly as the legacy reader always did. */
function scalarsOk(v: Record<string, unknown>): boolean {
  const p: unknown = v.pending;
  const pending = isObject(p) ? p : null;
  const received: unknown = pending?.received;
  const total: unknown = pending?.total;
  const pendingOk = p === null || (validKey(p) && typeof total === 'number' && Number.isInteger(total) && total >= 1 && total <= maxChunks
    && typeof received === 'string' && received.length === total && /^[01]+$/.test(received));
  return pendingOk && Array.isArray(v.done) && (v.latest === null || validKey(v.latest)) && Number.isSafeInteger(v.requests)
    && Number.isSafeInteger(v.unanswered) && (v.unanswered as number) >= 0
    && deviceSet(v.devices) && v.devices.includes(primaryDeviceId) && deviceSet(v.refresh);
}
const scalars = (v: Record<string, unknown>) => structuredClone({ pending: v.pending, done: v.done, latest: v.latest, requests: v.requests,
  unanswered: v.unanswered, devices: v.devices, refresh: v.refresh }) as Omit<Progress, 'cursor' | 'head' | 'legacy'>;

/** The progress: the new records, else the legacy record (fail closed: an off-schema record throws, never partial). */
export function readProgress(store: Pick<ProgressStore, 'get'>): Progress {
  const v = store.get(progressNamespace, progressRecordId);
  if (v !== undefined) {
    if (!isObject(v) || v.format !== progressFormat || !scalarsOk(v) || !strings(v.done) || !Number.isSafeInteger(v.head) || (v.head as number) < -1
      || !(v.cursor === null || typeof v.cursor === 'string')) throw unreadable();
    return { ...scalars(v), cursor: v.cursor, head: v.head as number, legacy: null };
  }
  const l = store.get(legacyProgressNamespace, syncProgressRecordId);
  if (l === undefined || l === null) {
    return { pending: null, done: [], latest: null, requests: 0, unanswered: 0, devices: [primaryDeviceId], refresh: [], cursor: null, head: -1, legacy: [] };
  }
  if (!isObject(l) || l.format !== syncProgressFormat || !strings(l.processed) || !scalarsOk(l)
    || !(l.cursor === undefined || l.cursor === null || typeof l.cursor === 'string')) throw unreadable();
  // A record written before the cursor existed replays from the start once (the guid window still dedups it).
  return { ...scalars(l), cursor: l.cursor ?? null, head: -1, legacy: [...l.processed] };
}

/** One processed segment's guids (a missing or tombstoned one is empty; off-schema throws). */
function segment(store: Pick<ProgressStore, 'get'>, n: number): string[] {
  const v = store.get(progressNamespace, processedSegmentId(n));
  if (v === undefined || v === null) return [];
  if (!isObject(v) || v.format !== processedFormat || !strings(v.guids) || v.guids.length > processedSegmentSize) throw unreadable();
  return v.guids;
}

/** Whether this guid is in the retained window (the legacy window until migrated). */
export function seen(store: Pick<ProgressStore, 'get'>, progress: Progress, guid: string): boolean {
  if (progress.legacy) return progress.legacy.includes(guid);
  for (let n = progress.head; n >= 0 && n > progress.head - processedSegments; n--) if (segment(store, n).includes(guid)) return true;
  return false;
}

/**
 * Persists `progress` (read by readProgress in this same job), remembering `guid` when given: at most one segment (plus a
 * tombstone when one leaves the window) and the scalar record when it changed. Unmigrated, it migrates first (see above).
 * `progress` is updated in place (head, legacy) so it stays coherent with what was written.
 */
export async function saveProgress(store: ProgressStore, progress: Progress, guid?: string): Promise<void> {
  const put = (n: number, guids: string[]) => store.put(progressNamespace, processedSegmentId(n), { format: processedFormat, guids });
  if (progress.legacy) {
    const window = (guid === undefined ? progress.legacy : [...progress.legacy, guid]).slice(-rememberedEnvelopes);
    let head = -1;
    for (let i = 0; i < window.length; i += processedSegmentSize) await put(++head, window.slice(i, i + processedSegmentSize));
    progress.head = head; progress.legacy = null;
  } else if (guid !== undefined) {
    const current = progress.head >= 0 ? segment(store, progress.head) : null;
    if (current && current.length < processedSegmentSize) await put(progress.head, [...current, guid]);
    else {
      await put(++progress.head, [guid]);
      const evicted = progress.head - processedSegments;
      if (evicted >= 0) await store.put(progressNamespace, processedSegmentId(evicted), null);
    }
  }
  const { pending, done, latest, requests, unanswered, devices, refresh, cursor, head } = progress;
  const record = { format: progressFormat, head, pending, done, latest, requests, unanswered, devices, refresh, cursor };
  if (JSON.stringify(store.get(progressNamespace, progressRecordId)) !== JSON.stringify(record)) await store.put(progressNamespace, progressRecordId, record);
  const legacy = store.get(legacyProgressNamespace, syncProgressRecordId);
  if (legacy !== undefined && legacy !== null) await store.put(legacyProgressNamespace, syncProgressRecordId, null);
}
