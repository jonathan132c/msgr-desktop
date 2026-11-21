import { maxBatchMessages, maxDeviceId, type DeliveredEnvelope, type OutgoingMessage, type SendAnswer } from './delivery-codec.js';
import { accountFamilies, decodeAccountDocument, encodeAccountDocument, familyOf, refusalOf, type AccountFamily, type LinkedEvent } from './account-sync-codec.js';
import { applyAccountEvent, type ActivityPort, type DraftPort, type HistoryPort } from './account-sync-reducers.js';
import { primaryDeviceId, syncNamespace, type Ready, type SyncPorts, type SyncStore } from './sync.js';

/**
 * The account-encrypted sync of account-wide state (MSGR-12.11-DESKTOP), main process only: msgr-linked-account-state-v1
 * (MSGR-7.5-IOS) in BOTH directions between this computer and the account's other devices.
 *   - inbound: sync.ts stays the ONE decryptor of own-device `sync` envelopes (a Signal message decrypts exactly once). It
 *     authorizes each envelope BEFORE decryption (own aci only, never this device: `foreign-sender`), decrypts it under the
 *     own-identity trust rule (`identity` vs `decrypt`, distinct), records its guid in its persisted window + replay cursor
 *     (so a duplicate delivery, a restart replay or an offline backlog is handled exactly once, in inbox order), and hands
 *     every decrypted document of a non-transport kind to apply() here BEFORE that guid is recorded. apply() decodes it as
 *     a CLOSED account document (account-sync-codec.ts; anything else is refused whole and counted `unsupported` or
 *     `malformed`, payload-free) and runs the production reducer registry (account-sync-reducers.ts), whose
 *     last-writer-wins / forward-only / delete-once rules make a replay under a new guid and concurrent changes converge.
 *     An applied change is never echoed back. A decrypted Signal message cannot be decrypted again, so a document whose
 *     apply FAILED (a reducer or store write threw) is retained here, in this module's own sealed record (`inbound`), before
 *     sync.ts records its guid, and re-applied, in arrival order, on the next apply/emit/resume(): it converges once.
 *   - outbound: emit(event) applies a change made on this computer through the same reducers (so an older synced change can
 *     never undo it), retains its canonical padded document (`outbound`) and only then seals it with the own-device session
 *     to EVERY other own device and queues ONE own-aci PUT /v1/messages outbox entry of envelope type `sync` (id prefix
 *     account-sync-) through the MSGR-12.12-DESKTOP outbox, which flushes it on every authenticated (re)connect. A document
 *     leaves the retained list only in the same put that records its outbox entry, so a change that could not be sealed or
 *     queued (offline when a session must be installed or refreshed, a failed seal, a quit) is re-sent, oldest first, on the
 *     next emit, on resume() (main.ts: every authenticated (re)connect, the delivery session's `connected` port) and after
 *     any 200 answer to one of our entries; a corrected re-send that cannot go at once is retained the same way. Each list
 *     is bounded (maxRetained; past it the oldest goes, counted `unavailable`); if the record itself cannot be written the
 *     document is held in memory for this launch instead. Sessions are installed only from a GET /v1/keys/<own aci>/<deviceId> bundle under this account's identity key.
 *     The addressed own-device set is this module's own persisted record (profile/account-sync msgr-account-sync/1, seeded
 *     with the phone), corrected only from the server's 409 (missing added, extra dropped, the phone always kept) / 410
 *     (stale sessions re-installed) answers to OUR entries, with a bounded immediate re-send; the refused entry stays parked.
 * There is no API that could send per-device appearance or turn a local-only conversation deletion into an account-wide
 * deleteSync: emit() takes only a closed inventory event and deleteSync names one message. All session use runs on sync.ts's
 * serial queue (the `exclusive` port), so the own-device ratchets never interleave. Nothing logs; the relay sees ciphertext.
 */
export const accountSyncRecordId = 'account-sync', accountSyncFormat = 'msgr-account-sync/1';
/** Every account-state outbox entry id starts with this; answered() acts only on such entries. */
export const sendIdPrefix = 'account-sync-';
/** Corrected re-sends right after a 409/410 answer (a relay cannot spin this). */
export const maxImmediateResends = 4;
/** How many sent documents are kept in memory for a corrected re-send. */
export const rememberedSends = 64;
/** How many not-yet-applied (inbound) and not-yet-sent (outbound) documents are retained, each. */
export const maxRetained = 256;
export const accountRefusals = Object.freeze(['unsupported', 'malformed', 'unavailable', 'session-failed', 'foreign-identity', 'network', 'refused'] as const);
export type AccountRefusal = (typeof accountRefusals)[number];
/** 'sent' = queued in the outbox; 'unsent' = retained, re-sent on the next emit / resume() / 200 answer. */
export type EmitResult = 'sent' | 'unsent' | 'unchanged' | 'refused' | 'unlinked';
type Queue = 'inbound' | 'outbound';
type Progress = { format: typeof accountSyncFormat; devices: number[]; refresh: number[]; sends: number; inbound: string[]; outbound: string[] };
export interface AccountSyncPorts extends Pick<SyncPorts, 'context' | 'store' | 'sessions' | 'fetchBundle' | 'enqueue' | 'now'> {
  /** The on-device history writer (search.ts), or null. */
  history(): HistoryPort | null;
  /** The chat activity writer (chats.ts), or null. */
  activity(): ActivityPort | null;
  /** MSGR-14.1-DESKTOP: where an applied draftSync lands (messages.ts draftPort over chats.ts + outbox.ts); absent, drafts are only recorded. */
  drafts?(): DraftPort | null;
  /** Runs work on the initial sync's serial queue (sync.ts exclusive); absent, a queue of this module's own. */
  exclusive?<T>(work: () => Promise<T>): Promise<T>;
}
export interface AccountSync {
  /** sync.ts's `account` hook: one authorized, decrypted own-device document. */
  apply(envelope: DeliveredEnvelope, plaintext: Uint8Array): Promise<void>;
  /** A change made on this computer: applied locally, then sent to every other own device. */
  emit(event: LinkedEvent): Promise<EmitResult>;
  /** The delivery session's hook: the server's answer to one flushed outbox entry (only our own entries count). */
  answered(entry: Readonly<{ id: string; destinationAci: string }>, answer: SendAnswer): void;
  /** Re-applies retained inbound documents and re-sends retained outbound ones (main.ts: on every authenticated (re)connect). */
  resume(): Promise<void>;
  refusals(): Readonly<Record<AccountRefusal, number>>;
  /** Applied (state-changing) events per published family, and no-ops; `extensions` counts the applied MSGR-13.6-DESKTOP
   * acceptSync documents apart, so the published inventory's counters stay exactly its ten families. Counts only, payload-free. */
  stats(): Readonly<{ applied: Readonly<Record<AccountFamily, number>>; unchanged: number; extensions: Readonly<{ acceptSync: number; draftSync: number; verifySync: number;
    /** MSGR-13.7-DESKTOP: applied conversation pins. */ convPinSync: number; /** MSGR-16.4-DESKTOP: applied username changes and links. */ usernameSync: number;
    usernameLinkSync: number; /** MSGR-16.9-DESKTOP: applied phone backup statuses (inbound only: emit refuses the kind). */ backupStatusSync: number }> }>;
  settled(): Promise<void>;
  stop(): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const deviceId = (d: unknown): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= maxDeviceId;
const deviceSet = (v: unknown): v is number[] => Array.isArray(v) && v.length <= maxBatchMessages && v.every(deviceId) && v.every((d, i) => i === 0 || (v[i - 1] as number) < d);
const sortedSet = (ids: Iterable<number>) => [...new Set(ids)].sort((a, b) => a - b);
const base64 = /^[A-Za-z0-9+/]+={0,2}$/;
const retainedSet = (v: unknown): v is string[] => Array.isArray(v) && v.length <= maxRetained && v.every((s) => typeof s === 'string' && base64.test(s));
export function readAccountProgress(store: Pick<SyncStore, 'get'>): Progress {
  const v = store.get(syncNamespace, accountSyncRecordId);
  if (v === undefined) return { format: accountSyncFormat, devices: [primaryDeviceId], refresh: [], sends: 0, inbound: [], outbound: [] };
  if (!isObject(v) || Object.keys(v).join() !== 'format,devices,refresh,sends,inbound,outbound' || v.format !== accountSyncFormat || !deviceSet(v.devices)
    || !v.devices.includes(primaryDeviceId) || !deviceSet(v.refresh) || !Number.isSafeInteger(v.sends) || (v.sends as number) < 0
    || !retainedSet(v.inbound) || !retainedSet(v.outbound)) throw new Error('account sync state unreadable');
  return structuredClone(v) as unknown as Progress;
}

export function createAccountSync(ports: AccountSyncPorts): AccountSync {
  let stopped = false, queue: Promise<unknown> = Promise.resolve(), immediate = 0;
  const inFlight = new Set<Promise<unknown>>();
  const counts = Object.fromEntries(accountRefusals.map((r) => [r, 0])) as Record<AccountRefusal, number>;
  const applied = Object.fromEntries(accountFamilies.map((f) => [f, 0])) as Record<AccountFamily, number>;
  let unchanged = 0;
  const extensions = { acceptSync: 0, draftSync: 0, verifySync: 0, convPinSync: 0, usernameSync: 0, usernameLinkSync: 0, backupStatusSync: 0 };
  /** Sent documents by outbox entry id (bounded), for a corrected re-send after 409/410. */
  const sent = new Map<string, Buffer>();
  const track = <T>(p: Promise<T>) => { inFlight.add(p); void p.finally(() => inFlight.delete(p)).catch(() => undefined); return p; };
  const lane = <T>(work: () => Promise<T>): Promise<T> => {
    if (stopped) return Promise.reject(new Error('account sync stopped'));
    if (ports.exclusive) return track(ports.exclusive(work));
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return track(next);
  };
  const ready = (): Ready | null => {
    const ctx = ports.context(), store = ports.store();
    return ctx.state === 'ready-for-initial-sync' && store ? { ctx, store } : null;
  };
  const reducerPorts = (r: Ready) => ({ store: r.store, ownAci: r.ctx.aci, history: ports.history(), activity: ports.activity(), drafts: ports.drafts?.() ?? null });
  async function reduce(r: Ready, event: LinkedEvent): Promise<'applied' | 'unchanged' | null> {
    try {
      const outcome = await applyAccountEvent(reducerPorts(r), event), family = familyOf(event);
      if (outcome === 'unchanged') unchanged++;
      else if (family === 'acceptSync' || family === 'draftSync' || family === 'verifySync' || family === 'convPinSync' || family === 'usernameSync'
        || family === 'usernameLinkSync' || family === 'backupStatusSync') extensions[family]++;
      else applied[family]++;
      return outcome;
    } catch { counts.unavailable++; return null; }
  }
  /** Documents the record could not take (a store write failed): held for this launch, retried like the persisted ones. */
  const held: Record<Queue, Buffer[]> = { inbound: [], outbound: [] };
  /** Retains `doc` at the end of `queue` (bounded: past maxRetained the oldest goes, counted). */
  async function retain(r: Ready, queue: Queue, doc: Buffer): Promise<void> {
    try {
      const progress = readAccountProgress(r.store), list = [...progress[queue], doc.toString('base64')];
      if (list.length > maxRetained) counts.unavailable += list.length - maxRetained;
      await r.store.put(syncNamespace, accountSyncRecordId, { ...progress, [queue]: list.slice(-maxRetained) });
    } catch {
      held[queue].push(Buffer.from(doc));
      if (held[queue].length > maxRetained) { held[queue].shift()?.fill(0); counts.unavailable++; }
    }
  }
  /**
   * The oldest retained document of `queue`: the persisted list first, then the held ones. MSGR-11.75-DESKTOP: `known` is the
   * record this lane itself just wrote (forget() / send()), reused instead of a fresh read + clone; absent, it is read (fail closed).
   */
  type Item = { persisted: string | null; doc: Buffer; progress: Progress | null };
  const oldest = (r: Ready, queue: Queue, known: Progress | null = null): Item | null => {
    let progress: Progress | null = known;
    if (!progress) try { progress = readAccountProgress(r.store); } catch { progress = null; }
    const first = progress?.[queue][0];
    if (first !== undefined) return { persisted: first, doc: Buffer.from(first, 'base64'), progress };
    const doc = held[queue][0];
    return doc ? { persisted: null, doc, progress } : null;
  };
  const retained = (r: Ready, queue: Queue) => oldest(r, queue) !== null;
  /**
   * Drops a retained inbound document once applied (or no longer decodable); false when the record could not be written, else
   * the record as it now stands (null: a held document, the record not read).
   */
  async function forget(r: Ready, item: { persisted: string | null }): Promise<Progress | null | false> {
    if (item.persisted === null) { held.inbound.shift()?.fill(0); return null; }
    try {
      const progress = readAccountProgress(r.store);
      if (progress.inbound[0] !== item.persisted) return progress;
      const next = { ...progress, inbound: progress.inbound.slice(1) };
      await r.store.put(syncNamespace, accountSyncRecordId, next);
      return next;
    } catch { counts.unavailable++; return false; }
  }
  /**
   * Re-applies retained inbound documents, then (when `outbound`) re-sends retained outbound ones, oldest first; each list stops at
   * its first that still fails. MSGR-11.75-DESKTOP: each step hands the record it wrote to the next, so a drained item costs ONE
   * read of the record (the fresh fail-closed read before its write), not three.
   */
  async function drain(r: Ready, outbound: boolean): Promise<void> {
    let known: Progress | null = null;
    for (let n = 0; n < 2 * maxRetained; n++) {
      const item = oldest(r, 'inbound', known);
      if (!item) break;
      const event = decodeAccountDocument(item.doc);
      if (event && (await reduce(r, event)) === null) break;
      const left = await forget(r, item);
      if (left === false) break;
      known = left;
    }
    if (!outbound) return;
    known = null;
    for (let n = 0; n < 2 * maxRetained; n++) {
      const item = oldest(r, 'outbound', known);
      const queued = item && (await send(r, item.doc, item.persisted, item.progress));
      if (!item || !queued) return;
      known = queued.progress;
      if (item.persisted === null) held.outbound.shift();
      // Queued, but its removal could not be recorded: stop rather than queue it again now (a later drain re-sends it once).
      else if (oldest(r, 'outbound', known)?.persisted === item.persisted) return;
    }
  }
  /**
   * Seals `doc` to every other own device and queues ONE outbox entry; false when nothing could be queued, else the record as
   * written (null when that write failed). `retained` (the persisted outbound head it came from) leaves the list in the same
   * put that records the send. `known` (MSGR-11.75-DESKTOP) is the record the caller read just now, with no await since.
   */
  async function send(r: Ready, doc: Buffer, retained: string | null = null, known: Progress | null = null): Promise<false | { progress: Progress | null }> {
    const sessions = ports.sessions(r);
    if (!sessions) { counts['session-failed']++; return false; }
    let before: Progress;
    if (known) before = known;
    else try { before = readAccountProgress(r.store); } catch { counts.unavailable++; return false; }
    const peers = before.devices.filter((d) => d !== r.ctx.deviceId);
    for (const peer of peers) {
      if (!before.refresh.includes(peer) && await sessions.hasSession(peer)) continue;
      const bundle = await ports.fetchBundle(r.ctx.deviceAuth(), r.ctx.aci, peer).catch(() => null);
      if (!bundle) { counts.network++; return false; }
      const installed = await sessions.install(bundle);
      if (installed !== 'installed') { counts[installed === 'foreign-identity' ? 'foreign-identity' : 'session-failed']++; return false; }
    }
    const timestamp = ports.now(), messages: OutgoingMessage[] = [];
    for (const peer of peers) {
      const sealed = await sessions.seal(peer, doc);
      if (!sealed) { counts['session-failed']++; return false; }
      messages.push({ destinationDeviceId: peer, destinationRegistrationId: sealed.registrationId, type: 'sync', content: sealed.content });
    }
    const id = `${sendIdPrefix}${timestamp}-${before.sends + 1}`;
    try { await ports.enqueue({ id, destinationAci: r.ctx.aci, timestamp, messages }); } catch { counts.network++; return false; }
    sent.set(id, doc);
    for (const old of [...sent.keys()].slice(0, Math.max(0, sent.size - rememberedSends))) { sent.get(old)?.fill(0); sent.delete(old); }
    // The entry is queued (durable in the outbox): a failure to record it below must not make the caller re-send it.
    try {
      const progress = readAccountProgress(r.store);
      const outbound = retained !== null && progress.outbound[0] === retained ? progress.outbound.slice(1) : progress.outbound;
      const next = { ...progress, sends: progress.sends + 1, refresh: progress.refresh.filter((d) => !peers.includes(d)), outbound };
      await r.store.put(syncNamespace, accountSyncRecordId, next);
      return { progress: next };
    } catch { counts.unavailable++; }
    return { progress: null };
  }
  /** A 409/410 to one of our entries: correct the persisted own-device set / stale sessions, then re-send that document (bounded). */
  async function correct(entry: Readonly<{ id: string; destinationAci: string }>, answer: SendAnswer): Promise<void> {
    const r = ready();
    if (!r || entry.destinationAci !== r.ctx.aci) return;
    // A 200 proves the relay reachable: anything retained goes now, oldest first.
    if (answer.kind === 'sent') { immediate = 0; await drain(r, true); return; }
    if (answer.kind !== 'mismatched-devices' && answer.kind !== 'stale-devices') return;
    const progress = readAccountProgress(r.store), self = r.ctx.deviceId;
    const valid = (ids: readonly number[]) => ids.filter((d) => deviceId(d) && d !== self);
    let { devices, refresh } = progress;
    if (answer.kind === 'mismatched-devices') {
      const extra = new Set(valid(answer.extraDevices).filter((d) => d !== primaryDeviceId)), missing = valid(answer.missingDevices);
      // A missing device gets a session only when none is held (the initial sync may already share one); a stale one is a 410.
      devices = sortedSet([...devices.filter((d) => !extra.has(d)), ...missing]).slice(0, maxBatchMessages);
      refresh = refresh.filter((d) => !extra.has(d));
    } else refresh = sortedSet([...refresh, ...valid(answer.staleDevices).filter((d) => devices.includes(d))]);
    if (devices.join() === progress.devices.join() && refresh.join() === progress.refresh.join()) return;
    await r.store.put(syncNamespace, accountSyncRecordId, { ...progress, devices, refresh });
    const doc = sent.get(entry.id);
    if (!doc) return;
    // The refused entry stays parked, so its change reached no device: re-sent at once (bounded), else retained.
    if (immediate >= maxImmediateResends) { await retain(r, 'outbound', doc); return; }
    immediate++;
    if (!(await send(r, doc))) await retain(r, 'outbound', doc);
  }
  return Object.freeze({
    async apply(envelope: DeliveredEnvelope, plaintext: Uint8Array) {
      const r = ready();
      if (!r || stopped) return;
      const event = decodeAccountDocument(plaintext);
      if (!event) { counts[refusalOf(plaintext)]++; return; }
      void envelope;
      // Already on sync.ts's serial queue (never lane() here). Earlier retained documents go first, in arrival order; a
      // document that cannot apply now is retained BEFORE sync.ts records its guid (it cannot be decrypted twice).
      await drain(r, false);
      if (retained(r, 'inbound') || (await reduce(r, event)) === null) await retain(r, 'inbound', Buffer.from(plaintext));
    },
    emit: (event: LinkedEvent) => lane(async (): Promise<EmitResult> => {
      const r = ready();
      if (!r) return 'unlinked';
      let doc: Buffer;
      // MSGR-16.9-DESKTOP: the phone's backup status is READ-ONLY here: this computer never claims a backup state of its own.
      if (event.kind === 'backupStatusSync') { counts.refused++; return 'refused'; }
      try { doc = encodeAccountDocument(event); } catch { counts.refused++; return 'refused'; }
      await drain(r, false);
      const outcome = await reduce(r, event);
      if (outcome === 'unchanged') return 'unchanged';
      // A local apply that failed is retried like an inbound one; the change leaves either way (the reducers order it).
      if (outcome === null) await retain(r, 'inbound', doc);
      await retain(r, 'outbound', doc);
      await drain(r, true);
      return retained(r, 'outbound') ? 'unsent' : 'sent';
    }),
    answered: (entry: Readonly<{ id: string; destinationAci: string }>, answer: SendAnswer) => {
      if (typeof entry?.id === 'string' && entry.id.startsWith(sendIdPrefix)) void lane(() => correct(entry, answer)).catch(() => undefined);
    },
    resume: () => lane(async () => { const r = ready(); if (r) await drain(r, true); }).catch(() => undefined),
    refusals: () => Object.freeze({ ...counts }),
    stats: () => Object.freeze({ applied: Object.freeze({ ...applied }), unchanged, extensions: Object.freeze({ ...extensions }) }),
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    stop: () => {
      stopped = true;
      for (const doc of [...sent.values(), ...held.inbound, ...held.outbound]) doc.fill(0);
      sent.clear(); held.inbound = []; held.outbound = [];
    },
  });
}
