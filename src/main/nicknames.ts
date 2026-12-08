import { graphemeCount, maxNicknameGraphemes, validNickname, type NicknameSync } from './account-sync-codec.js';
import { nicknameOf, storedNickname } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import type { ChatMember } from './chats.js';
import { displayName } from './profile.js';
import { isLowerUuid } from './sync-codec.js';
import { linkedStateRecordId, readApplied, syncNamespace, type AppliedState, type SyncStore } from './sync.js';

/**
 * Private nicknames for contacts (MSGR-18.6-DESKTOP), main process only. A nickname is this account's own name for a DIRECT
 * contact; only this account sees it, on all of its linked devices, and the contact is never told.
 *   - Stored in the existing encrypted account state (profile/account-state, account-sync-reducers.ts nickname:<peerAci> =
 *     [timestamp of the last change, nickname], '' once removed): no record or migration of its own.
 *   - set(ref, text) re-derives the opaque row ref NOW against chats.ts members() (a DIRECT chat only; a group / Note to Self or
 *     a malformed ref refuses whole), trims leading / trailing whitespace and admits '' (remove) or 1..32 user-perceived
 *     characters (grapheme clusters, the codec's validNickname); then ONE msgr-nickname-sync-v1 nicknameSync at
 *     max(now, stored + 1) through account-sync.ts emit(): applied locally FIRST (the reducer), then sealed as one own-aci `sync`
 *     outbox entry to this account's OTHER devices (offline: retained, sent on the next connect). Nothing is ever addressed to
 *     the peer and nothing leaves in plaintext. The same value again sends and writes nothing ('unchanged'); serialized.
 *   - status(ref) is what the contact profile shows: the nickname ('' none), the name it replaces (the decrypted profile name,
 *     else the known username, else the synced title, else Unknown; never an aci or number) and the displayed name. The applied
 *     snapshot is decoded once per committed record (appliedOf); the ref is still re-derived against members() on every call,
 *     since that live listing is the call's authorization (a keyed chats.ts lookup would change another module's port: declined).
 * The optional `log` receives closed event names only, never the nickname or anything naming the contact (AC6).
 */
export const nicknameEvents = Object.freeze(['nickname.saved', 'nickname.removed', 'nickname.unchanged', 'nickname.refused', 'nickname.unavailable'] as const);
export type NicknameEvent = (typeof nicknameEvents)[number];
export type NicknameState = 'saved' | 'removed' | 'unchanged' | 'refused' | 'unavailable';
export type NicknameView = Readonly<{ found: boolean; nickname: string; original: string; shown: string }>;
export interface NicknamePorts {
  store(): Pick<SyncStore, 'get' | 'recordToken'> | null;
  linked(): boolean;
  /** chats.ts members(): the listed chats with their peer (main process only). */
  members(): readonly ChatMember[];
  /** The contact's decrypted profile name (profile.ts name()), or undefined. */
  profileName(aci: string): string | undefined;
  /** account-sync.ts emit(): local apply first, then one sealed own-device send. Its ONLY account-state port. */
  emit(event: () => NicknameSync | null): Promise<EmitResult>;
  now(): number;
  log?(event: NicknameEvent): void;
}
export interface Nicknames {
  status(ref: string): NicknameView;
  set(ref: string, text: string): Promise<NicknameState>;
  settled(): Promise<void>;
}

const refused = () => new Error('nickname refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const none: NicknameView = Object.freeze({ found: false, nickname: '', original: '', shown: '' });
/**
 * The applied snapshot, decoded once per committed linked-state record (the store's record token; username.ts appliedUsername's
 * pattern), so the profile's and safety's 3 s nicknames.status polls do not re-validate it on every call. Without a token: read fresh.
 */
type AppliedReader = Pick<SyncStore, 'get' | 'recordToken'>;
const appliedSnapshots = new WeakMap<object, Readonly<{ token: symbol; applied: AppliedState | null }>>();
function appliedOf(store: AppliedReader): AppliedState | null {
  const token = store.recordToken?.(syncNamespace, linkedStateRecordId), cached = appliedSnapshots.get(store);
  if (token !== undefined && cached?.token === token) return cached.applied;
  appliedSnapshots.delete(store);
  const applied = readApplied(store);
  if (token !== undefined) appliedSnapshots.set(store, { token, applied });
  return applied;
}
/** The text a user typed as the nickname it saves: trimmed, then '' (remove) or 1..32 grapheme clusters; null when refused. */
export function nicknameInput(text: unknown): string | null {
  if (typeof text !== 'string' || text.length > 4096) return null;
  const trimmed = text.trim();
  return validNickname(trimmed) && graphemeCount(trimmed) <= maxNicknameGraphemes ? trimmed : null;
}

export function createNicknames(ports: NicknamePorts): Nicknames {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const say = (event: NicknameEvent) => { try { ports.log?.(event); } catch { /* a failing logger never changes the outcome */ } };
  const store = () => { try { return ports.linked() ? ports.store() : null; } catch { return null; } };
  /** The listed DIRECT chat under `ref` NOW (its peer and synced title), null when not listed; throws for a group / Note to Self. */
  const peerOf = (ref: string): ChatMember | null => {
    let member: ChatMember | undefined;
    try { member = ports.members().find((m) => m.row.ref === ref); } catch { return null; }
    if (!member) return null;
    if (member.row.kind !== 'direct' || !isLowerUuid(member.aci)) throw refused();
    return member;
  };
  return Object.freeze({
    status(ref: string): NicknameView {
      if (!isRef(ref)) throw refused();
      const s = store();
      let member: ChatMember | null = null;
      try { member = s ? peerOf(ref) : null; } catch { member = null; }
      if (!s || !member?.aci) return none;
      const aci = member.aci;
      try {
        const nickname = nicknameOf(s, aci);
        const applied = appliedOf(s), contact = applied?.contacts.find((c) => c.aci === aci);
        let profile: string | undefined;
        try { profile = ports.profileName(aci); } catch { profile = undefined; }
        // The name the nickname replaces: never the row title while a nickname is set (that title IS the nickname), but the synced
        // direct conversation's own title (a locally started chat has none: its row title is the username, already above).
        const synced = applied?.conversations.find((c) => c.kind === 'direct' && c.recipientAci === aci)?.title;
        const original = displayName(profile, contact?.username, synced || (nickname ? undefined : member.row.title));
        return Object.freeze({ found: true, nickname, original, shown: nickname || original });
      } catch { return none; }
    },
    set: (ref: string, text: string) => serial(async (): Promise<NicknameState> => {
      if (!isRef(ref)) throw refused();
      const nickname = nicknameInput(text);
      if (nickname === null) { say('nickname.refused'); return 'refused'; }
      const s = store();
      const member = s ? peerOf(ref) : null;
      if (!s || !member?.aci) { say('nickname.unavailable'); return 'unavailable'; }
      const aci = member.aci;
      // Built on the account-sync lane: the stamp is past the stored change, and the same value again is no change at all.
      let emitted: EmitResult;
      try {
        emitted = await ports.emit(() => {
          const stored = storedNickname(s, aci);
          if ((stored?.[1] ?? '') === nickname) return null;
          return { v: 1, kind: 'nicknameSync', timestamp: Math.max(ports.now(), (stored?.[0] ?? -1) + 1), peerAci: aci, nickname };
        });
      } catch { emitted = 'unlinked'; } // a stopped lane: nothing applied here, nothing sent
      const state: NicknameState = emitted === 'unchanged' ? 'unchanged' : emitted === 'refused' ? 'refused'
        : emitted === 'sent' || emitted === 'unsent' ? (nickname === '' ? 'removed' : 'saved') : 'unavailable';
      say(`nickname.${state}`);
      return state;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
