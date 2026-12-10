import { deletedIds, messageKey } from './account-sync-reducers.js';
import type { AttachmentRoutes, SignedTransfer } from './attachment-ports.js';
import { attachmentFormat, attachmentNamespace, attachmentRecordId, storedAttachmentId } from './attachments.js';
import { directCutoff } from './conversation-cutoff.js';
import type { Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';
import { sealedLength } from './attachments-codec.js';
import { decodeDecision, decodeIndex, decodeManifest, expirySeconds, indexPartIndex, maxIndexBytes, mediaFits, openPart, partDigest, partKey, partNonceHex, verifyPart,
  type HistoryManifest, type ManifestMedia } from './history-codec.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import { decodeEnvelope } from './link-codec.js';
import type { HistoryHandoff } from './provisioning.js';
import { maxBatch, maxTextLength, messageRef, type MessageInput, type MessageSearch } from './search.js';
import type { DeviceAuth } from './unlink.js';

/**
 * The linked-device history import (MSGR-12.8-DESKTOP), main process only, over the published MSGR-7.6-IOS contract
 * (history-codec.ts; msgr-ios docs/history-transfer.md). The phone owns consent; nothing imports without its `transfer`
 * decision, and the renderer has no part in it (no capability; nothing crosses).
 *   1. accept(): the link flow (provisioning.ts `history` port) hands over, once linked, the still-open provisioning
 *      channel and a holder of the link-session key that opens AT MOST ONE decision envelope. The first frame is the
 *      decision; the channel is closed and the key discarded right after it (a replayed or second envelope is never
 *      opened). No frame within decisionWaitMs (the injected timer: the phone's Cancel sends nothing), a closed channel,
 *      a refused envelope, `startFresh`, or a decision whose aci / deviceId / linkCode is not this device's own all end
 *      with NOTHING imported (a terminal record carrying no key). A `transfer` at or after its expiresAt on this clock is
 *      refused before anything is downloaded or decrypted; so is one whose expiresAt lies further ahead than the producer's
 *      one-day expiry plus maxDecisionSkewMs (`refused`, its key never stored; MSGR-11.96-DESKTOP).
 *   2. An accepted transfer is ONE sealed record of the encrypted store, inbox/history-import msgr-history-import/1: the
 *      archive id, the 32-byte one-time archive key (sealed at rest by the store, so an authenticated retry after a
 *      relaunch can resume), the index pointer and a per-part fetched bitmap. It never carries a chunk of plaintext.
 *   3. run() (resume(): after the initial state applied, on every authenticated reconnect and at launch): the index, then
 *      part 0 (the manifest), then every ELIGIBLE media part, each downloaded through GET /v1/attachments/:id/download-url
 *      + the signed GET (attachment-ports.ts, the same routes as attachments), its SHA-256 checked against the index (the
 *      index's against indexDigest) BEFORE it is decrypted, every chunk opened in memory (never a plaintext temp file),
 *      then its CIPHERTEXT stored (putAttachment) and its bit set; a completed part is never fetched again. A media file is
 *      eligible only when its MESSAGE timestamp >= the manifest's mediaCutoff (re-checked here, not trusted to the
 *      producer); older media is never requested and stays on the phone. A download failure is `transport` (the record
 *      stays, the next resume() retries what is missing); a digest, tag, length or shape failure is `decrypt` (terminal).
 *   4. apply, only once EVERY needed part verified: media pointers first (inbox/attachment/<messageRef> msgr-attachment/1,
 *      the part key + zero nonce + ciphertext digest, so attachments.ts opens them like any stored file), then every text
 *      through search.ts recordMessageHistory under <author aci>:<timestamp> (a re-apply after an interruption adds no
 *      duplicate) and chats.ts recordConversationActivity. Then the terminal record drops the archive key.
 * The one-time key is disposed on EVERY end (imported, decrypt, expired; never stored for the others) and its in-memory
 * Buffers are zeroed after each use; a second archive under it is refused because the record admits one archive only.
 * Nothing here logs; outcomes are payload-free words.
 */
export const historyNamespace = 'inbox' as const, historyRecordId = 'history-import', historyFormat = 'msgr-history-import/1';
/** How long the link session waits for the phone's decision before starting with no history (the phone's Cancel). */
export const decisionWaitMs = 15 * 60_000;
/**
 * How far ahead of this clock the phone's clock may be (MSGR-11.96-DESKTOP): a transfer whose expiresAt lies past
 * now + expirySeconds * 1000 + this is refused before anything is stored, so the sealed one-time key is at rest for at
 * most a day and an hour. No producer publishes a skew; one hour tolerates an ordinary drift, not a forged far expiry.
 */
export const maxDecisionSkewMs = 60 * 60_000;
/** Finished parts whose fetched bits are persisted together (MSGR-11.96-DESKTOP): progress I/O is O(parts / this), not O(parts). */
export const markFlushEvery = 16;
/** The index part's sealed size bound (its size is not listed anywhere before it is fetched). */
export const maxIndexSealedBytes = sealedLength(maxIndexBytes);
export const historyOutcomes = Object.freeze(['', 'imported', 'start-fresh', 'timeout', 'closed', 'refused', 'expired', 'decrypt'] as const);
export type HistoryOutcome = (typeof historyOutcomes)[number];
export type HistoryState = 'idle' | 'waiting' | 'importing' | 'done';
export type HistoryStatus = Readonly<{ state: HistoryState; outcome: HistoryOutcome; failure: '' | 'transport' }>;
type PartRecord = { attachmentId: string; digest: string; size: number };
/** The progress record: fixed keys in this order; archiveKey is null on every terminal record. */
export type HistoryRecord = { format: typeof historyFormat; state: 'importing' | 'done'; outcome: HistoryOutcome; failure: '' | 'transport'; archiveId: string | null;
  archiveKey: string | null; indexAttachmentId: string | null; indexDigest: string | null; expiresAt: number | null; parts: PartRecord[] | null; fetched: string };
export const historyRecordFields = Object.freeze(['format', 'state', 'outcome', 'failure', 'archiveId', 'archiveKey', 'indexAttachmentId', 'indexDigest', 'expiresAt',
  'parts', 'fetched'] as const);
export type HistoryStore = Pick<DeviceStore, 'get' | 'put' | 'putAttachment' | 'getAttachment'>;
export interface HistoryPorts {
  context(): LinkedDeviceContext;
  store(): HistoryStore | null;
  routes: Pick<AttachmentRoutes, 'downloadUrl'>;
  transfer: Pick<SignedTransfer, 'get'>;
  history(): Pick<MessageSearch, 'recordMessageHistory'> | null;
  activity(): Pick<Chats, 'recordConversationActivity' | 'activity'> | null;
  /** The phone's initial state applied (sync.ts state `applied`): history imports only after it. */
  applied(): boolean;
  now(): number;
  /** Arms one timer; returns its cancel. */
  timer(fn: () => void, ms: number): () => void;
}
export interface HistoryImport {
  /** The link flow's `history` port: takes ownership of the hand-off (its key and channel) and waits for the decision. */
  accept(handoff: HistoryHandoff): void;
  /** Continues an accepted transfer (once the initial state applied; after an interruption only the missing parts). */
  resume(): Promise<void>;
  status(): HistoryStatus;
  settled(): Promise<void>;
  /** Stops for good: the pending hand-off's key discarded and channel closed, in-flight downloads aborted. */
  stop(): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nullableString = (v: unknown) => v === null || typeof v === 'string';
const validRecord = (v: unknown): v is HistoryRecord => isObject(v) && Object.keys(v).join() === historyRecordFields.join() && v.format === historyFormat
  && (v.state === 'importing' || v.state === 'done') && (historyOutcomes as readonly unknown[]).includes(v.outcome) && (v.failure === '' || v.failure === 'transport')
  && nullableString(v.archiveId) && nullableString(v.archiveKey) && nullableString(v.indexAttachmentId) && nullableString(v.indexDigest)
  && (v.expiresAt === null || Number.isSafeInteger(v.expiresAt)) && typeof v.fetched === 'string' && /^[01]*$/.test(v.fetched)
  && (v.parts === null || (Array.isArray(v.parts) && v.parts.every((p) => isObject(p) && typeof p.attachmentId === 'string' && typeof p.digest === 'string'
    && Number.isSafeInteger(p.size)))) && (v.state === 'done' ? v.archiveKey === null : typeof v.archiveKey === 'string');
/** missing -> null; off-schema -> throws (fail closed: never overwritten, nothing imported). */
export function readHistoryRecord(store: Pick<DeviceStore, 'get'>): HistoryRecord | null {
  const v = store.get(historyNamespace, historyRecordId);
  if (v === undefined) return null;
  if (!validRecord(v)) throw new Error('history record unreadable');
  return v;
}
const terminalRecord = (outcome: HistoryOutcome, archiveId: string | null = null): HistoryRecord => ({ format: historyFormat, state: 'done', outcome, failure: '',
  archiveId, archiveKey: null, indexAttachmentId: null, indexDigest: null, expiresAt: null, parts: null, fetched: '' });
const transportFailed = Symbol('transport');

export function createHistoryImport(ports: HistoryPorts): HistoryImport {
  let stopped = false, waiting: HistoryHandoff | null = null, cancelWait: (() => void) | null = null, abandon: (() => void) | null = null, failure: '' | 'transport' = '';
  let chain: Promise<void> = Promise.resolve(), queued: Promise<void> | null = null;
  const aborts = new AbortController();
  const serial = (work: () => Promise<void>): Promise<void> => { const p = chain.then(work).catch(() => undefined); chain = p; return p; };
  const release = (h: HistoryHandoff) => { h.key.discard(); h.channel.close(); };
  const record = (): HistoryRecord | null | 'unreadable' => { const s = ports.store(); if (!s) return null; try { return readHistoryRecord(s); } catch { return 'unreadable'; } };
  const write = async (r: HistoryRecord) => { const s = ports.store(); if (!s || stopped) throw new Error('history store closed'); await s.put(historyNamespace, historyRecordId, r); };
  const finish = (outcome: HistoryOutcome, archiveId: string | null = null) => write(terminalRecord(outcome, archiveId));

  async function decide(h: HistoryHandoff, frame: string | null | 'timeout'): Promise<void> {
    if (frame === null || frame === 'timeout') { release(h); if (!stopped) await finish(frame === 'timeout' ? 'timeout' : 'closed'); return; }
    const envelope = decodeEnvelope(frame);
    const opened = envelope ? h.key.open(envelope) : null;
    // One decision per link session: whatever the frame was, the key is spent and the channel closed now.
    release(h);
    const decision = opened ? decodeDecision(opened) : null;
    opened?.fill(0);
    if (stopped) { if (decision?.decision === 'transfer') decision.archiveKey.fill(0); return; }
    if (!decision) { await finish('refused'); return; }
    const key = decision.decision === 'transfer' ? decision.archiveKey : null;
    try {
      if (decision.aci !== h.aci || decision.deviceId !== h.deviceId || decision.linkCode !== h.linkCode) { await finish('refused'); return; }
      if (decision.decision === 'startFresh') { await finish('start-fresh'); return; }
      if (ports.now() >= decision.expiresAt) { await finish('expired', decision.archiveId); return; }
      // MSGR-11.96-DESKTOP: the producer sets expiresAt = createdAt + expirySeconds * 1000, so one further away than that
      // (plus the allowed clock skew) is not a fresh decision: refused, and its key is never stored.
      if (decision.expiresAt > ports.now() + expirySeconds * 1000 + maxDecisionSkewMs) { await finish('refused'); return; }
      await write({ format: historyFormat, state: 'importing', outcome: '', failure: '', archiveId: decision.archiveId, archiveKey: decision.archiveKey.toString('base64'),
        indexAttachmentId: decision.indexAttachmentId, indexDigest: decision.indexDigest.toString('base64'), expiresAt: decision.expiresAt, parts: null, fetched: '' });
    } finally { key?.fill(0); }
    await run();
  }

  /**
   * One part's ciphertext from the object store (at most `limit` bytes; exactly `exact` when the index names its size), its
   * SHA-256 checked BEFORE anything decrypts it: the bytes, transportFailed (no answer) or null (wrong size or digest).
   */
  async function download(auth: DeviceAuth, attachmentId: string, limit: number, exact: number | null, digest: Buffer): Promise<Buffer | null | typeof transportFailed> {
    let sealed: Buffer;
    try { sealed = await ports.transfer.get(await ports.routes.downloadUrl(auth, attachmentId), limit, aborts.signal); } catch { return transportFailed; }
    return (exact === null || sealed.length === exact) && (await partDigest(sealed)).equals(digest) ? sealed : null;
  }

  async function run(): Promise<void> {
    const r = record();
    const ctx = ports.context(), store = ports.store();
    if (stopped || !store || r === null || r === 'unreadable' || r.state !== 'importing' || ctx.state !== 'ready-for-initial-sync' || !ports.applied()) return;
    const archiveKey = Buffer.from(r.archiveKey as string, 'base64');
    try {
      // Refused at or after expiresAt before any further download or decrypt; nothing applies before every part verified.
      if (r.expiresAt === null || ports.now() >= r.expiresAt) { await finish('expired', r.archiveId); return; }
      const auth = ctx.deviceAuth();
      let current = r;
      const progress = async (next: Partial<HistoryRecord>) => { current = { ...current, ...next, failure: '' }; await write(current); };
      if (current.parts === null) {
        const sealed = await download(auth, current.indexAttachmentId as string, maxIndexSealedBytes, null, Buffer.from(current.indexDigest as string, 'base64'));
        if (sealed === transportFailed) { failure = 'transport'; await write({ ...current, failure: 'transport' }); return; }
        let index = null;
        try { if (sealed) { const plain = openPart(archiveKey, indexPartIndex, sealed); index = decodeIndex(plain); plain.fill(0); } } catch { index = null; }
        if (!index || index.archiveId !== current.archiveId) { await finish('decrypt', current.archiveId); return; }
        await progress({ parts: index.parts.map((p) => ({ attachmentId: p.attachmentId, digest: p.digest.toString('base64'), size: p.size })), fetched: '0'.repeat(index.parts.length) });
      }
      const parts = current.parts as PartRecord[];
      const fetched = () => current.fetched;
      // MSGR-11.96-DESKTOP: a finished part's bit is set in memory and the whole record re-sealed once per markFlushEvery
      // parts, with the transport-failure write and before apply (a crash re-fetches at most the unflushed tail:
      // putAttachment is idempotent, a flushed part is never fetched again).
      let unflushed = 0;
      const flush = async () => { if (unflushed > 0) { unflushed = 0; await progress({}); } };
      const mark = async (i: number) => {
        current = { ...current, fetched: `${fetched().slice(0, i)}1${fetched().slice(i + 1)}` };
        if (++unflushed >= markFlushEvery) await flush();
      };
      /** Fetches + verifies part i unless already done; 'ok' | 'transport' | 'decrypt'. */
      const fetchPart = async (i: number, plaintextSize: number | null): Promise<'ok' | 'transport' | 'decrypt'> => {
        if (fetched()[i] === '1') return 'ok';
        const p = parts[i]!;
        const sealed = await download(auth, p.attachmentId, p.size, p.size, Buffer.from(p.digest, 'base64'));
        if (sealed === transportFailed) return 'transport';
        if (sealed === null) return 'decrypt';
        const size = await verifyPart(archiveKey, i, sealed);
        if (size === null || (plaintextSize !== null && size !== plaintextSize)) return 'decrypt';
        await store.putAttachment(storedAttachmentId(p.attachmentId), sealed);
        await mark(i);
        return 'ok';
      };
      const fail = async (why: 'transport' | 'decrypt') => {
        if (why === 'decrypt') { await finish('decrypt', current.archiveId); return; }
        // This write carries every bit set in memory so far (the pending batch is flushed with it).
        failure = 'transport'; unflushed = 0; await write({ ...current, failure: 'transport' });
      };
      const manifestResult = await fetchPart(0, null);
      if (manifestResult !== 'ok') { await fail(manifestResult); return; }
      const manifest = await readManifest(store, archiveKey, parts);
      if (!manifest || manifest.aci !== ctx.aci || manifest.deviceId !== ctx.deviceId || manifest.archiveId !== current.archiveId || manifest.expiresAt !== current.expiresAt) {
        await finish('decrypt', current.archiveId); return;
      }
      const media = eligibleMedia(manifest, parts);
      if (media === null) { await finish('decrypt', current.archiveId); return; }
      for (const m of media) {
        const result = await fetchPart(m.part, m.size);
        if (result !== 'ok') { await fail(result); return; }
      }
      await flush();
      await apply(ctx.aci, manifest, media, parts, archiveKey);
      failure = '';
      await finish('imported', current.archiveId);
    } finally { archiveKey.fill(0); }
  }

  async function readManifest(store: HistoryStore, archiveKey: Buffer, parts: PartRecord[]): Promise<HistoryManifest | null> {
    const sealed = await store.getAttachment(storedAttachmentId(parts[0]!.attachmentId));
    if (!sealed) return null;
    let plain: Buffer | null = null;
    try { plain = openPart(archiveKey, 0, sealed); return decodeManifest(plain, parts.length); } catch { return null; } finally { plain?.fill(0); }
  }

  /** The media this device imports: message timestamp >= mediaCutoff (re-checked here), sizes matching the index; null on doubt. */
  function eligibleMedia(manifest: HistoryManifest, parts: PartRecord[]): ManifestMedia[] | null {
    const at = new Map(manifest.messages.map((m) => [m.id, m.timestamp]));
    const out: ManifestMedia[] = [];
    for (const m of manifest.media) {
      const p = parts[m.part];
      if (!p || !mediaFits(m, p.size)) return null;
      if ((at.get(m.messageId) ?? -1) >= manifest.mediaCutoff) out.push(m);
    }
    return out;
  }

  async function apply(ownAci: string, manifest: HistoryManifest, media: readonly ManifestMedia[], parts: PartRecord[], archiveKey: Buffer): Promise<void> {
    const history = ports.history(), activity = ports.activity(), store = ports.store();
    if (!history || !activity || !store) throw new Error('history import unavailable');
    const conversations = new Map(manifest.conversations.map((c) => [c.id, c]));
    const ids = new Map<string, { conversationId: string; id: string; outgoing: boolean }>();
    const inputs: MessageInput[] = [];
    // MSGR-14.7-DESKTOP: a message this account deleted (Delete for me here or on the phone) is never imported back.
    // MSGR-11.112-DESKTOP: an unreadable account state throws here, before any write: nothing imports, the record stays importing.
    const gone = deletedIds(store);
    for (const m of manifest.messages) {
      const c = conversations.get(m.conversationId)!;
      if (c.kind === 'direct' && c.peerAci && m.timestamp <= (directCutoff(store, c.peerAci) ?? -1)) continue;
      const author = m.direction === 'outgoing' ? ownAci : m.senderAci ?? (c.kind === 'direct' ? c.peerAci : null);
      if (author === null) continue;
      const id = messageKey(author, m.timestamp);
      if (gone.has(id)) continue;
      ids.set(m.id, { conversationId: m.conversationId, id, outgoing: m.direction === 'outgoing' });
      inputs.push({ conversationId: m.conversationId, id, at: m.timestamp, outgoing: m.direction === 'outgoing', text: (m.body ?? '').slice(0, maxTextLength), expiresAt: null });
    }
    // Media pointers first (as messages.ts writes an attachment record before its row); an existing record is never rewritten.
    const byMessage = new Map<string, ManifestMedia[]>();
    for (const m of media) byMessage.set(m.messageId, [...(byMessage.get(m.messageId) ?? []), m]);
    const nonce = Buffer.from(partNonceHex, 'hex').toString('base64');
    for (const [messageId, files] of byMessage) {
      const target = ids.get(messageId);
      if (!target) continue;
      const ref = messageRef(target.conversationId, target.id);
      if (store.get(attachmentNamespace, attachmentRecordId(ref)) !== undefined) continue;
      await store.put(attachmentNamespace, attachmentRecordId(ref), { format: attachmentFormat, outgoing: target.outgoing, state: 'ready',
        files: [...files].sort((a, b) => a.position - b.position).map((f) => {
          const key = partKey(archiveKey, f.part), p = parts[f.part]!;
          const stored = { attachmentId: p.attachmentId, contentType: f.contentType, key: key.toString('base64'), nonce, digest: p.digest, size: f.size,
            fileName: f.fileName, stored: true, duration: f.durationMs, viewOnce: false };
          key.fill(0);
          return stored;
        }) });
    }
    for (let at = 0; at < inputs.length; at += maxBatch) await history.recordMessageHistory(inputs.slice(at, at + maxBatch));
    const newest = new Map<string, number>();
    for (const m of inputs) newest.set(m.conversationId, Math.max(newest.get(m.conversationId) ?? 0, m.at));
    for (const [conversationId, at] of newest) {
      const before = activity.activity(conversationId);
      await activity.recordConversationActivity(conversationId, { at, unreadCount: before?.unreadCount ?? 0, mentioned: before?.mentioned ?? false });
    }
  }

  return Object.freeze({
    accept(handoff: HistoryHandoff): void {
      const existing = record();
      if (stopped || waiting !== null || existing !== null) { release(handoff); return; }
      waiting = handoff;
      // The decision is queued at once (settled() covers a pending decision); it runs when the frame, the timer or a close comes.
      let decided = false, resolveFrame: (frame: string | null | 'timeout') => void = () => undefined;
      const frame = new Promise<string | null | 'timeout'>((resolve) => { resolveFrame = resolve; });
      const settle = (next: string | null | 'timeout') => {
        if (decided) return;
        decided = true; cancelWait?.(); cancelWait = null; waiting = null;
        resolveFrame(next);
      };
      cancelWait = ports.timer(() => settle('timeout'), decisionWaitMs);
      // stop() settles it directly: a channel whose close() never answers a pending next() must not hold settled() (a wipe awaits it).
      abandon = () => settle(null);
      handoff.channel.next().then((next) => settle(next), () => settle(null));
      void serial(async () => decide(handoff, await frame));
    },
    // While a decision is pending there is nothing to resume (and no resume queues behind it). MSGR-11.96-DESKTOP: resumes
    // that arrive while a run is queued but not yet started share it (every received envelope calls this), so a burst costs
    // one run; the slot clears as the run starts, so a resume during a run still queues exactly one fresh run after it.
    resume(): Promise<void> {
      if (waiting) return Promise.resolve();
      if (queued) return queued;
      const next = serial(async () => { if (queued === next) queued = null; await run(); });
      queued = next;
      return next;
    },
    status(): HistoryStatus {
      if (waiting) return Object.freeze({ state: 'waiting', outcome: '', failure: '' });
      const r = record();
      if (r === null) return Object.freeze({ state: 'idle', outcome: '', failure: '' });
      if (r === 'unreadable') return Object.freeze({ state: 'done', outcome: 'refused', failure: '' });
      return Object.freeze({ state: r.state, outcome: r.outcome, failure: r.state === 'importing' ? r.failure || failure : '' });
    },
    settled: async () => { await chain; },
    stop(): void {
      stopped = true; cancelWait?.(); cancelWait = null;
      if (waiting) { release(waiting); waiting = null; }
      abandon?.(); abandon = null;
      aborts.abort();
    },
  });
}
