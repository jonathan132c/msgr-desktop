import type { ChatMember } from './chats.js';
import { isLowerUuid } from './sync-codec.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * The contact profile's one main-process read (MSGR-18.3-DESKTOP): the Username row of a DIRECT chat's peer, named only by
 * the chat list's opaque row ref. The ref is re-derived HERE against the chats listed NOW (chats.ts members(): a direct row
 * with its peer's aci); a malformed ref, a group, Note to Self, a chat no longer listed or an unlinked / closed store refuses
 * the whole call (throws), so nothing is read about anyone else. The username is the phone-synced contact's ('' when the
 * phone shared none); an off-schema synced state refuses. Everything else the panel shows already has a channel of its own
 * (the displayed and decrypted profile name: profiles.view; the timer: chats.timer; blocking: chats.blockStatus; the safety
 * number: safety.status), so this answers nothing more. No aci, conversation id, number hash or key is returned. Nothing logs.
 */
export interface ContactProfilePorts {
  store(): Pick<SyncStore, 'get'> | null;
  linked(): boolean;
  /** chats.ts members(): the listed rows with their peer (main process only). */
  members(): readonly ChatMember[];
}
export type ContactView = Readonly<{ username: string }>;
export interface ContactProfile {
  profile(ref: string): ContactView;
}

const refused = () => new Error('contact profile refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

export function createContactProfile(ports: ContactProfilePorts): ContactProfile {
  const linked = () => { try { return ports.linked(); } catch { return false; } };
  return Object.freeze({
    profile: (ref: string) => {
      if (!isRef(ref) || !linked()) throw refused();
      const store = ports.store();
      if (!store) throw refused();
      const member = ports.members().find((m) => m.row.ref === ref);
      if (!member || member.row.kind !== 'direct' || !isLowerUuid(member.aci)) throw refused();
      const applied = readApplied(store);
      const username = applied?.contacts.find((c) => c.aci === member.aci)?.username ?? '';
      return Object.freeze({ username });
    },
  });
}
