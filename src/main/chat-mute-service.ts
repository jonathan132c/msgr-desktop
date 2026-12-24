import type { MuteSync } from './account-sync-codec.js';
import { readAccountState } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import { pinTarget } from './chat-actions.js';
import { decodeMute, effectiveNotify, muteKey, mutedAt, mutePresets, type MuteKind, type MutePref, type MuteRequestPreset, type NotifyLevel } from './chat-mute.js';
import type { ChatMember, Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';

/**
 * The chat mute service (MSGR-16.7-DESKTOP), main process only; nothing here logs. The renderer names a chat ONLY by the chat list's opaque
 * row ref; every call re-derives it HERE against the rows listed NOW (chats.ts listedMember(), the one row members() would find), so a ref the list no longer shows does nothing and
 * a message REQUEST (never listed in members()) has no preference at all. The time is ALWAYS main's own clock (`now`): the renderer supplies a
 * preset name, never a time or a duration.
 *   - notify(member): what the chat does with an incoming message right now (chat-mute.ts effectiveNotify over the converged account-state
 *     key mute:<scope>:<target>), read at ALERT time and per chat-list poll, never by a timer. A closed store or an unreadable account state
 *     / value reads `muted` (a doubt fails toward no alert).
 *   - status(ref): the converged preference as the Notifications row shows it. An EXPIRED timed mute reads `off` (restored), and the stored
 *     mentionsOnly stays.
 *   - set(ref, preset, mentionsOnly): ONE muteSync {…, timestamp: max(now, stored + 1)} through account-sync.ts emit (applied locally first,
 *     then ONE sealed own-device send, retained offline); until = now + the preset's duration, computed here. The same effective value again
 *     answers `unchanged` and sends nothing; mentionsOnly for anything but a group is `unsupported` and writes nothing.
 * Writes are serialized.
 */
export interface ChatMuteStatus { readonly kind: MuteKind; readonly state: MutePref['state']; readonly mentionsOnly: boolean; readonly mentionsAllowed: boolean;
  readonly settable: boolean; readonly level: NotifyLevel; /** The end of an ACTIVE timed mute (ms), else 0: main-only, for the row's label; never crosses IPC as a number. */ readonly until: number }
export type ChatMuteResult = 'applied' | 'unchanged' | 'unsupported' | 'unavailable';
export interface ChatMutePorts {
  /** The open device store, or null (closed, wiping). */
  store(): Pick<DeviceStore, 'get' | 'put'> | null;
  linked(): boolean;
  /** This account's aci (Note to Self's target), or null. */
  ownAci(): string | null;
  /** chats.ts listedMember: the ONE listed row a ref names, built alone (no other row titled, nothing sorted). */
  chats(): Pick<Chats, 'listedMember'>;
  /** account-sync.ts emit(): local apply first, then one sealed own-device send. */
  emit(event: MuteSync): Promise<EmitResult>;
  now(): number;
}
export interface ChatMute {
  notify(member: ChatMember): NotifyLevel;
  status(ref: string): ChatMuteStatus | null;
  set(ref: string, preset: MuteRequestPreset, mentionsOnly: boolean): Promise<ChatMuteResult>;
  settled(): Promise<void>;
}

const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const kindOf = (m: ChatMember): MuteKind => (m.row.kind === 'group' ? 'group' : m.row.kind === 'noteToSelf' ? 'noteToSelf' : 'direct');

export function createChatMute(ports: ChatMutePorts): ChatMute {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const linked = () => { try { return ports.linked(); } catch { return false; } };
  const listed = (ref: unknown): ChatMember | undefined => { if (!isRef(ref)) return undefined; try { return ports.chats().listedMember(ref) ?? undefined; } catch { return undefined; } };
  /** The stored preference of `member`: null = never set (or the chat has no identity), 'unreadable' = the account state or the value could not be read. */
  function prefOf(store: Pick<DeviceStore, 'get'>, member: ChatMember): { pref: MutePref | null | 'unreadable'; stored: number } {
    const id = pinTarget(member, ports.ownAci());
    if (!id) return { pref: null, stored: -1 };
    try {
      const v = readAccountState(store).versions[muteKey(id.scope, id.target)];
      if (!v) return { pref: null, stored: -1 };
      return { pref: decodeMute(v[1]) ?? 'unreadable', stored: v[0] };
    } catch { return { pref: 'unreadable', stored: -1 }; }
  }
  const notify = (member: ChatMember): NotifyLevel => {
    try {
      const store = ports.store();
      if (!store || !linked()) return 'muted';
      return effectiveNotify(prefOf(store, member).pref, kindOf(member), ports.now());
    } catch { return 'muted'; }
  };
  return Object.freeze({
    notify,
    status: (ref: string): ChatMuteStatus | null => {
      const m = listed(ref), store = ports.store();
      if (!m || !store) return null;
      const kind = kindOf(m), { pref } = prefOf(store, m), now = ports.now(), id = pinTarget(m, ports.ownAci());
      const level = effectiveNotify(pref, kind, now);
      if (pref === 'unreadable') return { kind, state: 'always', mentionsOnly: false, mentionsAllowed: kind === 'group', settable: id !== null && linked(), level, until: 0 };
      const held = pref !== null && mutedAt(pref, now);
      return { kind, state: held ? pref.state : 'off', mentionsOnly: pref?.mentionsOnly === true && kind === 'group', mentionsAllowed: kind === 'group', settable: id !== null && linked(), level,
        until: held && pref.state === 'timed' ? pref.until : 0 };
    },
    set: (ref: string, preset: MuteRequestPreset, mentionsOnly: boolean) => serial(async (): Promise<ChatMuteResult> => {
      const m = listed(ref), store = linked() ? ports.store() : null;
      if (!m || !store) return 'unavailable';
      const id = pinTarget(m, ports.ownAci()), kind = kindOf(m);
      if (!id || (mentionsOnly && kind !== 'group')) return 'unsupported';
      const now = ports.now();
      let stored = -1, existing: MutePref | null = null;
      try {
        const v = readAccountState(store).versions[muteKey(id.scope, id.target)];
        if (v) { stored = v[0]; existing = decodeMute(v[1]); }
      } catch { return 'unavailable'; }
      const base: MutePref = existing ?? { state: 'off', until: 0, mentionsOnly: false };
      // `keep` changes only mentionsOnly: an ACTIVE mute keeps its state and end, anything else stays off.
      const kept = preset === 'keep' && existing !== null && mutedAt(existing, now) ? existing : null;
      const next: MutePref = preset === 'keep' ? { state: kept?.state ?? 'off', until: kept?.until ?? 0, mentionsOnly }
        : preset === 'off' ? { state: 'off', until: 0, mentionsOnly } : preset === 'always' ? { state: 'always', until: 0, mentionsOnly }
          : { state: 'timed', until: now + (mutePresets as Record<string, number>)[preset]!, mentionsOnly };
      // The same effective value again sends nothing (a timed preset is a NEW end, so it is never "the same" unless kept).
      const sameMute = next.state === 'timed' ? kept !== null : next.state === 'always' ? base.state === 'always' : !mutedAt(base, now);
      const unchanged = (existing !== null || stored < 0) && base.mentionsOnly === next.mentionsOnly && sameMute;
      if (unchanged) return 'unchanged';
      let outcome: EmitResult;
      try { outcome = await ports.emit({ v: 1, kind: 'muteSync', timestamp: Math.max(now, stored + 1), scope: id.scope, target: id.target, state: next.state, until: next.until, mentionsOnly: next.mentionsOnly }); } catch { return 'unavailable'; }
      if (outcome === 'refused' || outcome === 'unlinked') return 'unavailable';
      return outcome === 'unchanged' ? 'unchanged' : 'applied';
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
