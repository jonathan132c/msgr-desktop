import { readRecord, openWhole, storedAttachmentId } from './attachments.js';
import { sealedDigest } from './attachments-codec.js';
import { maxImageBytes } from './attachment-thumbs.js';
import type { DeviceStore } from './device-store.js';
import { imageKind, kindPrefix, viewEdge, type MediaDecoder } from './media-decoder.js';
import type { Decision } from './protection-capability.js';
import { isViewOnce, readViewOnce, viewOnceRefs, writeConsumed, writePurged } from './view-once-state.js';
import type { ViewOnceOpenState, ViewOnceStatusState } from './view-once-security.js';

/**
 * The protected view-once viewer's main-process side (MSGR-14.14-DESKTOP), reached only through view-once-boundary.ts
 * (viewOnce.status / viewOnce.open). An incoming view-once photo opens ONCE:
 *   1. the whole call is refused (throws) unless the ref is a live message of a listed chat; then, in this FAIL-CLOSED order, the
 *      window media protection and the chat lock (`protected`), then the MSGR-12.2 conservative decision (`refused`: unknown,
 *      unsupported, unprotected, uncertified ... withhold, nothing is opened), then the record (`none` unless an incoming,
 *      single-file image view-once item), then the consume record (`consumed`), then the stored file's own state (`transport`,
 *      `decrypt`: distinct, neither consumes);
 *   2. the stored ciphertext's digest is verified, the file opened in memory (never written), and its plaintext handed to the
 *      isolated media worker (a failure is `decrypt` or `failed`, neither consumes);
 *   3. every protection check runs again (a hide, lock or unlink while it decoded drops the pixels: `protected`, NOT consumed);
 *   4. the consume record is AWAITED: no pixel crosses until it is durable; the answer is the rendition, its plaintext zeroed;
 *   5. only then the ciphertext and any thumbnail are deleted (attachments.ts spendViewOnce) and the record marked purged. A
 *      consumed record that is not purged (a crash between 4 and 5) is swept on the next open, the first status of a store and
 *      by ref on every status, so the file never outlives its one view for long. An off-schema record reads as consumed, its
 *      ciphertext is deleted too (MSGR-11.287-DESKTOP), and the record itself is left exactly as it is.
 * Opens run on ONE lane, so concurrent asks (the same ref or not) queue in order and exactly one of them can ever see `ready`.
 * protect() is synchronous: it aborts the in-flight open, zeroes every buffer this service owns, bumps the generation so a late
 * reply is dropped, and calls `signal` (the renderer's no-payload clear). Nothing here logs; nothing plaintext is stored.
 */
export interface ViewOncePorts {
  /** The open device store, or null (closed, wiping). */
  store(): Pick<DeviceStore, 'get' | 'put' | 'ids' | 'getAttachment'> | null;
  /** A live message of a chat the list shows now. */
  live(messageRef: string): boolean;
  /** The ONE window media protection (media-protection.ts revealAllowed). */
  reveal(): boolean;
  /** The message belongs to a screenshot-locked chat (screenshot-compose.ts lockedMessage). */
  locked(messageRef: string): boolean;
  /** The MSGR-12.2 decision (protectedDisplayDecision over the report, host and certification records). */
  decision(): Decision;
  media: Pick<MediaDecoder, 'view'>;
  /** attachments.ts spendViewOnce: the ciphertext and thumbnail go. */
  spend(messageRef: string): Promise<void>;
  /** The no-payload "clear now" signal to the renderer. */
  signal(): void;
  now(): number;
}
export type OpenAnswer = Readonly<{ state: ViewOnceOpenState; reason: string; width: number; height: number; rgba: Uint8Array | null }>;
export type StatusAnswer = Readonly<{ state: ViewOnceStatusState; reason: string }>;
export interface ViewOnce {
  /** ONE open of `messageRef`; throws (refused whole) on a malformed ref or one that is not a live message of a listed chat. */
  open(messageRef: string): Promise<OpenAnswer>;
  /** The tile's state; messageRef '' is the protection-only form. Consumes and decodes nothing; throws like open(). */
  status(messageRef: string): StatusAnswer;
  /** Synchronous: abort, zero, drop late replies, signal the renderer. */
  protect(): void;
  /** Deletes the file of every consumed-but-not-purged item now. */
  sweep(): Promise<void>;
  settled(): Promise<void>;
}
const refused = () => new Error('view-once refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const none = (state: ViewOnceOpenState, reason = ''): OpenAnswer => Object.freeze({ state, reason, width: 0, height: 0, rgba: null });

export function createViewOnce(ports: ViewOncePorts): ViewOnce {
  let lane: Promise<unknown> = Promise.resolve(), generation = 0, abort = new AbortController(), sweptStore: object | null = null;
  const owned = new Set<Uint8Array>(), purging = new Map<string, Promise<void>>(), pending = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>) => { pending.add(p); void p.finally(() => pending.delete(p)).catch(() => undefined); return p; };
  const own = <T extends Uint8Array>(b: T): T => { owned.add(b); return b; };
  const erase = (b: Uint8Array | null | undefined) => { if (b) { b.fill(0); owned.delete(b); } };
  type Store = NonNullable<ReturnType<ViewOncePorts['store']>>;

  /** The item's pointer still says stored, or its ciphertext file is still on disk (an unreadable one counts as held). */
  const holdsFile = async (store: Store, ref: string): Promise<boolean> => {
    for (const f of readRecord(store, ref)?.files ?? []) {
      if (f.stored || await store.getAttachment(storedAttachmentId(f.attachmentId)).then((b) => b !== undefined, () => true)) return true;
    }
    return false;
  };
  /** Deletes one consumed item's ciphertext (idempotent) and marks it purged; failures leave it for the next sweep. */
  const purge = (store: Store, ref: string): Promise<void> => {
    const held = purging.get(ref);
    if (held) return held;
    const run = track((async () => {
      try {
        let r: ReturnType<typeof readViewOnce>;
        try { r = readViewOnce(store, ref); } catch {
          // MSGR-11.287-DESKTOP nit 1: an off-schema consume record already reads as consumed, so its ciphertext goes too. The record
          // itself is never written (no writePurged); the pointer / file state says "already spent", so later sweeps write nothing.
          if (await holdsFile(store, ref)) await ports.spend(ref);
          return;
        }
        if (r === null || r.purged) return;
        await ports.spend(ref); await writePurged(store, ref);
      } catch { /* retried by the next sweep */ }
    })()).finally(() => purging.delete(ref));
    purging.set(ref, run);
    return run;
  };
  const sweepAll = async (store: Store) => { sweptStore = store; await Promise.all(viewOnceRefs(store).map((ref) => purge(store, ref))); };
  /** The item's own gates, in order; null = the protection and lock hold and the decision allows. */
  const gate = (ref: string): { state: 'protected' | 'refused'; reason: string } | null => {
    if (!ports.reveal() || ports.locked(ref)) return { state: 'protected', reason: '' };
    const d = ports.decision();
    return d.allow ? null : { state: 'refused', reason: d.reason };
  };
  /** The incoming single-file image view-once record, or the answer word when it is not one. */
  const item = (store: Store, ref: string) => {
    let record: ReturnType<typeof readRecord>;
    try { record = readRecord(store, ref); } catch { return 'none' as const; }
    const file = record?.files[0];
    if (!record || !file || record.outgoing || record.files.length !== 1 || !isViewOnce(record, file) || !/^image\//i.test(file.contentType)) return 'none' as const;
    return { record, file };
  };
  const consumed = (store: Store, ref: string) => { try { return readViewOnce(store, ref) !== null; } catch { return true; } };

  async function openOnce(ref: string): Promise<{ result: OpenAnswer; after: () => Promise<void> }> {
    const gen = generation, signal = abort.signal, idle = async () => undefined;
    const reply = (result: OpenAnswer) => ({ result, after: idle });
    if (!ports.live(ref)) throw refused();
    const store = ports.store();
    const stop = gate(ref);
    if (stop) return reply(none(stop.state, stop.reason));
    if (!store) return reply(none('none'));
    await sweepAll(store);
    const found = item(store, ref);
    if (found === 'none') return reply(none('none'));
    if (consumed(store, ref)) return reply(none('consumed'));
    const { record, file } = found;
    if (record.state === 'decrypt') return reply(none('decrypt'));
    if (record.state !== 'ready' || !file.stored) return reply(none('transport'));
    if (file.size > maxImageBytes) return reply(none('none'));
    const dropped = () => gen !== generation || signal.aborted;
    const still = () => !dropped() && ports.reveal() && !ports.locked(ref) && ports.decision().allow && ports.live(ref) && ports.store() === store;
    let plain: Buffer | null = null, rgba: Uint8Array | null = null;
    try {
      let sealed: Buffer | undefined;
      try {
        sealed = await store.getAttachment(storedAttachmentId(file.attachmentId));
        if (dropped()) return reply(none('protected'));
        if (!sealed || !(await sealedDigest(sealed, signal)).equals(Buffer.from(file.digest, 'base64'))) return reply(none('decrypt'));
        plain = own(await openWhole(sealed, file, signal));
      } catch { return reply(none(dropped() ? 'protected' : 'decrypt')); }
      if (dropped()) return reply(none('protected'));
      const bytes = plain as Buffer; // opened above (the catch returned otherwise)
      const kind = imageKind(bytes.subarray(0, kindPrefix));
      if (kind !== 'jpeg' && kind !== 'png' && kind !== 'gif') return reply(none('none'));
      let decoded: Awaited<ReturnType<MediaDecoder['view']>>;
      try { decoded = await ports.media.view(bytes); } catch { return reply(none(dropped() ? 'protected' : 'failed')); }
      if (decoded.ok && decoded.view) rgba = own(decoded.view.rgba);
      if (!still()) return reply(none('protected'));
      if (!decoded.ok || !decoded.view || decoded.view.width > viewEdge || decoded.view.height > viewEdge
        || decoded.view.rgba.length !== decoded.view.width * decoded.view.height * 4) return reply(none('none'));
      // CONSUME BEFORE REVEAL: the durable record is awaited; only then does any pixel leave this function.
      try { await writeConsumed(store, ref, ports.now()); } catch { return reply(none('failed')); }
      if (!still()) return reply(none('protected'));
      owned.delete(rgba as Uint8Array);
      const result: OpenAnswer = Object.freeze({ state: 'ready', reason: '', width: decoded.view.width, height: decoded.view.height, rgba: rgba as Uint8Array });
      rgba = null;
      return { result, after: () => purge(store, ref) };
    } finally { erase(plain); erase(rgba); }
  }

  return Object.freeze({
    open(messageRef: string): Promise<OpenAnswer> {
      if (!isRef(messageRef) || !ports.live(messageRef)) return Promise.reject(refused());
      const run = lane.then(() => openOnce(messageRef));
      lane = run.then((r) => r.after(), () => undefined).catch(() => undefined);
      return track(run.then((r) => r.result));
    },
    status(messageRef: string): StatusAnswer {
      if (messageRef !== '' && (!isRef(messageRef) || !ports.live(messageRef))) throw refused();
      if (messageRef === '') return Object.freeze({ state: ports.reveal() ? 'none' : 'protected', reason: '' });
      const stop = gate(messageRef), store = ports.store();
      if (stop) return Object.freeze(stop);
      if (!store) return Object.freeze({ state: 'none', reason: '' });
      if (sweptStore !== store) void track(sweepAll(store));
      const found = item(store, messageRef);
      if (found === 'none') return Object.freeze({ state: 'none', reason: '' });
      if (consumed(store, messageRef)) { void purge(store, messageRef); return Object.freeze({ state: 'consumed', reason: '' }); }
      const state = found.record.state === 'decrypt' ? 'decrypt' : found.record.state !== 'ready' || !found.file.stored ? 'transport' : 'unopened';
      return Object.freeze({ state, reason: '' });
    },
    protect(): void {
      generation++; abort.abort(); abort = new AbortController();
      for (const b of owned) b.fill(0);
      owned.clear();
      ports.signal();
    },
    sweep: async () => { const store = ports.store(); if (store) await sweepAll(store); },
    settled: async () => { while (pending.size > 0) await Promise.allSettled([...pending]); await lane.catch(() => undefined); },
  });
}
