import { maxBatchMessages, maxDeviceId } from './delivery-codec.js';
import { syncNamespace, type Ready } from './sync.js';

/**
 * messages.ts's sealed progress record (msgr-messages/1), split out unchanged (MSGR-14.16-DESKTOP, to keep messages.ts under the
 * source-size gate): its shape, its fail-closed reader and writer and the retained-item helpers. messages.ts re-exports every
 * public name, so its callers are unchanged. Nothing logs.
 * MSGR-11.79-DESKTOP: the record lives in the per-record `inbox` namespace (inbox/messages-progress), so a received text's cursor
 * or a send's progress write never re-seals the whole-namespace profile file (its applied snapshot and account state), as
 * sync-progress.ts (MSGR-11.125-DESKTOP). The earlier profile/messages record is read as a validated fallback (null = none); the
 * first save writes the new record, then tombstones the legacy one with null ONCE (a leftover is tombstoned by the next save).
 * Any off-schema record throws 'message state unreadable' and, since every save re-reads first, is never overwritten.
 */
export const messagesRecordId = 'messages-progress', messagesNamespace = 'inbox', messagesFormat = 'msgr-messages/1';
export const legacyMessagesNamespace = syncNamespace, legacyMessagesRecordId = 'messages';
export const maxRetained = 256, maxPeers = 5000;
export const maxGroups = 1000, maxRoster = 1000;
export type Retained = { peerAci: string; timestamp: number; doc: string };
export type RetainedGroup = { groupId: string; timestamp: number; doc: string };
export type Outbound = Retained | RetainedGroup;
export type Progress = { format: typeof messagesFormat; devices: Record<string, number[]>; refresh: Record<string, number[]>; sends: number;
  outbound: Outbound[]; processed: string[]; cursor: string | null; absent: Record<string, string[]>; distributed: Record<string, string[]> };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const device = (d: unknown): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= maxDeviceId;
const deviceList = (v: unknown): v is number[] => Array.isArray(v) && v.length <= maxBatchMessages && v.every(device);
const perPeer = (v: unknown): v is Record<string, number[]> => isObject(v) && Object.keys(v).length <= maxPeers && Object.values(v).every(deviceList);
const retained = (v: unknown): v is Outbound => isObject(v) && Number.isSafeInteger(v.timestamp) && typeof v.doc === 'string'
  && ((Object.keys(v).join() === 'peerAci,timestamp,doc' && typeof v.peerAci === 'string')
    || (Object.keys(v).join() === 'groupId,timestamp,doc' && typeof v.groupId === 'string'));
export const isGroupItem = (o: Outbound): o is RetainedGroup => 'groupId' in o;
export const sameItem = (a: Outbound, b: Outbound) => a.timestamp === b.timestamp
  && (isGroupItem(a) ? isGroupItem(b) && a.groupId === b.groupId : !isGroupItem(b) && a.peerAci === b.peerAci);
const perGroup = (v: unknown): v is Record<string, string[]> => isObject(v) && Object.keys(v).length <= maxGroups
  && Object.values(v).every((l) => Array.isArray(l) && l.length <= maxRoster * 8 && l.every((s) => typeof s === 'string'));
export const emptyProgress = (): Progress => ({ format: messagesFormat, devices: {}, refresh: {}, sends: 0, outbound: [], processed: [], cursor: null, absent: {}, distributed: {} });
/** missing -> empty; off-schema -> throws (fail closed, never overwritten). The inbox record, else the legacy profile one. */
export function readMessagesProgress(store: Pick<Ready['store'], 'get'>): Progress {
  const current = store.get(messagesNamespace, messagesRecordId);
  const v = current !== undefined ? current : store.get(legacyMessagesNamespace, legacyMessagesRecordId);
  if (v === undefined || v === null) return emptyProgress(); // a null record (never written as such) is no progress, never a fallback
  if (!isObject(v) || Object.keys(v).join() !== 'format,devices,refresh,sends,outbound,processed,cursor,absent,distributed' || v.format !== messagesFormat
    || !perPeer(v.devices) || !perPeer(v.refresh) || !Number.isSafeInteger(v.sends) || !Array.isArray(v.outbound) || v.outbound.length > maxRetained
    || !v.outbound.every(retained) || !Array.isArray(v.processed) || !v.processed.every((g) => typeof g === 'string')
    || !(v.cursor === null || typeof v.cursor === 'string') || !perGroup(v.absent) || !perGroup(v.distributed)) throw new Error('message state unreadable');
  return structuredClone(v) as unknown as Progress;
}
/** MSGR-11.79-DESKTOP: writes inbox/messages-progress (re-reading what is stored first, so an off-schema record is never
 * overwritten), then tombstones a remaining legacy profile/messages record with null ONCE. */
export async function writeMessagesProgress(store: Pick<Ready['store'], 'get' | 'put'>, progress: Progress): Promise<void> {
  readMessagesProgress(store);
  await store.put(messagesNamespace, messagesRecordId, progress);
  const legacy = store.get(legacyMessagesNamespace, legacyMessagesRecordId);
  if (legacy !== undefined && legacy !== null) await store.put(legacyMessagesNamespace, legacyMessagesRecordId, null);
}

/** The latest progress with ONE handled guid recorded; null keeps the cursor behind an earlier unfinished envelope.
 * MSGR-23.4 also uses this for a story refused before decrypt: only a guid is retained, never sender or document bytes. */
export function processedEnvelope(store: Pick<Ready['store'], 'get'>, guid: string, cursor: string | null, limit: number): Progress {
  const latest = readMessagesProgress(store);
  latest.processed = [...latest.processed, guid].slice(-limit);
  if (cursor !== null) latest.cursor = cursor;
  return latest;
}
