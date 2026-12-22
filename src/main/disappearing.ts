import type { PrivacySync, SentSync } from './account-sync-codec.js';
import { readAccountState } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import { attachmentNamespace, attachmentRecordId } from './attachments.js';
import { thumbNamespace, thumbRecordId } from './attachment-thumbs.js';
import type { Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';
import { readPrivacySettings } from './privacy-state.js';
import type { MessageSearch } from './search.js';

/**
 * Disappearing messages (MSGR-14.9-DESKTOP), main process only: the production expiry scheduler, the purge of an expired
 * message's secondary copies, and the per-chat / default timer changes.
 *   - The scheduler: sweepNow() (main.ts awaits it once the store opened, BEFORE the link flow can report linked, i.e. before
 *     the workspace or any transcript can be shown, so a relaunch after expiry purges first) and start(interval), the per-minute
 *     sweep on the timer port main.ts supplies (an unref'd setInterval; the tests a controlled clock). Every sweep is
 *     serialized and does, per expired message (search.ts sweepExpired: the history slot tombstoned, its search postings
 *     dropped, so a re-delivered copy is never stored again): its sealed inbox/attachment/<messageRef> pointer (the only key to
 *     its stored ciphertext) and inbox/attachment-thumb/<messageRef> thumbnail set to null (as chat-actions.ts deleteLocal does),
 *     and the chat's unread count lowered by exactly the expired messages among its unread (the newest `unread` incoming ones),
 *     through chats.ts recordConversationActivity (the time never moves; nothing unread left clears the mention too). That
 *     unread / mention badge is the ONLY notification surface desktop has (no OS notification or tray exists yet): that is what
 *     "clears notifications" means here. Quotes need no write: a quote of an expired original already resolves unavailable at
 *     read time (search.ts), and the read path excludes an expired message the moment its expiresAt passes, between sweeps too.
 *   - setChatTimer(ref, seconds): the chat listed under `ref` NOW (re-derived; direct chats only: the published timerUpdate
 *     names a destinationAci, so a group or Note to Self is `false`, the named gap); `seconds` must be one of the phone's
 *     presets (anything else refuses whole). ONE published sentSync timerUpdate at max(now, stored + 1) through account-sync.ts
 *     emit (applied locally first: timer:<aci>, the synced row's timerSeconds, ONE timer-change system row; then one sealed
 *     own-device send, retained offline). The same timer again sends nothing. No existing message's expiry changes.
 *   - setDefaultTimer(seconds): ONE published privacySync carrying the converged readReceipts / typingIndicators /
 *     linkPreviews unchanged and the new defaultTimerSeconds, at max(now, stored + 1). A chat started after it inherits it
 *     (chats.ts records the default with the start); existing chats keep theirs. A default change writes no system row: no
 *     chat's timer changed.
 * Refused whole (throws) on any doubt; nothing here logs.
 */
/** The phone's preset timers (DesktopSettings.dc.html "Disappearing messages": Off .. 4 weeks; Custom time is the named gap). */
export const timerPresets = Object.freeze([0, 30, 300, 3600, 28800, 86400, 604800, 2419200] as const);
/** Each preset's board label, index for index (MSGR-11.109-DESKTOP: exported so chats.timer hands the renderer these, never a copy). */
export const presetLabels = Object.freeze(['Off', '30 seconds', '5 minutes', '1 hour', '8 hours', '1 day', '1 week', '4 weeks'] as const);
export const sweepIntervalMs = 60_000;
/** Encrypted inbox journal: identifiers only, retained BEFORE history loses the cleanup references. Each sweep admits
 * only what fits beside pending work; a full journal drains without scanning history. Pending work is never evicted. */
export const cleanupNamespace = 'inbox', cleanupRecordId = 'disappearing-cleanup', cleanupFormat = 'msgr-disappearing-cleanup/1';
export const maxCleanupMessages = 100_000;
/** The board's label of a timer ("1 hour"); a non-preset (another device's custom time) in whole units. */
export function timerLabel(seconds: number): string {
  const i = (timerPresets as readonly number[]).indexOf(seconds);
  if (i >= 0) return presetLabels[i] as string;
  for (const [unit, n] of [['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]] as const) {
    if (seconds % n === 0) return `${seconds / n} ${unit}${seconds / n === 1 ? '' : 's'}`;
  }
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}
/** The timer-change system row's text (search-boundary.ts messages.list). */
export const systemRowText = (seconds: number) => (seconds === 0 ? 'Disappearing messages turned off' : `Disappearing messages set to ${timerLabel(seconds)}`);
/** The sentence Settings announces after a new default for new chats lands (MSGR-11.109-DESKTOP: owned here, not by timer.js). */
export const defaultTimerText = (seconds: number) => `New chats: ${timerLabel(seconds)}`;

export type DisappearingStore = Pick<DeviceStore, 'get' | 'put'>;
export interface DisappearingPorts {
  /** The open device store, or null (closed, wiping). */
  store(): DisappearingStore | null;
  linked(): boolean;
  now(): number;
  search(): Pick<MessageSearch, 'sweepExpired'>;
  /** MSGR-15.15-DESKTOP: the call history; its expired entries leave with the sweep (their callIds stay as tombstones). */
  callHistory?(): { sweep(now: number): Promise<unknown> } | null;
  chats(): Pick<Chats, 'members' | 'activity' | 'recordConversationActivity' | 'settled'>;
  /** account-sync.ts emit(): local apply first, then one sealed own-device send. */
  emit(event: SentSync | PrivacySync | (() => PrivacySync | null)): Promise<EmitResult>;
}
export type Interval = (fn: () => void, ms: number) => () => void;
export interface Disappearing {
  /** One sweep now (serialized): how many messages it removed; 0 without a store. */
  sweepNow(): Promise<number>;
  /** Starts the per-minute sweep on `interval` (idempotent); stop() ends it. */
  start(interval: Interval): void;
  stop(): void;
  /** The chat listed under `ref`'s timer and the account default, or null (not listed, unlinked). */
  timer(ref: string): Readonly<{ seconds: number; defaultSeconds: number; settable: boolean }> | null;
  /** The account default for new chats, or null (unlinked, not synced yet). */
  defaultTimer(): number | null;
  setChatTimer(ref: string, seconds: number): Promise<boolean>;
  setDefaultTimer(seconds: number): Promise<boolean>;
  settled(): Promise<void>;
}

const refused = () => new Error('timer refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const isPreset = (v: unknown): v is number => typeof v === 'number' && (timerPresets as readonly number[]).includes(v);
function readCleanup(store: DisappearingStore): string[] {
  const v = store.get(cleanupNamespace, cleanupRecordId);
  if (v === undefined) return [];
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw refused();
  const r = v as Record<string, unknown>;
  if (Object.keys(r).join() !== 'format,messages' || r.format !== cleanupFormat || !Array.isArray(r.messages)
    || r.messages.length > maxCleanupMessages || !r.messages.every(isRef) || new Set(r.messages).size !== r.messages.length) throw refused();
  return r.messages as string[];
}

export function createDisappearing(ports: DisappearingPorts): Disappearing {
  let queue: Promise<unknown> = Promise.resolve(), cancel: (() => void) | null = null;
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const linked = () => { try { return ports.linked(); } catch { return false; } };
  const ready = () => (linked() ? ports.store() : null);
  const listed = (ref: unknown) => { if (!isRef(ref)) throw refused(); return ports.chats().members().find((m) => m.row.ref === ref); };
  const settings = (store: DisappearingStore) => readPrivacySettings(store);
  /** The synced default (the privacySync reducer writes it into the applied settings), or null when unreadable / not synced yet. */
  const defaultOf = (store: DisappearingStore) => { try { return settings(store)?.defaultTimerSeconds ?? null; } catch { return null; } };

  const sweep = async (): Promise<number> => {
    const store = ports.store();
    if (!store) return 0;
    try { await ports.callHistory?.()?.sweep(ports.now()); } catch { /* retried by the next sweep; never blocks the message sweep */ }
    let pending = readCleanup(store);
    const removed = await ports.search().sweepExpired(async (messages) => {
      pending = [...new Set([...pending, ...messages.map((m) => m.messageRef)])];
      if (pending.length > maxCleanupMessages) throw refused();
      await store.put(cleanupNamespace, cleanupRecordId, { format: cleanupFormat, messages: pending });
    }, maxCleanupMessages - pending.length);
    if (removed.length === 0 && pending.length === 0) return 0;
    // Only NEW tombstones lower unread. Settle this before attachment cleanup can throw; a cleanup-only retry must
    // never subtract again (another incoming message may have arrived in the meantime).
    const chats = ports.chats();
    for (const id of new Set(removed.map((r) => r.conversationId))) {
      const before = chats.activity(id);
      if (!before || before.unreadCount === 0) continue;
      const gone = removed.filter((r) => r.conversationId === id && r.incomingRank !== null && r.incomingRank < before.unreadCount).length;
      if (gone === 0) continue;
      const unreadCount = before.unreadCount - gone;
      await chats.recordConversationActivity(id, { at: before.at, unreadCount, mentioned: unreadCount > 0 && before.mentioned });
    }
    await chats.settled();
    // Drain even when search returned []. Both nulls are idempotent; acknowledge only after every record was purged.
    // On a pointer, thumbnail or acknowledgement failure the encrypted journal still names all unfinished work.
    for (const messageRef of pending) {
      for (const [ns, id] of [[attachmentNamespace, attachmentRecordId(messageRef)], [thumbNamespace, thumbRecordId(messageRef)]] as const) {
        const value = store.get(ns, id);
        if (value !== undefined && value !== null) await store.put(ns, id, null);
      }
    }
    if (pending.length > 0) await store.put(cleanupNamespace, cleanupRecordId, { format: cleanupFormat, messages: [] });
    return removed.length;
  };

  return Object.freeze({
    sweepNow: () => serial(sweep),
    start: (interval: Interval) => { if (cancel === null) cancel = interval(() => { void serial(sweep).catch(() => 0); }, sweepIntervalMs); },
    stop: () => { cancel?.(); cancel = null; },
    timer: (ref: string) => {
      const m = listed(ref), store = ready();
      if (!m || !store) return null;
      return Object.freeze({ seconds: m.timerSeconds, defaultSeconds: defaultOf(store) ?? 0, settable: m.row.kind === 'direct' && m.aci !== null });
    },
    defaultTimer: () => { const store = ready(); return store ? defaultOf(store) : null; },
    setChatTimer: (ref: string, seconds: number) => serial(async () => {
      if (!isPreset(seconds)) throw refused();
      const m = listed(ref), store = ready();
      if (!m || !store || m.row.kind !== 'direct' || m.aci === null) return false;
      if (m.timerSeconds === seconds) return true;
      const stored = readAccountState(store).versions[`timer:${m.aci}`]?.[0] ?? -1, timestamp = Math.max(ports.now(), stored + 1);
      const outcome = await ports.emit({ v: 1, kind: 'sentSync', destinationAci: m.aci, timestamp,
        content: { v: 1, kind: 'timerUpdate', timestamp, expireTimerSeconds: seconds } });
      if (outcome === 'refused') throw refused();
      return outcome === 'sent' || outcome === 'unsent' || outcome === 'unchanged';
    }),
    setDefaultTimer: (seconds: number) => serial(async () => {
      if (!isPreset(seconds)) throw refused();
      const store = ready();
      if (!store) return false;
      // MSGR-16.1-DESKTOP: read/build on the account-sync lane, just like the privacy switches; untouched fields cannot race.
      let available = false;
      const outcome = await ports.emit(() => {
        const s = ready() === store ? readPrivacySettings(store, false) : null;
        if (!s) return null;
        available = true;
        if (s.defaultTimerSeconds === seconds) return null;
        const state = readAccountState(store);
        const timestamp = Math.max(ports.now(), (state.versions.privacy?.[0] ?? -1) + 1);
        return { v: 1, kind: 'privacySync', timestamp, readReceipts: s.readReceipts, typingIndicators: s.typingIndicators,
          linkPreviews: s.linkPreviews, defaultTimerSeconds: seconds };
      });
      if (!available) return false;
      if (outcome === 'refused') throw refused();
      return (outcome === 'sent' || outcome === 'unsent' || outcome === 'unchanged')
        && ready() === store && readPrivacySettings(store, false)?.defaultTimerSeconds === seconds;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
