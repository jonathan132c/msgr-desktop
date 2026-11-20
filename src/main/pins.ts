import { createHash } from 'node:crypto';
import type { EmitResult } from './account-sync.js';
import type { LinkedEvent, PinContent } from './account-sync-codec.js';
import { applyAccountEvent, readAccountState, type Version } from './account-sync-reducers.js';
import { chatRef, type ChatMember } from './chats.js';
import { encodePin, type PeerPin } from './messages-codec.js';
import type { SendState } from './messages.js';
import { idParts, type ReactLane } from './reactions.js';
import { messageRef, type MessageSearch, type TranscriptMessage } from './search.js';
import type { SyncStore } from './sync.js';

/**
 * Pinned messages (MSGR-14.8-DESKTOP), main process only, over two published contracts and NO new wire field: the
 * content-schema `pin` document between the two sides of a 1:1 chat (msgr-ios docs/content-schema.md, MSGR-5.7-IOS:
 * {v, kind, timestamp, targetTimestamp, targetAuthorAci, unpin}; messages-codec.ts) and the msgr-linked-account-state-v1
 * sentSync `pin` between this account's own devices (MSGR-7.5-IOS; account-sync-codec.ts PinContent).
 *   - STATE: ONE place, the existing last-writer-wins `pin:<author aci>:<timestamp>` keys of profile/account-state
 *     (account-sync-reducers.ts `pin`: '1' pinned / '0' unpinned, dated by the pin's own timestamp, an equal time broken by
 *     the value's UTF-8 order; a deleteSync drops the key and a deleted message never gains one again). So duplicates,
 *     replays, out-of-order and offline deliveries converge once, and the phone's sentSync pins land where ours do.
 *   - VIEW (read time, never stored): a chat's pins are the '1'-valued keys naming a LIVE message of that chat in the
 *     encrypted history (search.ts quotable(): a deleted, pruned or expired message is not there), newest-pinned first,
 *     an equal pin time ordered by key; the renderer sees at most maxPins of them. A deleted or disappeared pinned message
 *     therefore leaves the banner with NO write, and its text can never surface from here.
 *   - LIMIT: at most maxPins (3) per chat (msgr-ios docs/linked-account-state.md "pin / unpin (at most 3 per chat)"). The
 *     phone's receiver rule "a fourth pin releases the oldest" (content-schema.md) would lose a pin silently; this computer
 *     never does that on its own: a fourth pin is answered `limit` (nothing written or sent) unless the caller asks for
 *     `replace` (the renderer sends it only after the user's explicit confirm), which first sends an EXPLICIT unpin of the
 *     oldest-pinned message(s), then the pin, each as its own published document, so every device converges on the same
 *     three without relying on any receiver-side release. A peer's or the phone's fourth pin still shows only the newest
 *     three (the derived view's cap: a display rule, no write).
 *   - SENDING (messages.pin): the chat is re-derived from the rows listed NOW (a pending request is never one) and the
 *     target from the LIVE encrypted history by opaque refs through quotable() (never a view-once message, as VIEW); any doubt refuses the whole call. A group is `unsupported` (the
 *     named gap: content-schema.md lets a group envelope carry only text), and so is a blocked peer, both before anything is
 *     written. Each change is applied locally first through account-sync.ts emit (the reducer, then ONE sealed own-device
 *     sentSync pin), then, for a direct chat, the content-schema pin is sealed 1:1 through the message outbox (messages.ts
 *     queue: retained offline, SafetyGate-held like every 1:1 seal). Note to Self: the sentSync only.
 *   - RECEIVING (messages.ts process(), after authorize-before-decrypt, 1:1 envelopes only): applyPeerPin() applies the
 *     ENVELOPE sender's pin through the same reducer, only to a live message of the sender's own chat authored by the
 *     sender or this account (a 1:1 pin names nothing else); anything else is dropped and nothing is recorded.
 * Nothing here logs.
 */
export const maxPins = 3;
/**
 * How far past this computer's now a PEER's pin may be dated (24 h of clock skew). Its timestamp is the last-writer-wins
 * version of the pin key, so one dated further ahead (up to Number.MAX_SAFE_INTEGER) would leave no safe later stamp for
 * this desktop's unpin; such a pin is dropped (nothing recorded), as a target that is not live here is.
 */
export const maxPinSkewMs = 86_400_000;
export type PinState = SendState | 'limit';
export type PinResult = Readonly<{ state: PinState }>;
/** One pinned, live message of a chat: the history's view of it, when it was pinned, and its account-state key. */
export type PinnedMessage = Readonly<{ message: TranscriptMessage; pinnedAt: number; key: string }>;
export type PinView = Readonly<{ items: readonly TranscriptMessage[]; revision: string }>;
type Lookups = Pick<MessageSearch, 'quotable'> & Partial<Pick<MessageSearch, 'liveToken'>>;
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const pinKey = (id: string) => `pin:${id}`;

/**
 * The live message `id` of the chat `conversationId` (listed under `rowRef`), re-derived from the encrypted history, or null.
 * Through search.ts quotable(): ONE live (not deleted, pruned or expired), non-view-once message by its opaque ref, over the
 * chat's cached derive; no transcript window is built and the single cached window messages.open is served from is left
 * alone. A view-once message never surfaces as a pin (its text is never shown outside its protected viewer).
 */
export function liveMessage(history: Lookups, conversationId: string, rowRef: string, id: string): TranscriptMessage | null {
  const ref = messageRef(conversationId, id), m = history.quotable(rowRef, ref);
  return m && m.id === id && m.messageRef === ref ? m : null;
}
/** Whose messages can be pinned in a chat: a direct chat's two participants, Note to Self's own; a group none (named gap). */
const authorsOf = (member: ChatMember, own: string) => (member.row.kind === 'direct' && member.aci ? [own, member.aci] : member.row.kind === 'noteToSelf' ? [own] : []);
type Descriptor = Readonly<{ key: string; pinnedAt: number }>;
const newest = (a: Descriptor, b: Descriptor) => b.pinnedAt - a.pinnedAt || Buffer.compare(Buffer.from(b.key, 'utf8'), Buffer.from(a.key, 'utf8'));
const candidates = new WeakMap<Readonly<Record<string, Version>>, ReadonlyMap<string, readonly Descriptor[]>>();
/** Account snapshots are immutable: enumerate unrelated keys once per committed snapshot, never once per poll. */
function pinCandidates(versions: Readonly<Record<string, Version>>, member: ChatMember, own: string): readonly Descriptor[] {
  let indexed = candidates.get(versions);
  if (!indexed) {
    const byAuthor = new Map<string, Descriptor[]>();
    for (const [key, v] of Object.entries(versions)) {
      if (!key.startsWith('pin:') || v[1] !== '1') continue;
      const author = key.slice(4, key.lastIndexOf(':')), list = byAuthor.get(author) ?? [];
      list.push(Object.freeze({ key, pinnedAt: v[0] })); byAuthor.set(author, list);
    }
    indexed = byAuthor; candidates.set(versions, indexed);
  }
  const byAuthor = indexed;
  return [...new Set(authorsOf(member, own))].flatMap((author) => byAuthor.get(author) ?? []).sort(newest);
}
/** Every live pinned message of the chat, newest-pinned first (equal times: the key sorting later by UTF-8 bytes first). */
export function pinnedIn(versions: Readonly<Record<string, Version>>, history: Lookups, member: ChatMember, own: string): readonly PinnedMessage[] {
  const prefixes = authorsOf(member, own).map((a) => `pin:${a}:`), out: PinnedMessage[] = [];
  for (const [key, v] of Object.entries(versions)) {
    if (v[1] !== '1' || !prefixes.some((p) => key.startsWith(p))) continue;
    const message = liveMessage(history, member.id, member.row.ref, key.slice(4));
    if (message) out.push(Object.freeze({ message, pinnedAt: v[0], key }));
  }
  return Object.freeze(out.sort(newest));
}

type Writer = Pick<SyncStore, 'get' | 'put'>;
/**
 * Receiver-side: the peer `senderAci`'s decrypted pin in its own chat `conversationId`, to a live message authored by the
 * sender or this account, applied through the account-state `pin` reducer (last-writer-wins). `applied` when it changed the
 * state, `unchanged` for a replay or an older one, `dropped` for another author, a target not live here or a pin dated more
 * than maxPinSkewMs after `now` (nothing recorded).
 */
export async function applyPeerPin(history: Partial<Lookups> | null, store: Writer, conversationId: string, senderAci: string, ownAci: string, doc: PeerPin,
  now: number): Promise<'applied' | 'unchanged' | 'dropped'> {
  if (!history?.quotable || (doc.targetAuthorAci !== senderAci && doc.targetAuthorAci !== ownAci)) return 'dropped';
  if (!Number.isSafeInteger(now) || doc.timestamp > now + maxPinSkewMs) return 'dropped';
  const id = `${doc.targetAuthorAci}:${doc.targetTimestamp}`;
  if (!liveMessage(history as Lookups, conversationId, chatRef(conversationId), id)) return 'dropped';
  const content: PinContent = { v: 1, kind: 'pin', timestamp: doc.timestamp, targetTimestamp: doc.targetTimestamp, targetAuthorAci: doc.targetAuthorAci, unpin: doc.unpin };
  return applyAccountEvent({ store, ownAci, history: null, activity: null }, { v: 1, kind: 'sentSync', destinationAci: senderAci, timestamp: doc.timestamp, content });
}

/** What the pin lane needs from messages.ts (its own state stays there): messages.ts pinLane(). */
export type PinLane = Pick<ReactLane, 'ready' | 'history' | 'blocked' | 'stamp' | 'queue' | 'unsupported'>;
export interface PinsPorts {
  /** The chats listed now (chats.ts members()). */
  members(): readonly ChatMember[];
  /** messages.ts pinLane(), or null before the message path exists. */
  lane(): PinLane | null;
  /** account-sync.ts emit: applied locally first, then ONE sealed own-device send (awaited: the local apply decides). */
  emit(event: LinkedEvent): Promise<EmitResult>;
}
export interface Pins {
  /** The listed chat `rowRef`'s pinned messages (at most maxPins, newest-pinned first) and a revision moving with them; throws on an unknown ref. */
  view(rowRef: string): PinView;
  /** Pins (or unpins) the live message `messageRef` of the listed chat `rowRef`; throws on any doubt. */
  pin(rowRef: string, messageRef: string, pin: boolean, replace: boolean): Promise<PinResult>;
}
const refused = () => new Error('pin refused');
const done = (state: PinState): PinResult => Object.freeze({ state });

export function createPins(ports: PinsPorts): Pins {
  // Keep descriptors only, never cached message text. A token includes history writes, store identity and natural expiry.
  let selected: { versions: Readonly<Record<string, Version>>; store: SyncStore; history: Lookups; token: symbol; chat: string;
    kind: string; peer: string | null; own: string; targets: readonly Descriptor[] } | null = null;
  const member = (rowRef: string): ChatMember | null => {
    if (!isRef(rowRef)) return null;
    try { return ports.members().find((m) => m.row.ref === rowRef) ?? null; } catch { return null; }
  };
  const empty: PinView = Object.freeze({ items: Object.freeze([]), revision: '0' });
  /** One sentSync pin applied locally then sealed to this account's devices, then (direct chats) the content-schema pin to the peer. */
  const change = async (lane: PinLane, m: ChatMember, own: string, target: string, at: number, unpin: boolean): Promise<PinState | null> => {
    const parts = idParts(target), r = lane.ready();
    if (!parts || !r) return 'unavailable';
    const content: PinContent = { v: 1, kind: 'pin', timestamp: at, targetTimestamp: parts.at, targetAuthorAci: parts.author, unpin };
    const outcome = await ports.emit({ v: 1, kind: 'sentSync', destinationAci: m.aci ?? own, timestamp: at, content });
    if (outcome === 'refused' || outcome === 'unlinked') return 'unavailable';
    // `unchanged`: another writer (the phone, a concurrent call) already holds this or a newer state; nothing more to send.
    if (outcome === 'unchanged' || m.row.kind !== 'direct' || !m.aci) return null;
    const doc = encodePin(at, parts.at, parts.author, unpin);
    const state = await lane.queue(r, { peerAci: m.aci, timestamp: at, doc: doc.toString('base64') });
    doc.fill(0);
    return state;
  };
  return Object.freeze({
    view(rowRef: string): PinView {
      const m = member(rowRef);
      if (!m) { selected = null; throw refused(); }
      const lane = ports.lane(), r = lane?.ready() ?? null, history = (lane?.history() ?? null) as Partial<Lookups> | null;
      if (!r || !history?.quotable) { selected = null; return empty; }
      let versions: Readonly<Record<string, Version>>;
      try { versions = readAccountState(r.store).versions; } catch { selected = null; return empty; }
      const h = history as Lookups, own = r.ctx.aci, token = h.liveToken?.(rowRef);
      if (h.liveToken && token == null) { selected = null; return empty; }
      let items: TranscriptMessage[];
      if (token !== undefined && token !== null && selected?.token === token && selected.versions === versions && selected.store === r.store
        && selected.history === h && selected.chat === m.id && selected.kind === m.row.kind && selected.peer === m.aci && selected.own === own) {
        items = selected.targets.flatMap((p) => { const live = liveMessage(h, m.id, rowRef, p.key.slice(4)); return live ? [live] : []; });
      } else {
        const targets: Descriptor[] = []; items = [];
        for (const p of pinCandidates(versions, m, own)) {
          const live = liveMessage(h, m.id, rowRef, p.key.slice(4));
          if (live) { targets.push(p); items.push(live); }
          if (items.length === maxPins) break;
        }
        selected = token == null ? null : { versions, store: r.store, history: h, token, chat: m.id, kind: m.row.kind, peer: m.aci, own, targets };
      }
      if (items.length === 0) return empty;
      const revision = createHash('sha256').update(items.map((x) => `${x.messageRef}\0${x.at}\0${x.text}`).join('\0'), 'utf8').digest('hex').slice(0, 16);
      return Object.freeze({ items: Object.freeze(items), revision });
    },
    async pin(rowRef: string, ref: string, pin: boolean, replace: boolean): Promise<PinResult> {
      const m = member(rowRef);
      if (!m || !isRef(ref) || typeof pin !== 'boolean' || typeof replace !== 'boolean') throw refused();
      const lane = ports.lane(), r = lane?.ready() ?? null, history = (lane?.history() ?? null) as Partial<Lookups> | null;
      if (!lane || !r || !history?.quotable) return done('unavailable');
      // Named gap: a group envelope carries only text (content-schema.md); never a blocked peer. Both before anything is written.
      if (m.row.kind === 'group' || (m.row.kind === 'direct' && (!m.aci || lane.blocked(r, m.aci)))) { lane.unsupported(); return done('unsupported'); }
      // The target through the read side's own lookup (search.ts quotable()): a deleted, expired or VIEW-ONCE message is no
      // target, so nothing is ever pinned that view() could not list (and the renderer could not unpin).
      const target = history.quotable(m.row.ref, ref);
      if (!target || target.messageRef !== ref || !idParts(target.id)) throw refused();
      let versions: Readonly<Record<string, Version>>;
      try { versions = readAccountState(r.store).versions; } catch { return done('unavailable'); }
      const own = r.ctx.aci, stored = versions[pinKey(target.id)], pinned = stored?.[1] === '1';
      // Nothing to change (already in that state): nothing written or sent.
      if (pin === pinned) return done('queued');
      const stampAfter = (v: Version | undefined) => Math.max(lane.stamp(), (v?.[0] ?? 0) + 1);
      if (pin) {
        const current = pinnedIn(versions, history as Lookups, m, own);
        if (current.length >= maxPins) {
          // A fourth pin never silently releases one: refused, unless the user explicitly confirmed replacing the oldest.
          if (!replace) return done('limit');
          for (const old of current.slice(maxPins - 1)) {
            const released = await change(lane, m, own, old.key.slice(4), stampAfter(versions[old.key]), true);
            if (released === 'unavailable') return done('unavailable');
          }
        }
      }
      return done(await change(lane, m, own, target.id, stampAfter(stored), !pin) ?? 'queued');
    },
  });
}
