import type { DeviceStore } from './device-store.js';
import { isLowerUuid } from './sync-codec.js';

/**
 * The screenshot-requirement state of THIS computer (MSGR-33.11-DESKTOP), main process only, as ONE sealed record of the encrypted
 * device store: inbox/screenshot-policy, exactly {format: msgr-screenshot/1, peers, groups, lockSent, locks}:
 *   - peers {<peer aci>: {on, ts}}: the PEER's requirement of this account (a received screenshotPolicy, or a text that restated it),
 *     newest by the document's timestamp. THIS account's own requirement of a peer is the other direction and lives in the converged
 *     account state (account-sync-reducers.ts shotsreq:<aci>), never here, so neither direction can overwrite the other;
 *   - groups {<groupId>: {on, revision}}: the group's plaintext blockScreenshotters at the last fetched revision (absent = never
 *     fetched, treated as off: the named gap), the silent baseline of the "now required" system row;
 *   - lockSent {<peer aci>: {locked, ts}}: the last lock state this computer sent for a direct chat (absent counts as false);
 *   - locks {<peer aci>: {<deviceId>: {locked, ts}}}: each of the peer's devices' newest screenshotLock report.
 * An absent record is the empty state. An off-schema record fails closed: every read throws and it is NEVER overwritten (the lock
 * rule reads that as LOCKED). Writes are serialized, bounded, and the record is wiped with the store. Nothing here logs.
 */
export const screenshotNamespace = 'inbox', screenshotRecordId = 'screenshot-policy', screenshotFormat = 'msgr-screenshot/1';
export const maxScreenshotPeers = 10_000, maxScreenshotGroups = 10_000, maxLockDevices = 64;
export type Flag = Readonly<{ on: boolean; ts: number }>;
export type GroupFlag = Readonly<{ on: boolean; revision: number }>;
export type LockMark = Readonly<{ locked: boolean; ts: number }>;
export type ShotState = Readonly<{ peers: Readonly<Record<string, Flag>>; groups: Readonly<Record<string, GroupFlag>>;
  lockSent: Readonly<Record<string, LockMark>>; locks: Readonly<Record<string, Readonly<Record<string, LockMark>>>> }>;
export const emptyShotState: ShotState = Object.freeze({ peers: Object.freeze({}), groups: Object.freeze({}), lockSent: Object.freeze({}), locks: Object.freeze({}) });
export type ShotStore = Pick<DeviceStore, 'get' | 'put'>;
export interface ScreenshotStatePorts {
  /** The open device store, or null (closed, wiping): the state reads empty and nothing is written. */
  store(): ShotStore | null;
}
export interface ScreenshotState {
  /** The state now; empty when absent or the store is closed; THROWS when the record is off-schema (callers fail closed). */
  read(): ShotState;
  /** Serialized read-modify-write: `edit` answers the next state, or null for no change. False = nothing written; rejects when off-schema. */
  update(edit: (state: ShotState) => ShotState | null): Promise<boolean>;
  settled(): Promise<void>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const exact = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).length === keys.length && keys.every((k, i) => Object.keys(v)[i] === k);
const mark = (v: unknown, flag: 'on' | 'locked'): v is Record<string, unknown> => isObject(v) && exact(v, [flag, 'ts']) && typeof v[flag] === 'boolean' && count(v.ts);
const refused = () => new Error('screenshot state unreadable');
/** The record as a state, null when off-schema (exact keys in order; lowercase-uuid ids; booleans; safe-integer times). */
function decode(v: unknown): ShotState | null {
  if (!isObject(v) || !exact(v, ['format', 'peers', 'groups', 'lockSent', 'locks']) || v.format !== screenshotFormat
    || !isObject(v.peers) || !isObject(v.groups) || !isObject(v.lockSent) || !isObject(v.locks)) return null;
  const peers = Object.entries(v.peers), groups = Object.entries(v.groups), sent = Object.entries(v.lockSent), locks = Object.entries(v.locks);
  if (peers.length > maxScreenshotPeers || groups.length > maxScreenshotGroups || sent.length > maxScreenshotPeers || locks.length > maxScreenshotPeers) return null;
  if (!peers.every(([k, x]) => isLowerUuid(k) && mark(x, 'on')) || !sent.every(([k, x]) => isLowerUuid(k) && mark(x, 'locked'))
    || !groups.every(([k, x]) => isLowerUuid(k) && isObject(x) && exact(x, ['on', 'revision']) && typeof x.on === 'boolean' && count(x.revision) && x.revision >= 1)
    || !locks.every(([k, x]) => isLowerUuid(k) && isObject(x) && Object.entries(x).length <= maxLockDevices
      && Object.entries(x).every(([d, m]) => /^[1-9][0-9]{0,5}$/.test(d) && mark(m, 'locked')))) return null;
  return v as unknown as ShotState;
}
/** The record's bytes as stored (the same exact key order the reader demands). */
const encode = (s: ShotState) => ({ format: screenshotFormat, peers: s.peers, groups: s.groups, lockSent: s.lockSent, locks: s.locks });

export function createScreenshotState(ports: ScreenshotStatePorts): ScreenshotState {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  // The chat list asks once per row per poll: a record already validated is not validated again (the store hands back the same object until a write).
  const validated = new WeakMap<object, ShotState>();
  const readFrom = (store: ShotStore | null): ShotState => {
    if (!store) return emptyShotState;
    const v = store.get(screenshotNamespace, screenshotRecordId);
    if (v === undefined || v === null) return emptyShotState;
    const known = typeof v === 'object' ? validated.get(v) : undefined;
    if (known) return known;
    const state = decode(v);
    if (!state) throw refused();
    validated.set(v as object, state);
    return state;
  };
  return Object.freeze({
    read: () => readFrom(ports.store()),
    update: (edit: (state: ShotState) => ShotState | null) => serial(async () => {
      const store = ports.store();
      if (!store) return false;
      const next = edit(readFrom(store));
      if (next === null) return false;
      if (!decode(encode(next))) throw refused(); // a refused write: never persists what the reader would refuse
      await store.put(screenshotNamespace, screenshotRecordId, encode(next));
      return true;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
