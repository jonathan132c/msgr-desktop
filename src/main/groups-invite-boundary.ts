import type { GroupInvites, LinkAction } from './groups-invite.js';
import type { GroupJoins } from './groups-join.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The invite-link capabilities (MSGR-15.5-DESKTOP), reached only through dispatchCapability() (shapes and bounds in
 * groups-security.ts). A group chat crosses as the chat list's opaque row ref and a pending joiner only as the opaque per-launch
 * memberRef groups.members handed out; answers are display strings and closed words: no aci, groupId, linkId-as-field, key or revision.
 *   - groups.invite {ref} -> {found, manage, enabled, approval, link}: the invite row of the details panel (found false and
 *     everything empty while not listed / not a member / unlinked); `link` is `<origin>/g/<id>` only for an admin whose
 *     computer minted the shown link;
 *   - groups.inviteSet {ref, action create | reset | disable} -> {state saved | forbidden | offline | gone | unavailable};
 *   - groups.inviteApproval {ref, on} / groups.approve {ref, memberRef} / groups.refuse {ref, memberRef} -> {state saved |
 *     unchanged | forbidden | stale | invalid | offline | unavailable}: the stored roster's admin check runs in groups-invite.ts
 *     before any request (a forged call from a member answers forbidden);
 *   - groups.join {link} -> {state joined | pending | expired | full | invalid | offline | unavailable}.
 * A malformed or forged ref / memberRef, a non-group chat or a word off its list refuses whole (`capability refused`); a link that
 * is not this server's invite link is NOT refused whole but answers `invalid` (the user typed it). With no service (unlinked,
 * wiping) everything answers unavailable / not found.
 */
type Channels = 'groups.invite' | 'groups.inviteSet' | 'groups.inviteApproval' | 'groups.approve' | 'groups.refuse' | 'groups.join';
const none = Object.freeze({ schemaVersion: 1, found: false, manage: false, enabled: false, approval: false, link: '' });

export function groupInviteBoundary(invites: () => GroupInvites | null, joins: () => GroupJoins | null): CapabilityHandlersFor<Channels> {
  const answer = async <T>(service: T | null, work: (s: T) => Promise<string>) => ({ schemaVersion: 1, state: service ? await work(service) : 'unavailable' });
  return Object.freeze({
    'groups.invite': ({ ref }: { ref: string }) => { const i = invites(); return i ? { schemaVersion: 1, ...i.status(ref) } : none; },
    'groups.inviteSet': ({ ref, action }: { ref: string; action: string }) => answer(invites(), (i) => i.setLink(ref, action as LinkAction)),
    'groups.inviteApproval': ({ ref, on }: { ref: string; on: boolean }) => answer(invites(), (i) => i.setApproval(ref, on)),
    'groups.approve': ({ ref, memberRef }: { ref: string; memberRef: string }) => answer(invites(), (i) => i.approve(ref, memberRef)),
    'groups.refuse': ({ ref, memberRef }: { ref: string; memberRef: string }) => answer(invites(), (i) => i.refuse(ref, memberRef)),
    'groups.join': ({ link }: { link: string }) => answer(joins(), (j) => j.join(link)),
  });
}
