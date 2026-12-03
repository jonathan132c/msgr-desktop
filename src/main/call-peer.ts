import { accountNamespace, accountStateRecordId, readAccountState } from './account-sync-reducers.js';
import type { Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';
import type { MediaThumb } from './media-decoder.js';
import type { MediaProtection } from './media-protection.js';
import { blockDecides } from './messages-policy.js';
import { displayName, phoneLabels, type Profiles } from './profile.js';
import { linkedStateRecordId, readApplied, syncNamespace } from './sync.js';

/**
 * Who the call is with (MSGR-15.9-DESKTOP), main process only, so the renderer never handles an account id:
 *   - resolve(ref): the chat list's opaque row ref of a listed, unblocked DIRECT chat -> its peer (call.place's only input);
 *     anything else (a group, Note to Self, a request, a blocked or unknown ref) is null and places nothing;
 *   - identity(aci): the MSGR-15.18-DESKTOP display fallback, exactly profile-boundary.ts's rule for a person: the decrypted
 *     profile name (profile.ts display()), then the synced username, then the contact name the phone synced (phoneLabels),
 *     `Unknown` only when none exists; and the decrypted profile picture (profile.ts's sanitized, isolated-worker thumbnail)
 *     when one is shared. Fails closed (null) on an unreadable store;
 *   - revision(aci): moves whenever what identity() answers could change (the peer, the profile resolver's revision, the
 *     applied snapshot, the account state, the media protection), so call.js re-asks call.peer only then.
 * Nothing here logs, and no aci, key or URL leaves this module except through the call session.
 */
type Store = Pick<DeviceStore, 'get'> & Partial<Pick<DeviceStore, 'recordToken'>>;
export type CallPeerIdentity = Readonly<{ name: string; avatar: MediaThumb | null }>;
export interface CallPeerPorts {
  store(): Store | null;
  profiles(): Pick<Profiles, 'display' | 'revision'>;
  chats(): Pick<Chats, 'members'>;
  protection: Pick<MediaProtection, 'revealAllowed' | 'revision'>;
}
export interface CallPeers {
  resolve(ref: string): string | null;
  identity(aci: string): CallPeerIdentity | null;
  revision(aci: string): number;
  revealAllowed(): boolean;
}

export function callPeers(ports: CallPeerPorts): CallPeers {
  let revision = 0, signature: readonly unknown[] = [];
  const blocked = (store: Store, aci: string) => blockDecides(readAccountState(store).versions, readApplied(store)?.conversations ?? [], aci);
  return Object.freeze({
    resolve(ref: string): string | null {
      try {
        const store = ports.store();
        const member = store ? ports.chats().members().find((m) => m.row.ref === ref) : undefined;
        if (!store || !member || member.row.kind !== 'direct' || member.groupId !== null || !member.aci || blocked(store, member.aci)) return null;
        return member.aci;
      } catch { return null; }
    },
    identity(aci: string): CallPeerIdentity | null {
      try {
        const store = ports.store();
        if (!store || aci === '') return null;
        const state = readApplied(store);
        const profile = ports.profiles().display(aci);
        const username = state?.contacts.find((c) => c.aci === aci)?.username;
        const contact = phoneLabels(state?.conversations ?? []).get(aci);
        return Object.freeze({ name: displayName(profile?.name, username, contact), avatar: profile?.avatar ?? null });
      } catch { return null; }
    },
    revision(aci: string): number {
      const store = ports.store();
      const next = [aci, store, ports.profiles().revision(), store?.recordToken?.(syncNamespace, linkedStateRecordId),
        store?.recordToken?.(accountNamespace, accountStateRecordId), ports.protection.revision()];
      if (next.length !== signature.length || next.some((v, i) => v !== signature[i])) { signature = next; revision++; }
      return revision;
    },
    // Delegates to the ONE media-protection.ts policy (test/media-protection.test.mjs: nothing else computes it).
    revealAllowed(): boolean { return ports.protection.revealAllowed(); },
  });
}
