import type { ChatMember } from './chats.js';
import type { TypingAction } from './messages-codec.js';
import type { SyncStore } from './sync.js';
import { readPrivacySettings } from './privacy-state.js';

/**
 * Typing indicators (MSGR-14.3-DESKTOP), main process only, following the phone of record (msgr-ios docs/content-schema.md
 * `typing`, MSGR-4.6-IOS / MSGR-4.8-IOS): `started` at most every typingResendMs while the composer changes, `stopped` on a
 * send, an emptied field, a switch to another chat or typingIdleMs without a change; a receiver shows `started` for
 * typingShowMs, then clears it. Time is ONLY the injected {now, timer} ports, so expiry is this module's own timer callback.
 *   - outbound (local): the renderer reports its composer by the chat list's opaque row ref (typing-boundary.ts). A signal
 *     leaves only when the account's synced "Typing indicators" setting is on (settings.typingIndicators, applied by the
 *     initial sync and privacySync; unknown or unreadable = off) AND the delivery session is online (a stale indicator is
 *     never queued for a later reconnect) AND messages.ts typing() agrees (a listed, so accepted, unblocked direct chat).
 *     Off, nothing is sealed, queued or sent: the decision is counted as `suppressed`, never deferred. These are request-time
 *     checks; messages.ts seal() re-checks the switch, the listed row and the block on the lane right before the seal and any
 *     409/410 re-send (MSGR-14.18-DESKTOP), so a change applied in between still stops it (`sent` counts the request only).
 *   - inbound (received): per chat and sender, from messages.ts after its authorize-before-decrypt (own aci, blocked,
 *     unknown sender, non-member refused before decryption). A `started` older than typingShowMs (a replayed backlog) is
 *     ignored; a `stopped`, or the sender's text or (MSGR-14.17-DESKTOP) attachment message, ends it at once and cancels its
 *     expiry timer. MSGR-14.17-DESKTOP: the sentAt of each sender's last stop per chat is remembered (in memory, cleared with
 *     the indicators by reset() and stop()), and a `started` whose sentAt is not newer than it is ignored, so a start that
 *     arrives after its own stop never revives the indicator.
 *   - reset(): every authenticated (re)connect and a wipe clear every shown indicator (a peer still typing sends `started`
 *     again within typingResendMs), so nothing seen before a disconnect persists past it.
 *   - status(rowRef): only for a chat the chat list shows NOW (a request or an unknown ref shows nothing). The phrase is the
 *     design's "<Name> is typing": a direct chat's title; in a group the sender's direct-chat title, else "Someone" (named
 *     gap: the synced state carries no member names). The newest typer is shown.
 *   - MSGR-22.5-DESKTOP, the chat list: rowRefs() names the listed DIRECT rows whose entry is non-empty AND whose peer may show
 *     typing now (the optional `mayShow` port, main.ts: chats.ts typingMayLeave = the effective Typing indicators switch on,
 *     the peer not blocked by the shared block rule, its direct chat listed, so never a request); without the port nothing
 *     shows (fail closed). A group row never shows typing here (the group piece owns it). No cap: every entry is kept and
 *     listed. revision() moves exactly once per EFFECTIVE change of the map: a new entry, a cleared one (stopped, the sender's
 *     message, the expiry timer's own callback) or a reset() that cleared any; a repeated `started` only re-arms its timer.
 *     MSGR-11.213-DESKTOP: rowRefs() asks `mayShow` ONCE for all typing peers (chats.ts typingMayShow: one fresh read, not one
 *     typingMayLeave per peer) and takes the caller's already built chat list when given (chats.status: overview()'s members).
 * Nothing here logs, stores or names an aci outside the main process.
 */
export const typingResendMs = 10_000, typingIdleMs = 5_000, typingShowMs = 15_000;
export const someone = 'Someone';

export interface TypingPorts {
  now(): number;
  timer(fn: () => void, ms: number): () => void;
  /** The account's synced Typing indicators switch (typingIndicatorsOn()); false when unknown. */
  enabled(): boolean;
  /** The delivery session is online (delivery.ts status().state === 'online'). */
  online(): boolean;
  /** messages.ts typing(): one sealed typing document to the listed chat `rowRef`; resolves whether it was queued. */
  send(rowRef: string, action: TypingAction): Promise<boolean>;
  /** The rows the chat list shows now (chats.ts members()). */
  members(): readonly ChatMember[];
  /** MSGR-22.5-DESKTOP: which of the direct peers `acis` may show typing in the chat list now (MSGR-11.213-DESKTOP nit 1: ONE
   * call per rowRefs(), main.ts chats.ts typingMayShow, typingMayLeave's rule over one read); absent = never. */
  mayShow?(acis: readonly string[]): ReadonlySet<string>;
}
export type TypingStatus = Readonly<{ active: boolean; phrase: string }>;
export type TypingStats = Readonly<{ sent: number; suppressed: number; shown: number; expired: number }>;
export interface Typing {
  /** The composer of `rowRef` changed (`active`) or emptied / sent / closed; whether a signal was queued. Throws on an unknown ref. */
  local(rowRef: string, active: boolean): Promise<boolean>;
  /** messages.ts `typing` port: an authorized peer's typing in a chat. */
  received(conversationId: string, senderAci: string, action: TypingAction, sentAt: number): void;
  status(rowRef: string): TypingStatus;
  /** Clears every shown indicator (each authenticated (re)connect, a wipe). */
  reset(): void;
  stats(): TypingStats;
  /** MSGR-22.5-DESKTOP: the opaque refs of the listed direct rows that show typing now (see the module comment).
   * MSGR-11.213-DESKTOP nit 2: `members` = the chat list the caller already built (chats-boundary.ts: overview()'s), else members(). */
  rowRefs(members?: readonly ChatMember[]): ReadonlySet<string>;
  /** MSGR-22.5-DESKTOP: moves exactly once per effective change of the shown entries. */
  revision(): number;
  /** Resolves when every queued signal has been handed to the outbox (or refused). */
  settled(): Promise<void>;
  stop(): void;
}

/** The synced Typing indicators switch of `store`; false when nothing is synced or the state is unreadable (fail closed). */
export function typingIndicatorsOn(store: Pick<SyncStore, 'get'> | null): boolean {
  return readPrivacySettings(store)?.typingIndicators === true;
}

const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

export function createTyping(ports: TypingPorts): Typing {
  let stopped = false, out: { ref: string; startedAt: number } | null = null, cancelIdle: (() => void) | null = null;
  const stats = { sent: 0, suppressed: 0, shown: 0, expired: 0 };
  let revision = 0;
  const inFlight = new Set<Promise<unknown>>();
  // conversation id -> sender aci -> when it started and its expiry timer.
  const shown = new Map<string, Map<string, { at: number; cancel: () => void }>>();
  // MSGR-14.17-DESKTOP: conversation id + sender aci -> the sentAt of that sender's last stop in that chat.
  const lastStopped = new Map<string, number>();
  const members = (): readonly ChatMember[] => { try { return ports.members(); } catch { return []; } };
  const member = (rowRef: string) => (isRef(rowRef) ? members().find((m) => m.row.ref === rowRef) ?? null : null);

  const signal = (rowRef: string, action: TypingAction): Promise<boolean> => {
    if (stopped || !ports.enabled() || !ports.online()) { stats.suppressed++; return Promise.resolve(false); }
    stats.sent++;
    const p = ports.send(rowRef, action).catch(() => false);
    inFlight.add(p); void p.finally(() => inFlight.delete(p));
    return p;
  };
  const stopOut = (): Promise<boolean> => {
    cancelIdle?.(); cancelIdle = null;
    if (!out) return Promise.resolve(false);
    const ref = out.ref; out = null;
    return signal(ref, 'stopped');
  };
  const clear = (conversationId: string, aci: string): boolean => {
    const chat = shown.get(conversationId), entry = chat?.get(aci);
    if (!chat || !entry) return false;
    entry.cancel(); chat.delete(aci);
    if (chat.size === 0) shown.delete(conversationId);
    return true;
  };

  return Object.freeze({
    async local(rowRef: string, active: boolean): Promise<boolean> {
      if (!member(rowRef) || typeof active !== 'boolean') throw new Error('typing refused');
      if (stopped) return false;
      // Another chat's composer: the previous one stopped typing.
      const switched = out !== null && out.ref !== rowRef ? stopOut() : null;
      if (!active) { await switched; return out?.ref === rowRef ? stopOut() : false; }
      cancelIdle?.();
      cancelIdle = ports.timer(() => { cancelIdle = null; void stopOut(); }, typingIdleMs);
      await switched;
      const now = ports.now();
      if (out && out.ref === rowRef && now - out.startedAt < typingResendMs) return false;
      // Only a start that actually left opens the 10 s window (a suppressed one must not delay the next real start).
      const suppressed = stats.suppressed, sent = signal(rowRef, 'started');
      if (stats.suppressed === suppressed) out = { ref: rowRef, startedAt: now };
      return sent;
    },
    received(conversationId: string, senderAci: string, action: TypingAction, sentAt: number): void {
      if (stopped || typeof conversationId !== 'string' || typeof senderAci !== 'string') return;
      const key = `${conversationId}\u0000${senderAci}`, stoppedAt = lastStopped.get(key);
      if (action === 'started' && stoppedAt !== undefined && sentAt <= stoppedAt) return;
      const had = clear(conversationId, senderAci);
      if (action === 'stopped' && Number.isSafeInteger(sentAt) && (stoppedAt === undefined || sentAt > stoppedAt)) lastStopped.set(key, sentAt);
      if (action !== 'started' || !Number.isSafeInteger(sentAt) || ports.now() - sentAt >= typingShowMs) { if (had) revision++; return; }
      const chat = shown.get(conversationId) ?? new Map<string, { at: number; cancel: () => void }>();
      shown.set(conversationId, chat);
      // The production expiry path: this timer's own callback clears the indicator.
      const cancel = ports.timer(() => { if (clear(conversationId, senderAci)) { stats.expired++; revision++; } }, typingShowMs);
      chat.set(senderAci, { at: ports.now(), cancel });
      stats.shown++;
      // MSGR-22.5-DESKTOP: a repeated start of a shown pair only re-armed its timer (no effective change).
      if (!had) revision++;
    },
    status(rowRef: string): TypingStatus {
      const m = member(rowRef), chat = m ? shown.get(m.id) : undefined;
      if (!m || !chat || chat.size === 0) return Object.freeze({ active: false, phrase: '' });
      const [aci] = [...chat.entries()].sort((a, b) => b[1].at - a[1].at)[0] as [string, unknown];
      const who = m.row.kind === 'direct' ? m.row.title
        : members().find((x) => x.row.kind === 'direct' && x.aci === aci)?.row.title ?? someone;
      return Object.freeze({ active: true, phrase: `${who || someone} is typing` });
    },
    reset(): void { if (shown.size > 0) revision++; for (const chat of shown.values()) for (const e of chat.values()) e.cancel(); shown.clear(); lastStopped.clear(); },
    stats: (): TypingStats => Object.freeze({ ...stats }),
    rowRefs(listed?: readonly ChatMember[]): ReadonlySet<string> {
      // Nothing shown: no chat-list read at all (the common case of every chats.status).
      if (shown.size === 0 || !ports.mayShow) return new Set();
      const candidates: { aci: string; ref: string }[] = [];
      for (const m of listed ?? members()) {
        if (m.row.kind === 'direct' && m.aci !== null && shown.has(m.id)) candidates.push({ aci: m.aci, ref: m.row.ref });
      }
      if (candidates.length === 0) return new Set();
      // MSGR-11.213-DESKTOP nit 1: ONE eligibility read for every typing peer (per-peer failures fail closed inside it).
      try {
        const admitted = ports.mayShow(candidates.map((c) => c.aci));
        return new Set(candidates.filter((c) => admitted.has(c.aci)).map((c) => c.ref));
      } catch { return new Set(); /* fail closed: none shown */ }
    },
    revision: (): number => revision,
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    stop(): void { stopped = true; cancelIdle?.(); cancelIdle = null; out = null; for (const chat of shown.values()) for (const e of chat.values()) e.cancel(); shown.clear(); lastStopped.clear(); },
  });
}
