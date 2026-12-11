import type { Chats } from './chats.js';
import { encodeApprovalPatchBody, encodeGroupKeyDocument, encodeMembersPatchBody } from './groups-codec.js';
import { maxJournalEntries, readApprovals, readInviteRecord, writeApprovals, writeInviteRecord, type ApproveEntry } from './groups-invite-records.js';
import type { GroupsClient } from './groups-ports.js';
import type { MemberAction, MemberKit } from './groups-members.js';
import type { PinLane } from './pins.js';
import { pad } from './sync-codec.js';
import { readApplied } from './sync.js';

/**
 * The admin half of invite links (MSGR-15.5-DESKTOP), main process only, built on groups-members.ts's `kit` (ONE queue, ONE
 * stored-roster admin check, ONE PATCH / apply / re-GET path). The rules are msgr-server's (group-store.ts: minting replaces the
 * link, inviteLinkApproval and approving a pending join need admin, a pending caller may only remove itself) and msgr-ios's
 * (GroupManager+Support.setInviteLink, GroupManager.update).
 *   - status(ref) -> {found, manage, enabled, approval, link}: from the STORED group and this computer's link record only; `link`
 *     is `<origin>/g/<linkId>` only for an admin whose record holds an id (the server never returns an id again, so only the
 *     minting computer can show one: a named gap).
 *   - setLink(ref, create | reset | disable): THE privileged check first: a non-admin answers `forbidden` with ZERO requests,
 *     whatever the renderer sent. create / reset mint once and store the id; disable mints a replacement and DISCARDS its id (the
 *     server has no revoke route, msgr-ios does the same), so the old link answers 404 while the replacement stays live and
 *     unknown to anyone (a named gap, never "revoked"). The record is read BEFORE the mint (off-schema = `unavailable`, nothing
 *     minted); the relay's own 403 changes nothing; no answer is `offline`; the handler's 404 is `gone` (the wipe observer ran).
 *   - setApproval(ref, on): admin check first, `unchanged` with no request when already so, then PATCH {revision, inviteLinkApproval}.
 *   - approve(ref, memberRef) / refuse(ref, memberRef): admin check first; the target must be a `pending` row of the STORED roster
 *     (an active one answers `unchanged` / `invalid` with no request; a ref matching nobody refuses whole). approve PATCHes the full
 *     roster with that row pending -> member; after the 200 it is applied, ONE sealed approval journal is written BEFORE the
 *     hand-off, then ONE groupKey document goes 1:1 through messages.ts pinLane() (the same durable seal as groups.ts handOff) and
 *     the journal is dropped; a down lane keeps the journal and resume() (every authenticated reconnect) hands the key over once.
 *     A 409 re-GETs once and answers `stale` with NO key sent; refuse PATCHes the roster minus that row and sends no key. With
 *     maxJournalEntries hand-offs already owed, approve answers `unavailable` before the PATCH (nothing written).
 * Off-schema records fail closed and are never overwritten; group keys are zeroed after use. Nothing logs.
 * Residual (named in the contract): a crash after the PATCH's 200 and before the journal write loses the hand-off, and the row is
 * then an active member, so the admin cannot approve it again.
 */
export type LinkAction = 'create' | 'reset' | 'disable';
export type LinkState = 'saved' | 'forbidden' | 'offline' | 'gone' | 'unavailable';
export type InviteStatus = Readonly<{ found: boolean; manage: boolean; enabled: boolean; approval: boolean; link: string }>;

export interface GroupInvitePorts {
  chats(): Pick<Chats, 'listedChat'>;
  /** The MSGR-6.1 relay client (groups-ports.ts); null when unconfigured (nothing leaves: `offline`). */
  client(): GroupsClient | null;
  /** messages.ts pinLane(): the 1:1 seal-and-queue lane the groupKey hand-off rides; null while the message path is down. */
  lane(): Pick<PinLane, 'ready' | 'stamp' | 'queue'> | null;
  /** The validated server origin a link names; '' when unconfigured (no link is shown). */
  origin: string;
}

const refused = () => new Error('group refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
export const linkActions: readonly LinkAction[] = Object.freeze(['create', 'reset', 'disable']);
export const inviteLinkOf = (origin: string, linkId: string) => `${origin}/g/${linkId}`;

export function createGroupInvites(kit: MemberKit, ports: GroupInvitePorts) {
  const none: InviteStatus = Object.freeze({ found: false, manage: false, enabled: false, approval: false, link: '' });
  /** The key the lane takes for one owed hand-off: only to a roster row that is still an ACTIVE member of the stored group. */
  async function handOff(r: { store: Parameters<typeof readApplied>[0] }, e: ApproveEntry): Promise<boolean> {
    const lane = ports.lane(), laneReady = lane?.ready() ?? null;
    if (!lane || !laneReady) return false;
    const group = readApplied(r.store)?.groups.find((g) => g.groupId === e.groupId);
    if (!group || !group.members.some((m) => m.aci === e.aci && m.role !== 'pending')) return true; // wiped, removed or never admitted: nothing to hand over
    const key = Buffer.from(group.key, 'base64'), doc = pad(encodeGroupKeyDocument(e.groupId, key, e.revision));
    try { await lane.queue(laneReady, { peerAci: e.aci, timestamp: lane.stamp(), doc: doc.toString('base64') }, true); return true; } catch { return false; } finally { key.fill(0); doc.fill(0); }
  }
  /** The target pending row of the STORED roster, or the word to answer (throws, refused whole, for a ref matching nobody). */
  const pendingTarget = (group: Parameters<MemberKit['target']>[0], ref: string, unchanged: MemberAction) => {
    const m = kit.target(group, ref);
    return m.role === 'pending' ? m : unchanged;
  };

  return Object.freeze({
    /** The details panel's invite row (no network, no record write); throws only for a malformed ref or a non-group chat. */
    status(ref: string): InviteStatus {
      if (!isRef(ref)) throw refused();
      const r = kit.ready();
      if (!r) return none;
      const listed = ports.chats().listedChat(ref);
      if (!listed) return none;
      if (listed.kind !== 'group' || !listed.groupId) throw refused();
      const group = listed.group;
      if (!group || !group.members.some((m) => m.aci === r.aci)) return none;
      const manage = kit.isAdmin(group, r.aci);
      let linkId: string | null | undefined;
      try { linkId = manage ? readInviteRecord(r.store, group.groupId) : undefined; } catch { linkId = undefined; }
      return Object.freeze({ found: true, manage, enabled: typeof linkId === 'string', approval: group.inviteLinkApproval,
        link: typeof linkId === 'string' && ports.origin ? inviteLinkOf(ports.origin, linkId) : '' });
    },
    /** Creates, resets or disables the group's invite link (admins only; see the header). */
    setLink(ref: string, action: LinkAction): Promise<LinkState> {
      if (!isRef(ref) || !linkActions.includes(action)) throw refused();
      return kit.act(ref, async (r, { group }): Promise<LinkState> => {
        if (!kit.isAdmin(group, r.aci)) return 'forbidden'; // THE privileged check: the stored roster, before any request
        readInviteRecord(r.store, group.groupId); // off-schema: throws, nothing minted
        const client = ports.client();
        if (!client) return 'offline';
        const answer = await client.mintInvite(group.groupId);
        if (answer.state === 'minted') { await writeInviteRecord(r.store, group.groupId, action === 'disable' ? null : answer.linkId); return 'saved'; }
        return answer.state === 'missing' ? 'gone' : answer.state;
      });
    },
    /** Turns admin approval of link joins on or off (admins only). */
    setApproval(ref: string, on: boolean): Promise<MemberAction> {
      if (!isRef(ref) || typeof on !== 'boolean') throw refused();
      return kit.act(ref, async (r, { group }) => {
        if (!kit.isAdmin(group, r.aci)) return 'forbidden';
        if (group.inviteLinkApproval === on) return 'unchanged';
        return (await kit.patchAt(r, group, encodeApprovalPatchBody(group.revision, on), (g) => ({ ...g, inviteLinkApproval: on }))).state;
      });
    },
    /** Admits the pending joiner under `memberRef` and hands it the group key (admins only). */
    approve(ref: string, memberRef: string): Promise<MemberAction> {
      if (!isRef(ref) || !isRef(memberRef)) throw refused();
      return kit.act(ref, async (r, { group }): Promise<MemberAction> => {
        if (!kit.isAdmin(group, r.aci)) return 'forbidden';
        const m = pendingTarget(group, memberRef, 'unchanged');
        if (typeof m === 'string') return m;
        const owed = readApprovals(r.store); // off-schema: throws before the PATCH
        // A full journal (its reader refuses more than maxJournalEntries) refuses BEFORE the PATCH, so nothing is admitted without its owed key.
        if (owed.length >= maxJournalEntries && !owed.some((e) => e.groupId === group.groupId && e.aci === m.aci)) return 'unavailable';
        const members = group.members.map((x) => (x.aci === m.aci ? { aci: x.aci, role: 'member' as const } : x));
        const done = await kit.patchAt(r, group, encodeMembersPatchBody(group.revision, members), (g) => ({ ...g, members }));
        if (done.state !== 'saved' || done.revision === undefined) return done.state;
        const entry: ApproveEntry = Object.freeze({ groupId: group.groupId, aci: m.aci, revision: done.revision });
        await writeApprovals(r.store, [...owed.filter((e) => !(e.groupId === entry.groupId && e.aci === entry.aci)), entry]); // BEFORE the hand-off
        if (await handOff(r, entry)) await writeApprovals(r.store, readApprovals(r.store).filter((e) => !(e.groupId === entry.groupId && e.aci === entry.aci)));
        return 'saved';
      });
    },
    /** Drops the pending joiner under `memberRef` from the roster; no key is sent (admins only). */
    refuse(ref: string, memberRef: string): Promise<MemberAction> {
      if (!isRef(ref) || !isRef(memberRef)) throw refused();
      return kit.act(ref, async (r, { group }): Promise<MemberAction> => {
        if (!kit.isAdmin(group, r.aci)) return 'forbidden';
        const m = pendingTarget(group, memberRef, 'invalid');
        if (typeof m === 'string') return m;
        const members = group.members.filter((x) => x.aci !== m.aci);
        return (await kit.patchAt(r, group, encodeMembersPatchBody(group.revision, members), (g) => ({ ...g, members }))).state;
      });
    },
    /** Finishes the journalled hand-offs (every authenticated reconnect); the count handed over, null when nothing could run. */
    resume(): Promise<number | null> {
      return kit.serial(async () => {
        const r = kit.ready();
        if (!r) return null;
        const owed = readApprovals(r.store);
        const done: ApproveEntry[] = [];
        for (const e of owed) if (await handOff(r, e)) done.push(e);
        if (done.length > 0) await writeApprovals(r.store, readApprovals(r.store).filter((e) => !done.some((d) => d.groupId === e.groupId && d.aci === e.aci)));
        return done.length;
      }).catch(() => null);
    },
  });
}
export type GroupInvites = ReturnType<typeof createGroupInvites>;
