import { accountNamespace, accountStateRecordId, readAccountState } from './account-sync-reducers.js';
import { activityRecordId, chatsNamespace, removedRecordId, startedRecordId, type Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';
import type { MediaProtection } from './media-protection.js';
import { blockDecides } from './messages-policy.js';
import { displayName, type Profiles } from './profile.js';
import type { CapabilityHandlersFor } from './security.js';
import { linkedStateRecordId, readApplied, syncNamespace, type SyncStore } from './sync.js';

/**
 * The profile capability (MSGR-15.18-DESKTOP), reached only through dispatchCapability(). It names chats only by the chat list's
 * opaque row ref (an unblocked listed chat or message request, re-derived here against what is listed NOW) and a group's members
 * only by their position in the synced roster; it never returns or accepts an aci, conversation id, key or URL.
 *   - profiles.view {ref, index} -> {found, name, about, members, state, width, height, rgba, revision}: index -1 is the chat
 *     itself (a direct chat's or request's person; Note to Self is this account's own profile; a group has no person picture
 *     and answers its active member count in `members`), index 0..members-1 a group's active member (this account left out,
 *     the synced roster's order). `name` is THE fallback (profile.ts displayName: the profile name, then username, then the
 *     synced conversation label; '' only when none exists), `about` the decrypted profile about. The picture is the decrypted, worker-decoded
 *     avatar as raw RGBA (standard base64; painted with putImageData, so no image URL exists and the CSP is unchanged):
 *     media-protection.ts revealAllowed() is consulted FIRST, after only the request's shape; while the window is hidden, the
 *     screen locked or the computer unlinked `state` is `protected` with width 0, height 0, rgba '' (no pixel crosses); else
 *     `ready` with the picture or `none`. `revision` is profile.ts revision() (moves only on a decrypted change) plus a counter
 *     moving on a synced snapshot / account state write (roster, names, blocks); chat activity alone moves neither.
 * A malformed ref or an index outside -1..maxListedMembers-1 refuses the whole call; an unlisted ref is found: false.
 * Cost: one renderer pass asks once per listed row (up to 500) and a group's details once per member (up to 1000), so the
 * listing (chats members() + pending(), the synced snapshot) is derived ONCE per pass into ref / aci / groupId maps and each
 * call is a constant-time lookup. The derived pass is reused for at most passMs on the monotonic clock and is dropped at once
 * when the profile revision, listing record versions, the profile service, the chat list or the store instance changes; a ref it does not list derives
 * afresh before answering found: false, so a newly listed chat is never missed. Store adapters without versions are read-through;
 * deleting/blocking a chat or changing a synced roster invalidates the pass before the next answer, even within passMs.
 */
export const maxListedMembers = 1000, passMs = 250;
const isRef = (v: string) => /^[0-9a-f]{32}$/.test(v);
const refused = () => new Error('profile refused');
type Target = { aci: string | null; name: string; members: number };
type Listed = { kind: string; aci: string | null; title: string; groupId: string | null };
type Applied = ReturnType<typeof readApplied>;
type ProfileStore = Pick<SyncStore, 'get'> & Partial<Pick<DeviceStore, 'version'>>;
type Pass = { at: number; revision: number; stamp: string | null; profiles: Profiles; chats: Chats; store: unknown; own: string | null; applied: Applied;
  byRef: Map<string, Listed>; blocked: Set<string>; directTitle: Map<string, string>; usernames: Map<string, string | null>; rosters: Map<string, readonly string[]> };

export function profileBoundary(profiles: () => Profiles, chats: () => Chats, store: () => ProfileStore | null,
  protection: () => Pick<MediaProtection, 'revealAllowed'>, clock: () => number = () => performance.now()): CapabilityHandlersFor<'profiles.view'> {
  const empty = (found: boolean, state: string, t: Target | null, about = '') => ({ schemaVersion: 1, found, name: t?.name ?? '', about, members: t?.members ?? 0,
    state, width: 0, height: 0, rgba: '', revision: revision() });
  let pass: Pass | null = null;
  const currentStore = () => { try { return store(); } catch { return null; } };
  // An answer's `revision`: profile.ts revision() plus a counter that moves whenever the roster / name / block inputs change (the
  // synced snapshot's and account state's record versions, the store or the profile service), never for chat activity alone, so
  // the renderer may skip re-asking unchanged members and rows. An unversioned store moves it on every answer.
  let inputs = 0, inputsKey: { profiles: Profiles; store: unknown; stamp: string } | null = null;
  const revision = (): number => {
    const p = profiles(), s = currentStore();
    let stamp: string | null = null;
    try { stamp = s?.version ? `${s.version(syncNamespace, linkedStateRecordId)}:${s.version(accountNamespace, accountStateRecordId)}` : null; } catch { stamp = null; }
    if (stamp === null || inputsKey?.profiles !== p || inputsKey.store !== s || inputsKey.stamp !== stamp) {
      inputs++; inputsKey = stamp === null ? null : { profiles: p, store: s, stamp };
    }
    return p.revision() + inputs;
  };
  // These are ALL inputs to chats.ts membership / visibility and the synced roster. Reading versions copies no names or pixels.
  const listingStamp = (s: ProfileStore | null): string | null => {
    if (!s?.version) return null;
    try { return [s.version(syncNamespace, linkedStateRecordId), s.version(accountNamespace, accountStateRecordId),
      ...[activityRecordId, startedRecordId, removedRecordId].map((id) => s.version!(chatsNamespace, id))].join(':'); } catch { return null; }
  };
  /** ONE derivation of what is listed NOW: every lookup a pass's calls need, as maps. */
  const derive = (p: Profiles, c: Chats, s: ProfileStore | null, at: number, stamp: string | null): Pass => {
    let applied: Applied = null;
    try { applied = s ? readApplied(s) : null; } catch { applied = null; }
    // Accepted blocked chats stay listed for Unblock; listing alone cannot authorize profile access. Derive THE block rule
    // once per pass, including account-state overrides of stale snapshot flags and peers known only through a group.
    const versions = s ? readAccountState(s).versions : {}, blocked = new Set<string>();
    for (const c of applied?.conversations ?? []) if (c.kind === 'direct' && c.recipientAci && blockDecides(versions, [c], c.recipientAci)) blocked.add(c.recipientAci);
    for (const key of Object.keys(versions)) if (key.startsWith('block:') && blockDecides(versions, [], key.slice(6))) blocked.add(key.slice(6));
    const byRef = new Map<string, Listed>(), directTitle = new Map<string, string>();
    for (const m of c.members()) {
      if (!byRef.has(m.row.ref)) byRef.set(m.row.ref, { kind: m.row.kind, aci: m.aci, title: m.row.title, groupId: m.groupId });
    }
    for (const r of c.pending()) if (!byRef.has(r.ref)) byRef.set(r.ref, { kind: r.kind, aci: r.aci, title: r.title, groupId: null });
    // A synced label belongs to the person even when their direct chat is pending or removed locally. It supplies only
    // the member-name fallback; byRef still authorizes pictures solely through a currently listed chat / active roster.
    for (const conversation of applied?.conversations ?? []) if (conversation.kind === 'direct' && conversation.recipientAci
      && conversation.title?.trim() && !directTitle.has(conversation.recipientAci)) directTitle.set(conversation.recipientAci, conversation.title);
    const usernames = new Map<string, string | null>();
    for (const contact of applied?.contacts ?? []) if (!usernames.has(contact.aci)) usernames.set(contact.aci, contact.username ?? null);
    return { at, revision: p.revision(), stamp, profiles: p, chats: c, store: s, own: p.own(), applied, byRef, blocked, directTitle, usernames, rosters: new Map() };
  };
  /** The pass to answer from: the current one while still valid, else a fresh derivation (also when `ref` is not listed in it). */
  const passFor = (ref: string): Pass => {
    const p = profiles(), c = chats(), s = currentStore(), at = clock(), stamp = listingStamp(s);
    const valid = pass !== null && pass.profiles === p && pass.chats === c && pass.store === s && pass.revision === p.revision()
      && stamp !== null && pass.stamp === stamp && pass.own === p.own() && at - pass.at >= 0 && at - pass.at < passMs && pass.byRef.has(ref);
    if (!valid) pass = derive(p, c, s, at, stamp);
    return pass as Pass;
  };
  const rosterOf = (q: Pass, groupId: string | null): readonly string[] => {
    if (!groupId) return [];
    let roster = q.rosters.get(groupId);
    if (!roster) {
      const group = q.applied?.groups.find((g) => g.groupId === groupId);
      roster = (group?.members ?? []).filter((m) => m.role !== 'pending' && m.aci !== q.own).map((m) => m.aci).slice(0, maxListedMembers);
      q.rosters.set(groupId, roster);
    }
    return roster;
  };
  /** The person (or group) `ref` names NOW and, for index >= 0, that group's member. */
  const target = (ref: string, index: number): Target | null => {
    const q = passFor(ref), p = q.profiles, own = q.own, listed = q.byRef.get(ref);
    if (!listed) return null;
    if (listed.kind === 'direct') return index === -1 && listed.aci && !q.blocked.has(listed.aci) ? { aci: listed.aci, name: listed.title, members: 0 } : null;
    if (listed.kind === 'noteToSelf') return index === -1 && own ? { aci: own, name: displayName(p.name(own), q.applied?.settings.username), members: 0 } : null;
    const roster = rosterOf(q, listed.groupId);
    if (index === -1) return { aci: null, name: listed.title, members: roster.length };
    const aci = roster[index];
    if (aci === undefined || q.blocked.has(aci)) return null;
    return { aci, name: displayName(p.name(aci), q.usernames.get(aci), q.directTitle.get(aci)), members: roster.length };
  };
  return Object.freeze({
    'profiles.view': ({ ref, index }: { ref: string; index: number }) => {
      if (!isRef(ref) || !Number.isInteger(index) || index < -1 || index >= maxListedMembers) throw refused();
      const allowed = protection().revealAllowed();
      const t = target(ref, index), p = profiles();
      // An unlisted or blocked ref still reports protection, so the renderer's tick sees a lock through any probe row.
      if (!t) return empty(false, allowed ? 'none' : 'protected', null);
      const about = t.aci ? p.about(t.aci) ?? '' : '';
      if (!allowed) return empty(true, 'protected', t, about);
      const picture = t.aci ? p.picture(t.aci) : null;
      if (!picture) return empty(true, 'none', t, about);
      return { schemaVersion: 1, found: true, name: t.name, about, members: t.members, state: 'ready', width: picture.width, height: picture.height,
        rgba: Buffer.from(picture.rgba.buffer, picture.rgba.byteOffset, picture.rgba.length).toString('base64'), revision: revision() };
    },
  });
}
