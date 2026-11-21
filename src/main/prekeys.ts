import { randomInt } from 'node:crypto';
import type { DeviceStore } from './device-store.js';

/**
 * Linked-device prekey maintenance (MSGR-12.5-DESKTOP), main-process only: no renderer capability reaches it.
 * One maintenance tick over the encrypted device store's protocol/prekey-state record:
 *   1. consumed one-time EC and Kyber records are removed (MSGR-11.63-DESKTOP: so repeated refills cannot grow the record
 *      that every tick clones and re-seals) and their ids stay reserved; a pending upload is retried without consumed
 *      keys before new generation;
 *   2. otherwise the server-reported one-time pool counts (GET /v1/keys/count) are read, the signed EC prekey and the
 *      Kyber-1024 last-resort prekey rotate once 48 hours have elapsed, and each one-time pool (EC and PQ) whose
 *      server count is below `refillThreshold` is topped back up to `poolTarget` (the server's per-pool cap);
 *   3. every generated key is re-derived natively (generator.verify: libsignal record, id, public key, identity
 *      signature) and refused before anything is stored when it does not verify;
 *   4. every new private half (inside its libsignal record) is persisted encrypted BEFORE any public half is sent;
 *   5. the upload goes out as the msgr-prekey-upload-v1 body of the authenticated PUT /v1/keys (MSGR-1.5/1.10-SERVER).
 * Only a confirmed upload (204) clears the pending set; a failed, rejected or thrown publication keeps every key, and
 * the next tick republishes the same body without regenerating, except for one-time keys consumed in the meantime.
 * A rotation waits until the previous one is confirmed,
 * and the previous signed/last-resort prekey is kept for one rotation period so in-flight sessions still complete.
 * This module never reads or writes the 'session' namespace and never logs; results carry no key material.
 *
 * The generator is the native libsignal seam (link-native.ts prekeyNative, signing with the linked identity from
 * msgr-linked-device-context-v1) and the publisher is the authenticated device API (prekey-ports.ts).
 */
export const rotationIntervalMs = 48 * 60 * 60 * 1000;
export const refillThreshold = 10;
/** The server keeps at most 100 one-time keys per device per pool (msgr-server ONE_TIME_POOL_CAP), so refill tops up to it. */
export const poolTarget = 100;
/** The scheduler's longest wait between ticks; a due rotation shortens it. */
export const maintenanceIntervalMs = 60 * 60 * 1000;
export const prekeyStateId = 'prekey-state';
export const prekeyStateVersion = 2;
export const usedPrekeysRecordId = 'prekeys-used', usedPrekeysFormat = 'msgr-prekeys-used/1';
type PrekeyStore = { get(namespace: 'protocol', id: string): unknown; put(namespace: 'protocol', id: string, value: unknown): Promise<void>;
  /** device-store.ts putMany: one sealed write of several protocol records (MSGR-11.144-DESKTOP). */
  putMany?(namespace: 'protocol', records: readonly (readonly [string, unknown])[]): Promise<void> };
/** The session queue a tick's store work runs on (main.ts: initialSync.exclusive); by default the work runs at once. */
export type Exclusive = <T>(work: () => Promise<T>) => Promise<T>;
const runNow: Exclusive = (work) => work();
/**
 * msgr-prekey-upload-v1 wire formats, fixed by the governing MSGR-1.10-SERVER decision (contracts/msgr-1-10-server.yaml):
 * Curve25519 keys travel serialized (0x05 + 32 = 33 bytes); Kyber-1024 keys travel RAW, libsignal's 1569-byte
 * serialization without its 0x08 type byte (1568 bytes); every signature is the identity key's 64-byte XEdDSA
 * signature over the SERIALIZED key (so a Kyber signature covers 0x08 || raw).
 */
export const prekeyWire = Object.freeze({ ecType: 0x05, ecBytes: 33, kemType: 0x08, kemSerializedBytes: 1569, kemWireBytes: 1568,
  signatureBytes: 64, maxKeyId: 0xffffff });
/** The PUT /v1/keys body fields in wire order; every one is sent, none is ever null. */
export const keyUploadFields = Object.freeze(['identityKey', 'signedPreKey', 'pqLastResortPreKey', 'oneTimePreKeys', 'pqOneTimePreKeys'] as const);

export type PrekeyKind = 'signed' | 'lastResort' | 'oneTime' | 'pq';
/** One generated prekey: the serialized public key, the identity signature (signed kinds) and the private libsignal record. */
export interface GeneratedPrekey { id: number; publicKey: Uint8Array; signature?: Uint8Array; record: Uint8Array }
export interface PrekeyGenerator {
  /** The 33-byte serialized identity public key that signs every signed prekey. */
  identityKey(): Uint8Array;
  generateSignedPrekey(id: number, timestamp: number): Promise<GeneratedPrekey>;
  generateOneTimePrekeys(ids: readonly number[]): Promise<GeneratedPrekey[]>;
  generatePqPrekeys(ids: readonly number[], timestamp: number): Promise<GeneratedPrekey[]>;
  /** Native re-derivation of one generated key (link-native.ts verifyPrekey); false refuses it. */
  verify(kind: PrekeyKind, key: GeneratedPrekey): boolean;
}
export interface WireOneTimeKey { keyId: number; publicKey: string }
export interface WireSignedKey extends WireOneTimeKey { signature: string }
/** The msgr-prekey-upload-v1 body (base64 fields): all five fields required and non-null. */
export interface KeyUploadBody {
  identityKey: string; signedPreKey: WireSignedKey; pqLastResortPreKey: WireSignedKey;
  oneTimePreKeys: WireOneTimeKey[]; pqOneTimePreKeys: WireSignedKey[];
}
/** GET /v1/keys/count: the one-time keys the server still holds for this device, per pool. */
export interface KeyCounts { oneTime: number; pqOneTime: number }
/** The authenticated device API. Only `{ ok: true }` (a 204) confirms; anything else, or a throw, leaves the upload pending. */
export interface PrekeyPublisher { counts(): Promise<KeyCounts>; publish(body: KeyUploadBody): Promise<{ ok: boolean }> }
export interface PrekeyMaintenance { store: Pick<DeviceStore, 'get' | 'put'>; now: number; generator?: PrekeyGenerator; publisher?: PrekeyPublisher;
  signal?: AbortSignal; exclusive?: Exclusive }
export type PrekeyFailure = 'not-provisioned' | 'invalid-clock' | 'state-unreadable' | 'counts-failed' | 'generator-failed'
  | 'invalid-key-material' | 'persist-failed' | 'publish-failed' | 'stopped';
export type PrekeyMaintenanceResult =
  | { ok: true; rotated: boolean; refilled: { oneTime: number; pq: number }; published: boolean; rotationDueAt: number }
  | { ok: false; reason: PrekeyFailure; recoverable: boolean };

interface StoredPrekey { id: number; publicKey: string; record: string }
interface StoredSignedPrekey extends StoredPrekey { signature: string }
interface StoredRotatingPrekey extends StoredSignedPrekey { createdAt: number }
interface PrekeyState {
  version: typeof prekeyStateVersion;
  signed: { current: StoredRotatingPrekey; previous: StoredRotatingPrekey | null };
  lastResort: { current: StoredRotatingPrekey; previous: StoredRotatingPrekey | null };
  oneTime: StoredPrekey[];
  pq: StoredSignedPrekey[];
  nextId: { signed: number; oneTime: number; pq: number };
  unpublished: { signed: boolean; lastResort: boolean; oneTime: number[]; pq: number[] };
}

/** True once 48 hours have elapsed since `createdAt`; a clock that moved backwards never rotates. */
export function shouldRotateSignedPrekey(createdAt: number, now: number): boolean {
  return now - createdAt >= rotationIntervalMs;
}
/** How many keys to generate for a pool the server reports holding `serverCount` keys: none at 10 or more, else up to the cap. */
export function refillCount(serverCount: number): number {
  return serverCount >= refillThreshold ? 0 : poolTarget - serverCount;
}
/** The scheduler's wait after a tick: the hourly interval, shortened to the moment the next rotation falls due. */
export function nextMaintenanceDelay(result: PrekeyMaintenanceResult | null, now: number): number {
  if (!result?.ok) return maintenanceIntervalMs;
  return Math.max(0, Math.min(maintenanceIntervalMs, result.rotationDueAt - now));
}
export interface PrekeyScheduler { kick(): Promise<void>; stop(): Promise<void> }
/**
 * The production scheduler main.ts runs: ticks are serialized (never two at once); after each tick one timer is armed
 * for nextMaintenanceDelay(). `timer(fn, ms)` returns its own cancel; kick() runs a tick now (launch, a fresh link) and
 * resolves when that tick has finished. stop() synchronously aborts that worker's signal and disarms it for good,
 * then resolves once any in-flight tick has finished, before a wipe closes and deletes the store it is using. A tick only
 * waiting for the session queue has nothing in flight: it ends at once (maintainPrekeys, MSGR-11.144-DESKTOP).
 */
export function schedulePrekeys({ run, now, timer }: { run: (signal: AbortSignal) => Promise<PrekeyMaintenanceResult | null>; now: () => number;
  timer: (fn: () => void, ms: number) => () => void }): PrekeyScheduler {
  let chain: Promise<void> = Promise.resolve(), cancel: (() => void) | null = null, stopped = false;
  const controller = new AbortController();
  const kick = (): Promise<void> => {
    if (stopped) return chain;
    chain = chain.then(async () => {
      if (stopped) return;
      let result: PrekeyMaintenanceResult | null = null;
      try { result = await run(controller.signal); } catch { result = null; }
      if (stopped) return;
      cancel?.();
      cancel = timer(() => { void kick(); }, nextMaintenanceDelay(result, now()));
    });
    return chain;
  };
  return Object.freeze({ kick, stop: () => { stopped = true; controller.abort(); cancel?.(); cancel = null; return chain.catch(() => undefined); } });
}

const failed = (reason: PrekeyFailure, recoverable: boolean): PrekeyMaintenanceResult => ({ ok: false, reason, recoverable });
class Refused extends Error { constructor(readonly reason: PrekeyFailure, readonly recoverable: boolean) { super('prekeys refused'); } }
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= prekeyWire.maxKeyId;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

/** `count` fresh ids from `next`, wrapping within 1..maxKeyId and skipping every id still held locally. */
function allocate(next: number, count: number, taken: ReadonlySet<number>): { ids: number[]; next: number } {
  const ids: number[] = [];
  for (let guard = 0; ids.length < count && guard <= prekeyWire.maxKeyId; guard++) {
    if (!taken.has(next)) ids.push(next);
    next = next >= prekeyWire.maxKeyId ? 1 : next + 1;
  }
  if (ids.length !== count) throw new Refused('invalid-key-material', false);
  return { ids, next };
}
/** Refuses generator output that is not the wire shape for its kind or that the native verifier does not re-derive. */
function checked(generator: PrekeyGenerator, kind: PrekeyKind, value: unknown, id: number, taken: Set<number>): StoredPrekey | StoredSignedPrekey {
  const ec = kind === 'signed' || kind === 'oneTime', signed = kind !== 'oneTime';
  const bytes = (v: unknown, length?: number): v is Uint8Array => v instanceof Uint8Array && (length === undefined ? v.length > 0 : v.length === length);
  const shaped = isObject(value) && value.id === id && !taken.has(id) && bytes(value.record)
    && bytes(value.publicKey, ec ? prekeyWire.ecBytes : prekeyWire.kemSerializedBytes)
    && value.publicKey[0] === (ec ? prekeyWire.ecType : prekeyWire.kemType)
    && (signed ? bytes(value.signature, prekeyWire.signatureBytes) : value.signature === undefined);
  let verified = false;
  if (shaped) { try { verified = generator.verify(kind, value as unknown as GeneratedPrekey) === true; } catch { verified = false; } }
  if (!verified) throw new Refused('invalid-key-material', false);
  taken.add(id);
  const v = value as unknown as GeneratedPrekey;
  const stored: StoredPrekey = { id, publicKey: b64(v.publicKey), record: b64(v.record) };
  return signed ? { ...stored, signature: b64(v.signature as Uint8Array) } : stored;
}
async function generated<T>(produce: () => Promise<T>): Promise<T> {
  try { return await produce(); } catch { throw new Refused('generator-failed', true); }
}
function parseState(value: unknown): PrekeyState | null {
  const key = (v: unknown, signed: boolean, rotating: boolean) => isObject(v) && isId(v.id) && typeof v.publicKey === 'string'
    && typeof v.record === 'string' && (!signed || typeof v.signature === 'string') && (!rotating || Number.isFinite(v.createdAt));
  const pair = (v: unknown) => isObject(v) && key(v.current, true, true) && (v.previous === null || key(v.previous, true, true));
  const ids = (v: unknown) => Array.isArray(v) && v.every(isId);
  if (!isObject(value) || value.version !== prekeyStateVersion || !pair(value.signed) || !pair(value.lastResort)) return null;
  if (!Array.isArray(value.oneTime) || !value.oneTime.every((k) => key(k, false, false))) return null;
  if (!Array.isArray(value.pq) || !value.pq.every((k) => key(k, true, false))) return null;
  const { nextId, unpublished } = value;
  if (!isObject(nextId) || !isId(nextId.signed) || !isId(nextId.oneTime) || !isId(nextId.pq)) return null;
  if (!isObject(unpublished) || typeof unpublished.signed !== 'boolean' || typeof unpublished.lastResort !== 'boolean'
    || !ids(unpublished.oneTime) || !ids(unpublished.pq)) return null;
  return value as unknown as PrekeyState;
}
/** Durable reuse protection, shared with the native session adapter. Unreadable protection must never become an empty set. */
export function readUsedPrekeys(store: Pick<PrekeyStore, 'get'>): { oneTime: Set<number>; pq: Set<number> } {
  const value = store.get('protocol', usedPrekeysRecordId);
  if (value === undefined) return { oneTime: new Set(), pq: new Set() };
  if (!isObject(value) || value.format !== usedPrekeysFormat || !Array.isArray(value.oneTime) || !value.oneTime.every(isId)
    || !Array.isArray(value.pq) || !value.pq.every(isId)) throw new Error('prekey protection unreadable');
  return { oneTime: new Set(value.oneTime as number[]), pq: new Set(value.pq as number[]) };
}
/**
 * Consumption owns one-time deletion here (EC and, MSGR-11.63-DESKTOP, one-time Kyber); signed and last-resort records
 * keep their rotation policy. A consumed one-time record is already invisible to libsignal (link-native.ts prekeyRecords
 * filters used ids), and its id stays reserved by protocol/prekeys-used, so dropping it changes no decrypt result.
 */
function dropConsumed(state: PrekeyState, pool: 'oneTime' | 'pq', used: ReadonlySet<number>): boolean {
  const keys = (state[pool] as StoredPrekey[]).filter((key) => !used.has(key.id)), pending = state.unpublished[pool].filter((id) => !used.has(id));
  const changed = keys.length !== state[pool].length || pending.length !== state.unpublished[pool].length;
  if (pool === 'oneTime') state.oneTime = keys; else state.pq = keys as StoredSignedPrekey[];
  state.unpublished = { ...state.unpublished, [pool]: pending };
  return changed;
}
const dropConsumedEc = (state: PrekeyState, used: ReadonlySet<number>) => dropConsumed(state, 'oneTime', used);
/**
 * Called on the session queue when libsignal consumes one-time EC prekey `id` (link-native.ts removePreKey); awaited
 * before a successful native open is reported. MSGR-11.144-DESKTOP: the reuse marker (protocol/prekeys-used) and the
 * pruned snapshot land in ONE putMany, one sealed write of the protocol namespace, so either both land or neither does
 * (and the decrypt fails). A backing without putMany, or a snapshot with nothing to prune, keeps the marker-first order:
 * the marker lands alone, then the deletion, which maintenance repairs from that marker when it was interrupted.
 */
export async function consumeOneTimePrekey(store: PrekeyStore, id: number): Promise<void> {
  if (!isId(id)) throw new Error('prekey consumption refused');
  const used = readUsedPrekeys(store);
  used.oneTime.add(id);
  const marker = { format: usedPrekeysFormat, oneTime: [...used.oneTime], pq: [...used.pq] };
  const state = parseState(store.get('protocol', prekeyStateId));
  const pruned = state !== null && dropConsumedEc(state, new Set([id]));
  if (state && pruned && store.putMany) return store.putMany('protocol', [[usedPrekeysRecordId, marker], [prekeyStateId, state]]);
  await store.put('protocol', usedPrekeysRecordId, marker);
  if (!state) throw new Error('prekey state unreadable');
  if (pruned) await store.put('protocol', prekeyStateId, state);
}
const hasPending = (s: PrekeyState) => s.unpublished.signed || s.unpublished.lastResort || s.unpublished.oneTime.length > 0 || s.unpublished.pq.length > 0;
/** A stored Kyber public key (serialized, base64) as the wire carries it: the raw key without libsignal's 0x08 type byte. */
const kemWire = (serialized: string) => Buffer.from(serialized, 'base64').subarray(1).toString('base64');
/** The msgr-prekey-upload-v1 body for `state`: the current signed and last-resort keys always, plus every pending one-time key. */
function uploadBody(state: PrekeyState, identityKey: Uint8Array): KeyUploadBody {
  const pending = { oneTime: new Set(state.unpublished.oneTime), pq: new Set(state.unpublished.pq) };
  const signedKey = (k: StoredSignedPrekey, kem: boolean): WireSignedKey =>
    ({ keyId: k.id, publicKey: kem ? kemWire(k.publicKey) : k.publicKey, signature: k.signature });
  return { identityKey: b64(identityKey), signedPreKey: signedKey(state.signed.current, false),
    pqLastResortPreKey: signedKey(state.lastResort.current, true),
    oneTimePreKeys: state.oneTime.filter((k) => pending.oneTime.has(k.id)).map((k) => ({ keyId: k.id, publicKey: k.publicKey })),
    pqOneTimePreKeys: state.pq.filter((k) => pending.pq.has(k.id)).map((k) => signedKey(k, true)) };
}

/**
 * protocol/prekey-state as stored now (null when absent) with every consumed one-time record dropped (`repaired`: some
 * were), plus the reuse protection. Both pools are pruned (no short-circuit), so refill never appends beside consumed
 * records (MSGR-11.63-DESKTOP). Never mint keys over state this code cannot read: that would discard the private keys
 * peers still use.
 */
function readState(store: Pick<PrekeyStore, 'get'>): { previous: PrekeyState | null; used: ReturnType<typeof readUsedPrekeys>; repaired: boolean } {
  let stored: unknown;
  try { stored = store.get('protocol', prekeyStateId); } catch { throw new Refused('persist-failed', true); }
  const previous = stored === undefined ? null : parseState(stored);
  if (stored !== undefined && previous === null) throw new Refused('state-unreadable', false);
  let used: ReturnType<typeof readUsedPrekeys>;
  try { used = readUsedPrekeys(store); } catch { throw new Refused('state-unreadable', false); }
  const droppedEc = previous !== null && dropConsumedEc(previous, used.oneTime), droppedPq = previous !== null && dropConsumed(previous, 'pq', used.pq);
  return { previous, used, repaired: droppedEc || droppedPq };
}

/**
 * One maintenance tick. Never throws; failures carry no material. MSGR-11.144-DESKTOP: only its store work runs on the
 * session queue (`exclusive`; main.ts: initialSync.exclusive, the queue message decrypt and seal use). The
 * repair/generation/persistence step and the confirmation write each take the queue once and re-read the record there,
 * so the GET /v1/keys/count and PUT /v1/keys requests never hold a decrypt or a seal, and a one-time key consumed during
 * either request is never restored from an older snapshot (MSGR-11.122-DESKTOP). A step still WAITING for the queue
 * when the signal aborts settles at once as `stopped` and later touches nothing, so stop() never waits for session jobs
 * queued ahead of it; a step that already entered finishes its started write first (MSGR-11.118-DESKTOP). Otherwise
 * cancellation is cooperative: the signal is checked after every awaited step.
 */
export async function maintainPrekeys({ store, now, generator, publisher, signal, exclusive = runNow }: PrekeyMaintenance): Promise<PrekeyMaintenanceResult> {
  if (signal?.aborted) return failed('stopped', false);
  if (!generator || !publisher) return failed('not-provisioned', true);
  if (!Number.isFinite(now)) return failed('invalid-clock', true);
  const checkpoint = () => { if (signal?.aborted) throw new Refused('stopped', false); };
  const lane = <T>(work: () => Promise<T>) => new Promise<T>((resolve, reject) => {
    let entered = false;
    const abandon = () => { if (!entered) reject(new Refused('stopped', false)); };
    if (signal?.aborted) { abandon(); return; }
    signal?.addEventListener('abort', abandon, { once: true });
    exclusive(async () => { entered = true; checkpoint(); return work(); })
      .then(resolve, reject).finally(() => signal?.removeEventListener('abort', abandon));
  });
  try {
    // Read outside the queue only to decide whether counts are needed; every write below re-reads under the queue.
    const { previous } = readState(store);
    let identityKey: Uint8Array;
    try { identityKey = generator.identityKey(); } catch { return failed('generator-failed', true); }
    if (!(identityKey instanceof Uint8Array) || identityKey.length !== prekeyWire.ecBytes || identityKey[0] !== prekeyWire.ecType) {
      return failed('invalid-key-material', false);
    }
    const pending = previous !== null && hasPending(previous);
    // Pending retries keep their original material except consumed one-time keys; no counts or generation until confirmation.
    let counts: KeyCounts = { oneTime: poolTarget, pqOneTime: poolTarget };
    if (!pending) {
      try { counts = await publisher.counts(); } catch { return failed('counts-failed', true); }
      checkpoint();
      if (!isObject(counts) || !isCount(counts.oneTime) || !isCount(counts.pqOneTime)) return failed('counts-failed', true);
    }
    const refilled = pending ? { oneTime: 0, pq: 0 } : { oneTime: refillCount(counts.oneTime), pq: refillCount(counts.pqOneTime) };
    const { state, rotate } = await lane(() => prepare({ store, now, generator, pending, refilled, checkpoint }));
    const done: PrekeyMaintenanceResult = { ok: true, rotated: rotate, refilled, published: hasPending(state),
      rotationDueAt: state.signed.current.createdAt + rotationIntervalMs };
    if (!hasPending(state)) return done;
    checkpoint();
    let confirmed = false;
    try { confirmed = (await publisher.publish(uploadBody(state, identityKey)))?.ok === true; } catch { confirmed = false; }
    // A request already dispatched cannot be retracted here. Leave its keys pending if shutdown began meanwhile.
    checkpoint();
    if (!confirmed) return failed('publish-failed', true);
    // Confirmed on the record as it is NOW: a one-time key consumed during the request stays removed.
    await lane(async () => {
      const { previous: current } = readState(store);
      if (!current) throw new Refused('state-unreadable', false);
      try {
        await store.put('protocol', prekeyStateId, { ...current, unpublished: { signed: false, lastResort: false, oneTime: [], pq: [] } });
      } catch { throw new Refused('persist-failed', true); }
      checkpoint();
    });
    return done;
  } catch (error) {
    // A queue that refuses work once stopped (sync.ts exclusive) gives no reason: the tick ends as stopped.
    return error instanceof Refused ? failed(error.reason, error.recoverable) : failed('stopped', false);
  }
}

/** A tick's queued step: the repair, then rotation and refill, every new private half persisted before any publication. */
async function prepare({ store, now, generator, pending, refilled, checkpoint }: { store: Pick<DeviceStore, 'get' | 'put'>; now: number;
  generator: PrekeyGenerator; pending: boolean; refilled: { oneTime: number; pq: number }; checkpoint: () => void }): Promise<{ state: PrekeyState; rotate: boolean }> {
  const { previous, used, repaired } = readState(store);
  // Repair marker-before-deletion failures before generation or pending publication can see the record.
  if (previous && repaired) {
    try { await store.put('protocol', prekeyStateId, previous); } catch { throw new Refused('persist-failed', true); }
    checkpoint();
  }
  const seed = () => randomInt(1, prekeyWire.maxKeyId + 1);
  const state: PrekeyState = previous ? structuredClone(previous) : { version: prekeyStateVersion, signed: null as never,
    lastResort: null as never, oneTime: [], pq: [], nextId: { signed: seed(), oneTime: seed(), pq: seed() },
    unpublished: { signed: false, lastResort: false, oneTime: [], pq: [] } };
  // Rotate only once the current pair is confirmed, so the key the server holds is never the one discarded.
  const rotate = previous === null || (!pending && shouldRotateSignedPrekey(previous.signed.current.createdAt, now));
  try {
    if (rotate) {
      const signedIds = new Set([state.signed?.current.id, state.signed?.previous?.id].filter(isId));
      const spkId = allocate(state.nextId.signed, 1, signedIds);
      const signed = await generated(() => generator.generateSignedPrekey(spkId.ids[0] as number, now));
      checkpoint();
      const spk = checked(generator, 'signed', signed, spkId.ids[0] as number, signedIds) as StoredSignedPrekey;
      const pqIds = new Set([...state.pq.map((k) => k.id), ...used.pq, state.lastResort?.current.id, state.lastResort?.previous?.id].filter(isId));
      const lr = allocate(state.nextId.pq, 1, pqIds);
      const lrKeys = await generated(() => generator.generatePqPrekeys(lr.ids, now));
      checkpoint();
      if (!Array.isArray(lrKeys) || lrKeys.length !== 1) throw new Refused('invalid-key-material', false);
      const lastResort = checked(generator, 'lastResort', lrKeys[0], lr.ids[0] as number, pqIds) as StoredSignedPrekey;
      state.signed = { current: { ...spk, createdAt: now }, previous: previous?.signed.current ?? null };
      state.lastResort = { current: { ...lastResort, createdAt: now }, previous: previous?.lastResort.current ?? null };
      state.nextId = { ...state.nextId, signed: spkId.next, pq: lr.next };
      state.unpublished = { ...state.unpublished, signed: true, lastResort: true };
    }
    for (const pool of ['oneTime', 'pq'] as const) {
      if (refilled[pool] === 0) continue;
      const taken = new Set<number>([...state[pool].map((k) => k.id),
        ...(pool === 'pq' ? [state.lastResort.current.id, state.lastResort.previous?.id, ...used.pq] : used.oneTime)].filter(isId));
      const { ids, next } = allocate(state.nextId[pool], refilled[pool], taken);
      const keys = await generated(() => pool === 'oneTime' ? generator.generateOneTimePrekeys(ids) : generator.generatePqPrekeys(ids, now));
      checkpoint();
      if (!Array.isArray(keys) || keys.length !== ids.length) throw new Refused('invalid-key-material', false);
      const fresh = keys.map((key, i) => checked(generator, pool, key, ids[i] as number, taken));
      if (pool === 'oneTime') state.oneTime = [...state.oneTime, ...fresh];
      else state.pq = [...state.pq, ...(fresh as StoredSignedPrekey[])];
      state.nextId = { ...state.nextId, [pool]: next };
      state.unpublished = { ...state.unpublished, [pool]: [...state.unpublished[pool], ...ids] };
    }
  } catch (error) {
    throw error instanceof Refused ? error : new Refused('invalid-key-material', false);
  }
  // Private halves land encrypted before any public half leaves the process.
  if (rotate || refilled.oneTime > 0 || refilled.pq > 0) {
    try { await store.put('protocol', prekeyStateId, state); } catch { throw new Refused('persist-failed', true); }
    checkpoint();
  }
  return { state, rotate };
}
