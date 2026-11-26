import { maxBatchMessages, maxDeviceId } from './delivery-codec.js';
import { isLowerUuid, maxChunks } from './sync-codec.js';

/**
 * The initial sync's progress record (sync.ts; MSGR-11.125-DESKTOP), split out so sync.ts stays under the size gate.
 * Progress lives in the per-record `inbox` namespace, where a put seals only its own record:
 *   - inbox/sync-progress (msgr-linked-state-sync/3): the scalars (pending response with its received-index bitmap,
 *     done/latest, request and backoff counts, the own-device set, the replay cursor) and `head`, the newest segment's
 *     LOGICAL number (it only ever increases);
 *   - inbox/sync-processed-NNNNNNNN (msgr-linked-state-processed/1): the processed-guid dedup window in segments of at most
 *     processedSegmentSize guids, logical segment n kept in the ring slot n % processedSegments (MSGR-11.145-DESKTOP).
 *     Remembering a guid rewrites only the newest segment; opening a new one overwrites the slot of the segment that falls
 *     out of the window (the newest processedSegments, at least rememberedEnvelopes guids), so at most processedSegments
 *     segment records ever exist and eviction writes no tombstone (the store has no delete, so a null would stay forever).
 * So persisting another chunk's progress never rewrites the processed-guid history, and never re-seals the `profile`
 * namespace, whose one sealed file also holds the applied snapshot (profile/linked-state).
 * Migration: the earlier profile/linked-state-sync record (msgr-linked-state-sync/1, the whole window in one record) is
 * read, validated as before, while no new record exists; the first save writes its window as segments, then the scalar
 * record, then tombstones the legacy record with null ONCE (a leftover is tombstoned by the next save). A null legacy record
 * reads as no progress. A msgr-linked-state-sync/2 scalar (segment n at the absolute id n, each eviction a permanent null)
 * is read, validated the same way, as `absolute` (only head >= processedSegments differs from the ring); the first save moves
 * the retained segments numbered >= processedSegments into their slots (below the window, so evicted), tombstones those
 * absolute ids with null ONCE (at most processedSegments; while the scalar is still /2 a null absolute id reads its slot, so
 * a stop anywhere in between loses nothing), then writes the /3 scalar. The nulls the /2 layout left below its window stay
 * (no delete). Any off-schema record (scalar, segment or legacy) throws 'sync state unreadable' and is never overwritten:
 * every writer reads first.
 */
export const legacyProgressNamespace = 'profile';
export const syncProgressRecordId = 'linked-state-sync', syncProgressFormat = 'msgr-linked-state-sync/1';
export const progressNamespace = 'inbox';
export const progressRecordId = 'sync-progress', progressFormat = 'msgr-linked-state-sync/3';
/** The earlier scalar format (segments at absolute ids), read as a fallback and migrated by the next save. */
export const absoluteProgressFormat = 'msgr-linked-state-sync/2';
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
 * head: the newest processed segment's logical number (-1: none); legacy: the unmigrated legacy window (null once migrated);
 * absolute: read from a /2 scalar whose segments sit at absolute ids (false once migrated, and for head < processedSegments). */
export type Progress = { pending: Pending | null; done: string[]; latest: Key | null; requests: number; unanswered: number; devices: number[];
  refresh: number[]; cursor: string | null; head: number; legacy: string[] | null; absolute?: boolean };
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
    if (!isObject(v) || (v.format !== progressFormat && v.format !== absoluteProgressFormat) || !scalarsOk(v) || !strings(v.done)
      || !Number.isSafeInteger(v.head) || (v.head as number) < -1 || !(v.cursor === null || typeof v.cursor === 'string')) throw unreadable();
    const head = v.head as number;
    return { ...scalars(v), cursor: v.cursor, head, legacy: null, absolute: v.format === absoluteProgressFormat && head >= processedSegments };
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

/** The ring slot holding logical segment n. */
const slotOf = (n: number) => n % processedSegments;

/** One stored segment record's guids (null when missing or tombstoned; off-schema throws). */
function stored(store: Pick<ProgressStore, 'get'>, id: string): string[] | null {
  const v = store.get(progressNamespace, id);
  if (v === undefined || v === null) return null;
  if (!isObject(v) || v.format !== processedFormat || !strings(v.guids) || v.guids.length > processedSegmentSize) throw unreadable();
  return v.guids;
}

/** Logical segment n's guids: its ring slot; unmigrated (/2), its absolute id, or its slot once a migration tombstoned that id. */
function segment(store: Pick<ProgressStore, 'get'>, progress: Progress, n: number): string[] {
  return (progress.absolute ? stored(store, processedSegmentId(n)) : null) ?? stored(store, processedSegmentId(slotOf(n))) ?? [];
}

/** Whether this guid is in the retained window (the legacy window until migrated). */
export function seen(store: Pick<ProgressStore, 'get'>, progress: Progress, guid: string): boolean {
  if (progress.legacy) return progress.legacy.includes(guid);
  for (let n = progress.head; n >= 0 && n > progress.head - processedSegments; n--) if (segment(store, progress, n).includes(guid)) return true;
  return false;
}

/**
 * Persists `progress` (read by readProgress in this same job), remembering `guid` when given: one segment write per
 * processedSegmentSize guids remembered (a single guid: at most one segment) and the scalar record when it changed.
 * MSGR-11.138-DESKTOP: several guids (start()'s one replay checkpoint) fill the newest segment, then open new ring slots
 * exactly as single guids would (each reused slot read first, no eviction null), skipping guids whose segment would leave the
 * window within the same call, so each slot is put at most once. Unmigrated, it migrates first (see above).
 * `progress` is updated in place (head, legacy, absolute) so it stays coherent with what was written.
 */
export async function saveProgress(store: ProgressStore, progress: Progress, guid?: string | readonly string[]): Promise<void> {
  const put = (n: number, guids: string[]) => store.put(progressNamespace, processedSegmentId(slotOf(n)), { format: processedFormat, guids });
  const remembered = guid === undefined ? [] : typeof guid === 'string' ? [guid] : [...guid];
  if (progress.absolute) {
    // Every record this touches is read first (fail closed): each moved segment and the evicted slot it goes to.
    const moved: [number, string[]][] = [];
    for (let n = Math.max(processedSegments, progress.head - processedSegments + 1); n <= progress.head; n++) {
      stored(store, processedSegmentId(slotOf(n)));
      moved.push([n, segment(store, progress, n)]);
    }
    for (const [n, guids] of moved) await put(n, guids);
    for (const [n] of moved) {
      const v = store.get(progressNamespace, processedSegmentId(n));
      if (v !== undefined && v !== null) await store.put(progressNamespace, processedSegmentId(n), null);
    }
    progress.absolute = false;
  }
  if (progress.legacy) {
    const window = [...progress.legacy, ...remembered].slice(-rememberedEnvelopes);
    let head = -1;
    for (let i = 0; i < window.length; i += processedSegmentSize) await put(++head, window.slice(i, i + processedSegmentSize));
    progress.head = head; progress.legacy = null;
  } else if (remembered.length > 0) {
    let current = progress.head >= 0 ? segment(store, progress, progress.head) : null, dirty = false;
    // Guids landing in a segment that leaves the window within this same save are skipped (as the legacy branch trims), so
    // no ring slot is put twice in one call; the first kept guid always starts a segment, so only the slots written are read.
    const room = current ? Math.max(0, processedSegmentSize - current.length) : 0;
    const segmentOf = (i: number) => (i < room ? progress.head : progress.head + 1 + Math.floor((i - room) / processedSegmentSize));
    const oldest = segmentOf(remembered.length - 1) - processedSegments + 1;
    const first = remembered.findIndex((_g, i) => segmentOf(i) >= oldest);
    if (first > 0) { progress.head = segmentOf(first) - 1; current = null; }
    for (const g of remembered.slice(first)) {
      if (!current || current.length >= processedSegmentSize) {
        if (dirty && current) await put(progress.head, current);
        // The reused slot holds the segment leaving the window: read first, so an off-schema occupant is never overwritten.
        segment(store, progress, progress.head + 1);
        progress.head++; current = []; dirty = false;
      }
      current = [...current, g]; dirty = true;
    }
    if (dirty && current) await put(progress.head, current);
  }
  const { pending, done, latest, requests, unanswered, devices, refresh, cursor, head } = progress;
  const record = { format: progressFormat, head, pending, done, latest, requests, unanswered, devices, refresh, cursor };
  if (JSON.stringify(store.get(progressNamespace, progressRecordId)) !== JSON.stringify(record)) await store.put(progressNamespace, progressRecordId, record);
  const legacy = store.get(legacyProgressNamespace, syncProgressRecordId);
  if (legacy !== undefined && legacy !== null) await store.put(legacyProgressNamespace, syncProgressRecordId, null);
}
