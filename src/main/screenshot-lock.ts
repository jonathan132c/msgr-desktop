import type { ChatMember, ListedChat } from './chats.js';
import { encodeScreenshotLock, type PeerScreenshotLock } from './messages-codec.js';
import type { PinLane } from './pins.js';
import { screenshotProtectionAvailable } from './screenshot-protection.js';
import type { ScreenshotState, ShotState } from './screenshot-state.js';
import type { MessageSearch } from './search-api.js';

/**
 * The lock rule and its feedback (MSGR-33.11-DESKTOP), main process only; pure policy over injected ports. Nothing here logs.
 *   - lockedConversation(member): a DIRECT chat is locked while the peer's requirement of this account is on, a GROUP while the
 *     group's flag is on, AND this computer cannot block screenshots (screenshot-protection.ts: false on Linux and
 *     every platform but macOS and Windows, so a chat is never locked where the window's content protection applies). A record that cannot be read reads LOCKED for a direct or group chat (fail closed: nothing is shown
 *     until the state is trustworthy again). Note to Self and any other row are never locked. lockedRef / lockedMessage answer the
 *     same for an opaque chat ref and for a message ref (the boundaries' one injected port); each skips the chat-list build while
 *     nothing at all can be locked. lockedRef reads ONE listed chat (chats.ts listedChat: no row built); lockedMessage asks the
 *     history whether the message is live in a locked chat (search.ts holds(): view-once and system rows included, unlike quotable()).
 *     among(list) is the locked subset of ONE chat-list build, made only when something can be locked (search.run: per call, not per hit),
 *     and stamp() moves whenever the lock inputs may have (the validated record object), so a snapshot built before can re-check.
 *   - MSGR-16.3-DESKTOP: "this computer can block screenshots" now means the OS API is present AND protectedDisplayDecision() allows (observed,
 *     certified; certifiedRecords() is empty until MSGR-16.14-DESKTOP). In production a required chat is therefore LOCKED on macOS and Windows too
 *     (never shielded on the flag alone), and peerLocked() reports screenshotLock locked while it is withheld.
 *   - shields(chatRef) (MSGR-33.12-DESKTOP): the chat's requirement applies AND this computer CAN block screenshots, so the window's
 *     content protection and white cover (screenshot-window.ts, the renderer's screenshot-lock.js) keep it out of one. The same rule as
 *     the lock (an unreadable record shields: fail closed), the complement on `available()`; Note to Self, an unlisted ref and a
 *     malformed one never shield. While the window's protection could not be applied (`held` false) the chat LOCKS as well
 *     (fail closed) and shields() keeps asking for protection, so the lock lifts once it holds. requires(member) / requiredAmong(list):
 *     the requirement applies (locked or shielded), for the surfaces content protection may not cover (search hits, the list's draft
 *     preview, notification bodies), which stay redacted as for a locked chat.
 *   - Feedback, DIRECT chats only: evaluate(peerAci) compares this computer's lock state of that chat with the last one it SENT
 *     (an absent record counts as unlocked, so only an already-locked chat reports at install) and, when they differ, queues ONE
 *     screenshotLock 1:1 to the peer's devices over messages.ts pinLane() (the outbox lane, never a sentSync, never to own devices,
 *     never in a group), THEN records what it sent: a send that was queued is recorded (at least once), one the lane refused is
 *     retried by the next evaluation. Evaluations run on one queue, so a burst of changes sends one document per real change.
 *     resume() (main.ts: every authenticated reconnect, the first evaluation after link and initial state) evaluates every chat
 *     the state names. The timestamp is past this computer's last one for the chat, so the receiver's newest-wins order holds.
 *   - lockReceived(aci, deviceId, doc): the peer's device `deviceId` reported its lock state; each device keeps its newest (a
 *     strictly newer time replaces, an equal or older one changes nothing). bannerFor(aci) is true while ANY of the peer's devices'
 *     newest report is locked. It writes no history row, notification or unread count.
 */
export interface ScreenshotLockPorts {
  state: ScreenshotState;
  platform(): string;
  /** The chats listed now (chats.ts members()). */
  members(): readonly ChatMember[];
  /** chats.ts listedChat(): one listed chat by its row ref, with no row built; null when it is not listed. */
  listed(chatRef: string): Pick<ListedChat, 'kind' | 'aci' | 'groupId'> | null;
  /** The encrypted history (search.ts), for the message-ref form. */
  history(): Pick<MessageSearch, 'holds'> | null;
  /** messages.ts pinLane(), or null before the message path exists. */
  lane(): Pick<PinLane, 'ready' | 'stamp' | 'queue' | 'blocked'> | null;
  /** MSGR-33.12-DESKTOP: false while the window's content protection could not be applied (screenshot-window.ts failed()); the lock then
   *  applies here too (fail closed). Absent = held. shields() and the peer feedback read the platform alone, so protection is retried. */
  held?(): boolean;
  /** MSGR-16.3-DESKTOP: the MSGR-12.2 decision allows protected rendering on this host (window-protection.ts composeDisplayDecision). REQUIRED here;
   *  at runtime absent, throwing or non-true counts as NOT certified (fail closed), so an API's presence alone never shields a chat. */
  certified(): boolean;
}
export interface ScreenshotLock {
  lockedConversation(member: ChatMember): boolean;
  lockedRef(chatRef: string): boolean;
  lockedMessage(messageRef: string): boolean;
  /** MSGR-33.12-DESKTOP: this chat's requirement applies and this computer can block screenshots (protected, not locked). */
  shields(chatRef: string): boolean;
  /** MSGR-33.12-DESKTOP: the chat's requirement applies (locked OR shielded): the surfaces content protection may not cover redact on it. */
  requires(member: ChatMember): boolean;
  /** The row refs among `list()`'s chats whose requirement applies (locked or shielded); search keeps their hits out. */
  requiredAmong(list: () => readonly ChatMember[]): ReadonlySet<string>;
  /** The locked row refs among `list()`'s chats (one record read); `list` is called only when something can be locked. */
  among(list: () => readonly ChatMember[]): ReadonlySet<string>;
  /** An identity that moves whenever the lock inputs may have moved (a fresh one each call while the record is unreadable). */
  stamp(): unknown;
  evaluate(peerAci: string): Promise<void>;
  resume(): Promise<void>;
  lockReceived(aci: string, deviceId: number, doc: PeerScreenshotLock): Promise<'applied' | 'unchanged'>;
  bannerFor(aci: string): boolean;
  settled(): Promise<void>;
}
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const anyOn = (s: ShotState) => Object.values(s.peers).some((x) => x.on) || Object.values(s.groups).some((x) => x.on);

export function createScreenshotLock(ports: ScreenshotLockPorts): ScreenshotLock {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  // MSGR-16.3-DESKTOP: the OS API's presence (a flag) is not enough: the MSGR-12.2 decision must also allow (observed AND certified), else the chat locks.
  const capable = () => { try { return screenshotProtectionAvailable(ports.platform()) && ports.certified() === true; } catch { return false; } };
  /** This computer can block screenshots AND the window's protection was not refused (a failed apply locks: fail closed). */
  const available = () => { try { return capable() && ports.held?.() !== false; } catch { return false; } };
  /** The record, or null when it cannot be trusted (off-schema). */
  const read = (): ShotState | null => { try { return ports.state.read(); } catch { return null; } };
  const ruleOf = (c: Pick<ListedChat, 'kind' | 'aci' | 'groupId'>, s: ShotState | null): boolean => {
    if (c.kind === 'direct' && c.aci) return s === null || s.peers[c.aci]?.on === true;
    if (c.kind === 'group' && c.groupId) return s === null || s.groups[c.groupId]?.on === true;
    return false;
  };
  const rule = (m: ChatMember, s: ShotState | null): boolean => ruleOf({ kind: m.row.kind, aci: m.aci, groupId: m.groupId }, s);
  const lockedConversation = (m: ChatMember): boolean => !available() && rule(m, read());
  /** Nothing can be locked: protection is available, or the record is readable and no requirement is on. */
  const nothingLocked = (s: ShotState | null) => available() || (s !== null && !anyOn(s));
  const lockedMembers = (): ChatMember[] => { const s = read(); return nothingLocked(s) ? [] : ports.members().filter((m) => rule(m, s)); };
  const peerLocked = (s: ShotState, aci: string) => !capable() && s.peers[aci]?.on === true;
  /** Nothing is required anywhere: the record is readable and no requirement is on. */
  const nothingRequired = (s: ShotState | null) => s !== null && !anyOn(s);
  /** `listed`: the chats listed now, built at most once by the caller (resume() shares one build across every peer). */
  async function send(aci: string, listed: () => readonly ChatMember[]): Promise<void> {
    const s = read();
    if (s === null) return; // an unreadable record is never overwritten, nothing is claimed
    const want = peerLocked(s, aci), sent = s.lockSent[aci], had = sent?.locked ?? false;
    if (want === had) return;
    const lane = ports.lane(), r = lane?.ready() ?? null;
    if (!lane || !r || lane.blocked(r, aci) || !listed().some((m) => m.row.kind === 'direct' && m.aci === aci)) return;
    const timestamp = Math.max(lane.stamp(), (sent?.ts ?? -1) + 1), doc = encodeScreenshotLock(want, timestamp);
    let state: string;
    try { state = await lane.queue(r, { peerAci: aci, timestamp, doc: doc.toString('base64') }); } finally { doc.fill(0); }
    if (state !== 'queued' && state !== 'waiting' && state !== 'held') return; // refused: the next evaluation tries again
    await ports.state.update((x) => ({ ...x, lockSent: { ...x.lockSent, [aci]: { locked: want, ts: timestamp } } }));
  }
  return Object.freeze({
    lockedConversation,
    lockedRef: (chatRef: string) => {
      if (!isRef(chatRef)) return false;
      const s = read();
      if (nothingLocked(s)) return false;
      const c = ports.listed(chatRef);
      return c ? ruleOf(c, s) : false;
    },
    // MSGR-11.271 nit 1: the per-poll lookup cost is a declined nit (screenshot-boundary.ts).
    shields: (chatRef: string) => {
      if (!isRef(chatRef) || !capable()) return false;
      const s = read();
      if (nothingRequired(s)) return false; // no chat lookup
      const c = ports.listed(chatRef);
      return c ? ruleOf(c, s) : false;
    },
    requires: (member: ChatMember) => rule(member, read()),
    requiredAmong: (list: () => readonly ChatMember[]) => {
      const s = read();
      return nothingRequired(s) ? new Set<string>() : new Set(list().filter((m) => rule(m, s)).map((m) => m.row.ref));
    },
    // MSGR-11.269 nit 2, DECLINED (cost kept, fail-open memo refused): (a) no messageRef -> chat index exists (search.ts holds() is per
    // chat; chats.ts listedChat(ref) has no reverse lookup). (b) A memo of the locked set keyed on the record (stamp()) fails OPEN for a
    // chat whose requirement is already on and that is listed LATER (a local start, an accepted request, a synced conversation): its media
    // would be served until the record moved; keying on the chat list too needs a chat-list revision chats.ts does not expose. (c) The
    // cost is already bounded: nothingLocked() skips members() entirely unless a requirement is on AND this computer cannot block
    // screenshots, then it is ONE chat-list build per call plus holds() over search.ts's cached derive. (d) The after-decode re-check
    // (nit 1) adds one call per completed decode, not per poll.
    lockedMessage: (messageRef: string) => {
      if (!isRef(messageRef)) return false;
      const history = ports.history(), locked = lockedMembers();
      return history !== null && locked.some((m) => history.holds(m.row.ref, messageRef));
    },
    among: (list: () => readonly ChatMember[]) => {
      const s = read();
      return nothingLocked(s) ? new Set<string>() : new Set(list().filter((m) => rule(m, s)).map((m) => m.row.ref));
    },
    stamp: () => { try { return ports.state.read(); } catch { return {}; } },
    evaluate: (peerAci: string) => serial(async () => { try { await send(peerAci, () => ports.members()); } catch { /* a failed evaluation is retried by the next one */ } }),
    resume: () => serial(async () => {
      const s = read();
      if (s === null) return;
      let built: readonly ChatMember[] | null = null;
      const listed = () => (built ??= ports.members());
      for (const aci of new Set([...Object.keys(s.peers), ...Object.keys(s.lockSent)])) { try { await send(aci, listed); } catch { /* retried by the next evaluation */ } }
    }),
    lockReceived: async (aci: string, deviceId: number, doc: PeerScreenshotLock) => {
      const device = String(deviceId);
      return (await ports.state.update((s) => {
        const known = s.locks[aci]?.[device];
        if (known && doc.timestamp <= known.ts) return null;
        return { ...s, locks: { ...s.locks, [aci]: { ...s.locks[aci], [device]: { locked: doc.locked, ts: doc.timestamp } } } };
      })) ? 'applied' as const : 'unchanged' as const;
    },
    bannerFor: (aci: string) => { const s = read(); return s !== null && Object.values(s.locks[aci] ?? {}).some((m) => m.locked); },
    settled: async () => { await queue.catch(() => undefined); },
  });
}
