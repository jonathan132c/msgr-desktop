import { maxBatchMessages, maxDeviceId, type DeliveredEnvelope, type OutgoingMessage, type SendAnswer } from './delivery-codec.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { OwnDeviceSessions } from './link-native.js';
import { decodeLinkedState, decodeSyncDocument, encodeFiller, encodeRequest, isLowerUuid, maxChunks, type LinkedState, type SyncedContact,
  type SyncedConversation, type SyncedGroup, type SyncedSettings, type WireBundle } from './sync-codec.js';
import type { DeviceAuth } from './unlink.js';

/**
 * The initial linked-device sync (MSGR-12.7-DESKTOP), main process only: once this computer is linked
 * (msgr-linked-device-context-v1 in `ready-for-initial-sync`), it imports the phone's msgr-linked-initial-state-v1
 * snapshot (MSGR-7.4-IOS) exactly once and keeps it in the encrypted device store. The whole exchange is end-to-end
 * encrypted inside the own-device Signal session (link-native.ts ownDeviceSessions); the relay only ever carries
 * ciphertext and routing metadata:
 *   1. request: the server takes an own-aci batch only when it addresses EVERY other own device (msgr-server
 *      storeBatch: 409 missing/extra, 410 stale). The batch goes to the persisted own-device set (initially the phone,
 *      device 1): a session to each is installed from GET /v1/keys/<own aci>/<deviceId> ONLY when the bundle is under
 *      this account's identity key; the phone gets the padded {"v":1,"kind":"snapshotRequest","timestamp"} document,
 *      every other own device the filler {"v":1} (as the phone's own batches do), all in ONE PUT /v1/messages/<own aci>
 *      outbox entry of envelope type `sync`. The delivery session reports the server's answer to that entry
 *      (answered()): a 409 corrects the persisted set (missing added, extra removed; the phone always stays), a 410
 *      re-installs the stale devices' sessions from fresh bundles, and the request is re-sent at once with the corrected
 *      batch, at most maxImmediateResends times in a row (then the timer). The refused entry stays parked, as every
 *      parked send does. If no snapshot completes, the request is repeated by the injected timer `rerequestAfterMs` after
 *      the last request or chunk, doubling per unanswered expiry up to `maxRerequestMs`; after `maxUnansweredRequests`
 *      unanswered expiries (a persisted count, reset by an accepted chunk) nothing is re-armed until a chunk arrives or the
 *      app restarts, so an offline phone costs a bounded number of outbox entries. stop() cancels the timer for good.
 *   2. receive: every pushed envelope the delivery session persisted (the encrypted inbox is the durable source, so a
 *      restart resumes from it) of type `sync` is authorized BEFORE decryption: from the own aci only, never from this
 *      device; then libsignal decrypts it under the own-identity trust rule (a foreign identity is `identity`, tampered
 *      ciphertext `decrypt`, two distinct refusals). Only the primary's (device 1) snapshotChunk documents count. A refusal
 *      before decryption writes nothing (only the in-memory replay cursor moves), so a relay-pushed burst costs no store write.
 *   3. reassemble (docs/linked-initial-state.md): a chunk of a response already completed or superseded is ignored;
 *      responses are ordered by (timestamp, snapshotId), a newer one drops an older partial one and an older one is
 *      ignored; a chunk whose total differs or whose index repeats is ignored; a response completes exactly when indices
 *      0..total-1 are present. A missing chunk leaves it incomplete (nothing applies; the timer re-requests). Each chunk is
 *      its own sealed record in the per-record `inbox` namespace (inbox/sync-chunk-<snapshotId>-<index>), written before
 *      the small progress record marks its index, so a chunk's I/O never grows with the chunks received before it; the
 *      chunks of a completed or superseded response are overwritten with a null tombstone once the progress landed.
 *   4. apply: the closed document (sync-codec decodeLinkedState) is merged by key (contacts.aci, groups.groupId,
 *      conversations.id; a later snapshot's row replaces the earlier one) and the settings replaced, in ONE store put,
 *      so a replayed, repeated or re-requested snapshot never duplicates a row and a partial one never applies.
 * MSGR-11.124-DESKTOP: after an apply, an ignored chunk or transport no-op writes no progress (which would re-seal the
 * whole profile, including the snapshot). Only the in-memory cursor advances until the next meaningful progress write
 * or start()'s checkpoint. Own-device ratchet writes and account-port dispatch/checkpointing are still required; a newer
 * response still assembles, validates and merges. An uncheckpointed no-op may be replayed on restart; already-consumed
 * ciphertext follows the existing decrypt-refusal path without changing the applied snapshot.
 * MSGR-12.11-DESKTOP: this coordinator stays the ONE decryptor of own-device `sync` envelopes; an authorized, decrypted document
 * of any other kind is handed to the `account` port (account-sync.ts) before its guid is recorded, and exclusive() lets that
 * module seal its own sends on this serial queue, so the own-device ratchets are never used concurrently.
 * Contact discovery stays on the phone: matchContact() reads only the phone-synced numberHashes, and nothing here reads
 * an address book or sends anything but the request (and its fillers). Nothing logs; refusals are counted by reason, payload-free.
 */
export const syncNamespace = 'profile';
export const linkedStateRecordId = 'linked-state', linkedStateFormat = 'msgr-linked-state/1';
export const syncProgressRecordId = 'linked-state-sync', syncProgressFormat = 'msgr-linked-state-sync/1';
/** The phone is the account's primary, device 1: the only producer of the snapshot. */
export const primaryDeviceId = 1;
/** Re-request when no snapshot completed this long after the last request or chunk (doubled per unanswered expiry). */
export const rerequestAfterMs = 60_000;
/** The longest wait between two unanswered re-requests. */
export const maxRerequestMs = 3_600_000;
/** Unanswered timer expiries after which nothing is re-armed until a chunk arrives or the app restarts. */
export const maxUnansweredRequests = 8;
/** How many completed/superseded snapshot ids are remembered for replay safety. */
export const rememberedSnapshots = 64;
/** How many processed envelope guids are remembered (one maximal snapshot's worth; older ones are bounded by `done`/`latest`). */
export const rememberedEnvelopes = maxChunks;
/** Each received chunk is one sealed record in the per-record `inbox` namespace (never a mailbox segment id). */
export const chunkNamespace = 'inbox', chunkFormat = 'msgr-linked-state-chunk/1';
export const chunkRecordId = (snapshotId: string, index: number) => `sync-chunk-${snapshotId}-${String(index).padStart(4, '0')}`;
/** Every snapshot request's outbox entry id starts with this; answered() acts only on such entries. */
export const requestIdPrefix = 'sync-request-';
/** Corrected re-sends right after a 409/410 answer before only the timer re-requests (a relay cannot spin this). */
export const maxImmediateResends = 4;
export const syncStates = Object.freeze(['unlinked', 'requesting', 'receiving', 'applied', 'unavailable'] as const);
export type SyncState = (typeof syncStates)[number];
export const syncRefusals = Object.freeze(['foreign-sender', 'not-primary', 'identity', 'decrypt', 'malformed', 'invalid-snapshot',
  'foreign-identity', 'session-failed', 'network'] as const);
export type SyncRefusal = (typeof syncRefusals)[number];

type Key = Readonly<{ timestamp: number; snapshotId: string }>;
/** received: one '0'/'1' per index (the chunk bytes live in their own inbox records, never here). */
type Pending = { timestamp: number; snapshotId: string; total: number; received: string };
/** devices: the other own devices a request addresses (always holds the phone); refresh: devices whose session must be re-installed;
 * unanswered: timer expiries since the last accepted chunk (the backoff exponent); cursor: the guid of the last inbox envelope
 * handled with every earlier one handled too, so start() replays only what follows it (`processed` alone is a bounded window). */
type Progress = { format: typeof syncProgressFormat; processed: string[]; pending: Pending | null; done: string[]; latest: Key | null; requests: number;
  unanswered: number; devices: number[]; refresh: number[]; cursor: string | null };
export type AppliedState = Readonly<{ format: typeof linkedStateFormat; applied: Key; contacts: readonly SyncedContact[]; groups: readonly SyncedGroup[];
  conversations: readonly SyncedConversation[]; settings: SyncedSettings }>;
type SyncNamespace = 'protocol' | 'profile' | typeof chunkNamespace;
export interface SyncStore { get(namespace: SyncNamespace, id: string): unknown; put(namespace: SyncNamespace, id: string, value: unknown): Promise<void> }
export type Ready = { ctx: Extract<LinkedDeviceContext, { state: 'ready-for-initial-sync' }>; store: SyncStore };
export interface SyncPorts {
  context(): LinkedDeviceContext;
  store(): SyncStore | null;
  /** The own-device session layer for this linked device over this store (link-native.ts ownDeviceSessions), or null. */
  sessions(ready: Ready): OwnDeviceSessions | null;
  /** GET /v1/keys/<aci>/<deviceId> decoded (sync-codec decodeKeyBundle), or null. */
  fetchBundle(auth: DeviceAuth, aci: string, deviceId: number): Promise<WireBundle | null>;
  /** The delivery session's enqueue (MSGR-12.12-DESKTOP outbox; `group` = a PUT /v1/groups/<destinationAci>/messages batch, MSGR-14.1-DESKTOP). */
  enqueue(input: { id: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[]; group?: true }): Promise<unknown>;
  /** Every envelope the encrypted inbox holds, in arrival order. */
  received(): readonly DeliveredEnvelope[];
  now(): number;
  /** Arms one timer; returns its cancel. */
  timer(fn: () => void, ms: number): () => void;
  /**
   * MSGR-12.11-DESKTOP: every authorized, decrypted `sync` document of another kind (the msgr-linked-account-state-v1
   * inventory: account-sync.ts) is handed here before its guid is recorded. An envelope decrypts exactly once, so this
   * coordinator stays the ONE decryptor of own-device `sync` envelopes. The buffer is zeroed when the promise settles.
   */
  account?(envelope: DeliveredEnvelope, plaintext: Buffer): Promise<void>;
}
export type SyncStatus = Readonly<{ state: SyncState; contacts: number; groups: number; conversations: number; requests: number;
  readReceipts: boolean; typingIndicators: boolean; linkPreviews: boolean }>;
export type ConversationRow = Readonly<{ title: string; kind: SyncedConversation['kind']; pinned: boolean }>;
export interface InitialSync {
  /** Processes every not-yet-processed `sync` envelope in the inbox, then requests the snapshot unless one applied. */
  start(): Promise<void>;
  /** The delivery session's hook: one envelope persisted to the inbox. */
  received(envelope: DeliveredEnvelope): void;
  /** The delivery session's hook: the server's answer to one flushed outbox entry (only own snapshot requests count). */
  answered(entry: Readonly<{ id: string; destinationAci: string }>, answer: SendAnswer): void;
  status(): SyncStatus;
  /** The accepted conversations, pinned first then by id (message requests are counted, never listed). */
  conversations(): readonly ConversationRow[];
  /** The phone-synced contact holding this discovery hash, or null; never a network request. */
  matchContact(numberHash: string): string | null;
  refusals(): Readonly<Record<SyncRefusal, number>>;
  /** Resolves when every queued job has finished. */
  settled(): Promise<void>;
  /** MSGR-12.11-DESKTOP: runs `work` on this coordinator's serial queue (own-device session use never interleaves); rejects once stopped. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  stop(): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const compare = (a: Key, b: Key) => (a.timestamp !== b.timestamp ? a.timestamp - b.timestamp : a.snapshotId < b.snapshotId ? -1 : a.snapshotId > b.snapshotId ? 1 : 0);
const unreadable = () => new Error('sync state unreadable');
const validKey = (v: unknown): v is Key => isObject(v) && Number.isSafeInteger(v.timestamp) && isLowerUuid(v.snapshotId);
const deviceId = (d: unknown): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= maxDeviceId;
/** Ascending, unique device ids, at most one batch's worth. */
const deviceSet = (v: unknown): v is number[] => Array.isArray(v) && v.length <= maxBatchMessages && v.every(deviceId)
  && v.every((d, i) => i === 0 || (v[i - 1] as number) < d);
const sortedSet = (ids: Iterable<number>) => [...new Set(ids)].sort((a, b) => a - b);
function readProgress(store: SyncStore): Progress {
  const v = store.get(syncNamespace, syncProgressRecordId);
  if (v === undefined) return { format: syncProgressFormat, processed: [], pending: null, done: [], latest: null, requests: 0, unanswered: 0,
    devices: [primaryDeviceId], refresh: [], cursor: null };
  const p: unknown = isObject(v) ? v.pending : undefined;
  const pending = isObject(p) ? p : null;
  const received: unknown = pending?.received;
  const total: unknown = pending?.total;
  const pendingOk = p === null || (validKey(p) && typeof total === 'number' && Number.isInteger(total) && total >= 1 && total <= maxChunks
    && typeof received === 'string' && received.length === total && /^[01]+$/.test(received));
  if (!isObject(v) || v.format !== syncProgressFormat || !Array.isArray(v.processed) || !v.processed.every((g) => typeof g === 'string') || !pendingOk
    || !Array.isArray(v.done) || !(v.latest === null || validKey(v.latest)) || !Number.isSafeInteger(v.requests)
    || !Number.isSafeInteger(v.unanswered) || (v.unanswered as number) < 0
    || !deviceSet(v.devices) || !v.devices.includes(primaryDeviceId) || !deviceSet(v.refresh)
    || !(v.cursor === undefined || v.cursor === null || typeof v.cursor === 'string')) throw unreadable();
  // A record written before the cursor existed replays from the start once (the guid window still dedups it).
  return { ...structuredClone(v), cursor: v.cursor ?? null } as unknown as Progress;
}
/** The applied record, re-validated as a closed document on every read (fail closed: unreadable, never partial). */
export function readApplied(store: Pick<SyncStore, 'get'>): AppliedState | null {
  const v = store.get(syncNamespace, linkedStateRecordId);
  if (v === undefined) return null;
  if (!isObject(v) || v.format !== linkedStateFormat || !validKey(v.applied)) throw unreadable();
  const { contacts, groups, conversations, settings } = v;
  if (!decodeLinkedState(Buffer.from(JSON.stringify({ v: 1, contacts, groups, conversations, settings }), 'utf8'))) throw unreadable();
  return v as unknown as AppliedState;
}
const mergeBy = <T>(old: readonly T[], next: readonly T[], key: (row: T) => string): T[] => {
  const rows = new Map(old.map((r) => [key(r), r]));
  for (const r of next) rows.set(key(r), r);
  return [...rows.values()].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
};
/** Merges a complete snapshot into the applied state by merge key; settings are replaced. Exported for the convergence tests. */
export function mergeSnapshot(previous: AppliedState | null, state: LinkedState, applied: Key): AppliedState {
  return { format: linkedStateFormat, applied,
    contacts: mergeBy(previous?.contacts ?? [], state.contacts, (c) => c.aci),
    groups: mergeBy(previous?.groups ?? [], state.groups, (g) => g.groupId),
    conversations: mergeBy(previous?.conversations ?? [], state.conversations, (c) => c.id),
    settings: state.settings };
}

export function createInitialSync(ports: SyncPorts): InitialSync {
  let stopped = false, cancel: (() => void) | null = null, queue: Promise<void> = Promise.resolve();
  const inFlight = new Set<Promise<unknown>>();
  const counts = Object.fromEntries(syncRefusals.map((r) => [r, 0])) as Record<SyncRefusal, number>;
  const serial = (work: () => Promise<void>): Promise<void> => {
    const next = queue.then(() => (stopped ? undefined : work())).catch(() => undefined);
    queue = next; inFlight.add(next); void next.finally(() => inFlight.delete(next));
    return next;
  };
  const ready = (): Ready | null => {
    const ctx = ports.context(), store = ports.store();
    return ctx.state === 'ready-for-initial-sync' && store ? { ctx, store } : null;
  };
  const applied = (store: SyncStore) => readApplied(store) !== null;
  /** Arms the re-request: rerequestAfterMs doubled per unanswered expiry up to maxRerequestMs; nothing past maxUnansweredRequests. */
  const arm = (store: SyncStore) => {
    cancel?.(); cancel = null;
    if (stopped) return;
    let unanswered: number;
    try { unanswered = readProgress(store).unanswered; } catch { return; }
    if (unanswered >= maxUnansweredRequests) return;
    cancel = ports.timer(() => { cancel = null; void serial(expired); }, Math.min(rerequestAfterMs * 2 ** unanswered, maxRerequestMs));
  };
  /** The timer expired with no accepted chunk: count it (persisted, so a restart keeps the backoff), then request again. */
  async function expired(): Promise<void> {
    const r = ready();
    if (!r || applied(r.store)) return;
    const progress = readProgress(r.store);
    progress.unanswered++;
    await r.store.put(syncNamespace, syncProgressRecordId, progress);
    await request();
  }
  let immediate = 0;
  async function request(): Promise<void> {
    const r = ready();
    if (!r || applied(r.store)) { cancel?.(); cancel = null; return; }
    const sessions = ports.sessions(r);
    if (!sessions) { counts['session-failed']++; return; }
    const before = readProgress(r.store), peers = before.devices.filter((d) => d !== r.ctx.deviceId);
    // Every addressed own device needs a session (a stale one is re-installed): one missing bundle sends nothing.
    for (const peer of peers) {
      if (!before.refresh.includes(peer) && await sessions.hasSession(peer)) continue;
      const bundle = await ports.fetchBundle(r.ctx.deviceAuth(), r.ctx.aci, peer).catch(() => null);
      if (!bundle) { counts.network++; arm(r.store); return; }
      const installed = await sessions.install(bundle);
      if (installed !== 'installed') { counts[installed === 'foreign-identity' ? 'foreign-identity' : 'session-failed']++; arm(r.store); return; }
    }
    const timestamp = ports.now(), messages: OutgoingMessage[] = [];
    for (const peer of peers) {
      const sealed = await sessions.seal(peer, peer === primaryDeviceId ? encodeRequest(timestamp) : encodeFiller());
      if (!sealed) { counts['session-failed']++; arm(r.store); return; }
      messages.push({ destinationDeviceId: peer, destinationRegistrationId: sealed.registrationId, type: 'sync', content: sealed.content });
    }
    try {
      // The id is unique per request (a corrected re-send may share the timestamp; the outbox is idempotent on id).
      await ports.enqueue({ id: `${requestIdPrefix}${timestamp}-${before.requests + 1}`, destinationAci: r.ctx.aci, timestamp, messages });
    } catch { counts.network++; arm(r.store); return; }
    const progress = readProgress(r.store);
    progress.requests++;
    progress.refresh = progress.refresh.filter((d) => !peers.includes(d));
    await r.store.put(syncNamespace, syncProgressRecordId, progress);
    arm(r.store);
  }
  /** A 409/410 to one of our requests: correct the persisted own-device set / stale sessions, then re-send at once (bounded). */
  async function correct(entry: Readonly<{ id: string; destinationAci: string }>, answer: SendAnswer): Promise<void> {
    const r = ready();
    if (!r || applied(r.store) || !entry.id.startsWith(requestIdPrefix) || entry.destinationAci !== r.ctx.aci) return;
    const progress = readProgress(r.store), self = r.ctx.deviceId;
    const valid = (ids: readonly number[]) => ids.filter((d) => deviceId(d) && d !== self);
    let devices = progress.devices, refresh = progress.refresh;
    if (answer.kind === 'mismatched-devices') {
      const extra = new Set(valid(answer.extraDevices).filter((d) => d !== primaryDeviceId)), missing = valid(answer.missingDevices);
      devices = sortedSet([...devices.filter((d) => !extra.has(d)), ...missing]).slice(0, maxBatchMessages);
      refresh = sortedSet([...refresh.filter((d) => !extra.has(d)), ...missing.filter((d) => devices.includes(d))]);
    } else if (answer.kind === 'stale-devices') {
      refresh = sortedSet([...refresh, ...valid(answer.staleDevices).filter((d) => devices.includes(d))]);
    } else {
      if (answer.kind === 'sent') immediate = 0;
      return;
    }
    const changed = devices.join() !== progress.devices.join() || refresh.join() !== progress.refresh.join();
    if (!changed) return;
    await r.store.put(syncNamespace, syncProgressRecordId, { ...progress, devices, refresh });
    if (immediate >= maxImmediateResends) return;
    immediate++;
    cancel?.(); cancel = null;
    await request();
  }
  /** The response's stored chunk bytes in index order, or null when one record is missing or off-schema. */
  const chunkBytes = (store: SyncStore, p: Pending): Buffer | null => {
    const parts: Buffer[] = [];
    for (let index = 0; index < p.total; index++) {
      const c = store.get(chunkNamespace, chunkRecordId(p.snapshotId, index));
      if (!isObject(c) || c.format !== chunkFormat || typeof c.data !== 'string') return null;
      parts.push(Buffer.from(c.data, 'base64'));
    }
    return Buffer.concat(parts);
  };
  /** Overwrites a finished response's chunk records with a null tombstone (the store has no delete); run after the progress landed. */
  const discard = async (store: SyncStore, spent: readonly Pending[]) => {
    for (const p of spent) for (let index = 0; index < p.total; index++) if (p.received[index] === '1') await store.put(chunkNamespace, chunkRecordId(p.snapshotId, index), null);
  };
  /** Completes `progress.pending` when every index is present: apply (one put) then forget it (its chunks join `spent`). */
  async function complete(store: SyncStore, progress: Progress, spent: Pending[]): Promise<boolean> {
    const p = progress.pending;
    if (!p || p.received.includes('0')) return false;
    const bytes = chunkBytes(store, p), state = bytes && decodeLinkedState(bytes);
    const key = { timestamp: p.timestamp, snapshotId: p.snapshotId };
    if (state) {
      const previous = readApplied(store);
      if (!previous || compare(key, previous.applied) > 0) await store.put(syncNamespace, linkedStateRecordId, mergeSnapshot(previous, state, key));
    } else counts['invalid-snapshot']++;
    progress.done = [...progress.done, p.snapshotId].slice(-rememberedSnapshots);
    progress.pending = null;
    spent.push(p);
    return Boolean(state);
  }
  /**
   * The replay cursor may advance only while every earlier inbox envelope was handled: `gap` is set until start()'s replay begins
   * and by any envelope left unfinished (not ready, session-failed), which a later start() must retry. `handled` is the newest
   * guid handled with no gap before it.
   */
  let gap = true, handled: string | null = null;
  async function process(envelope: DeliveredEnvelope): Promise<void> {
    const r = ready();
    if (!r || envelope.type !== 'sync') { gap = true; return; }
    const { ctx, store } = r;
    // Read once per envelope: every progress write is a job on this serial queue, so nothing else changes it meanwhile.
    const progress = readProgress(store);
    if (progress.processed.includes(envelope.guid)) { if (!gap) handled = envelope.guid; return; }
    const spent: Pending[] = [];
    const finish = async (refusal: SyncRefusal | null, update?: (p: Progress) => Promise<boolean>) => {
      if (refusal) counts[refusal]++;
      const changed = update ? await update(progress) : true;
      // An explicit no-op after completion needs no profile rewrite. Never bypass an account dispatch or an accepted
      // chunk, and never checkpoint past a gap; only the next real write (or startup replay) makes this cursor durable.
      if (!changed && applied(store)) { if (!gap) handled = envelope.guid; return; }
      progress.processed = [...progress.processed, envelope.guid].slice(-rememberedEnvelopes);
      if (!gap) { progress.cursor = envelope.guid; handled = envelope.guid; }
      await store.put(syncNamespace, syncProgressRecordId, progress);
      await discard(store, spent);
    };
    // Authorized BEFORE anything is decrypted: only the own aci, never this device itself. Such a refusal changed no state, so it
    // writes nothing (a relay-pushed burst costs no profile rewrite per envelope): only the in-memory cursor moves over it, and
    // lands with the next progress write (or start()'s one cursor put); a replay before that refuses it again, still undecrypted.
    if (envelope.sourceAci !== ctx.aci || envelope.sourceDeviceId === null || envelope.sourceDeviceId === ctx.deviceId) {
      counts['foreign-sender']++;
      if (!gap) handled = envelope.guid;
      return;
    }
    const sessions = ports.sessions(r);
    if (!sessions) { counts['session-failed']++; gap = true; return; }
    const opened = await sessions.open(envelope.sourceDeviceId, envelope.content);
    if (!opened.ok) return finish(opened.reason);
    const doc = decodeSyncDocument(opened.plaintext);
    if (doc?.kind === 'other' && ports.account) {
      // account-sync counts its own refusals, and retains (in its sealed record) a document it could not apply, before this
      // guid is recorded: the message cannot be decrypted twice, so recording it here loses nothing.
      try { await ports.account(envelope, opened.plaintext); } catch { /* never thrown by account-sync; the guid is recorded either way */ } finally { opened.plaintext.fill(0); }
      return finish(null);
    }
    opened.plaintext.fill(0);
    if (!doc) return finish('malformed');
    if (doc.kind !== 'chunk') return finish(null, async () => false);
    if (envelope.sourceDeviceId !== primaryDeviceId) return finish('not-primary');
    let completed = false;
    await finish(null, async (progress) => {
      const key = { timestamp: doc.timestamp, snapshotId: doc.snapshotId }, p = progress.pending;
      if (progress.done.includes(doc.snapshotId)) return false;
      if (p && p.snapshotId === doc.snapshotId) {
        if (p.total !== doc.total || p.received[doc.index] === '1') return false;
      } else {
        if (progress.latest && compare(key, progress.latest) < 0) return false;
        if (p) { progress.done = [...progress.done, p.snapshotId].slice(-rememberedSnapshots); spent.push(p); }
        progress.pending = { timestamp: doc.timestamp, snapshotId: doc.snapshotId, total: doc.total, received: '0'.repeat(doc.total) };
        progress.latest = key;
      }
      // The chunk lands in its own record BEFORE the progress marks it: an interrupted write is replayed idempotently.
      await store.put(chunkNamespace, chunkRecordId(doc.snapshotId, doc.index), { format: chunkFormat, data: doc.data.toString('base64') });
      const q = progress.pending as Pending;
      q.received = `${q.received.slice(0, doc.index)}1${q.received.slice(doc.index + 1)}`;
      progress.unanswered = 0;
      completed = await complete(store, progress, spent);
      return true;
    });
    if (completed) { cancel?.(); cancel = null; } else if (!applied(store)) arm(store);
  }
  const view = (): AppliedState | null => { const r = ready(); return r ? readApplied(r.store) : null; };
  return Object.freeze({
    start: () => serial(async () => {
      const r = ready();
      if (!r) return;
      // A complete response whose apply was interrupted is finished first; then the inbox is replayed in arrival order from
      // the cursor, so a launch never re-processes what an earlier one finished (however far the inbox outgrew `processed`).
      const progress = readProgress(r.store), spent: Pending[] = [];
      await complete(r.store, progress, spent);
      if (spent.length > 0) { await r.store.put(syncNamespace, syncProgressRecordId, progress); await discard(r.store, spent); }
      const all = ports.received(), cursor = progress.cursor;
      gap = false; handled = cursor;
      for (const envelope of all.slice(cursor ? all.findIndex((e) => e.guid === cursor) + 1 : 0)) {
        if (envelope.type === 'sync') await process(envelope);
      }
      // A replay that ended on already-processed envelopes moves the cursor over them once (no put when it is current).
      if (handled !== null && handled !== cursor) {
        const latest = readProgress(r.store);
        if (latest.cursor !== handled) await r.store.put(syncNamespace, syncProgressRecordId, { ...latest, cursor: handled });
      }
      if (!applied(r.store)) await request();
    }),
    received: (envelope: DeliveredEnvelope) => { if (envelope.type === 'sync') void serial(() => process(envelope)); },
    answered: (entry: Readonly<{ id: string; destinationAci: string }>, answer: SendAnswer) => {
      if (typeof entry?.id === 'string' && entry.id.startsWith(requestIdPrefix)) void serial(() => correct(entry, answer));
    },
    status(): SyncStatus {
      const r = ready();
      const none = { contacts: 0, groups: 0, conversations: 0, requests: 0, readReceipts: false, typingIndicators: false, linkPreviews: false };
      if (!r) return Object.freeze({ state: 'unlinked', ...none });
      try {
        const state = readApplied(r.store);
        if (!state) return Object.freeze({ state: readProgress(r.store).pending ? 'receiving' : 'requesting', ...none });
        const requests = state.conversations.filter((c) => c.requestState === 'pending').length;
        return Object.freeze({ state: 'applied', contacts: state.contacts.length, groups: state.groups.length,
          conversations: state.conversations.length - requests, requests, readReceipts: state.settings.readReceipts,
          typingIndicators: state.settings.typingIndicators, linkPreviews: state.settings.linkPreviews });
      } catch { return Object.freeze({ state: 'unavailable', ...none }); }
    },
    conversations(): readonly ConversationRow[] {
      let state: AppliedState | null = null;
      try { state = view(); } catch { state = null; }
      if (!state) return Object.freeze([]);
      return Object.freeze(state.conversations.filter((c) => c.requestState === 'accepted')
        .sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((c) => Object.freeze({ title: c.title ?? '', kind: c.kind, pinned: c.pinned })));
    },
    matchContact(numberHash: string): string | null {
      try { return view()?.contacts.find((c) => c.numberHashes.includes(numberHash))?.aci ?? null; } catch { return null; }
    },
    refusals: () => Object.freeze({ ...counts }),
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    exclusive: <T>(work: () => Promise<T>) => new Promise<T>((resolve, reject) => {
      let ran = false;
      void serial(async () => { ran = true; try { resolve(await work()); } catch (error) { reject(error); } })
        .then(() => { if (!ran) reject(new Error('sync stopped')); });
    }),
    stop:() => { stopped = true; cancel?.(); cancel = null; },
  });
}
