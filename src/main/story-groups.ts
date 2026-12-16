import { createHmac, randomBytes } from 'node:crypto';
import type { ChatMember } from './chats.js';
import { activeGroupIndex } from './messages-group.js';
import type { StoriesStore } from './stories.js';
import { maxStoryGroupName, maxStoryGroups, storyGroupMeta, storyGroupRef } from './stories-security.js';
import { readApplied } from './sync.js';

/**
 * The groups a story may be posted to (MSGR-23.10-DESKTOP), main process only: the group audience of the Send to card, beside My story
 * and the custom lists. Nothing is stored: a group is a synced group this account is an ACTIVE member of (messages-group.ts activeIn:
 * the synced group lists this account as a non-pending member and its conversation is not blocked) that chats.ts members() lists now
 * (accepted, not Deleted here), so a pending group request, a group this account left and a blocked group are never offered.
 *   - groups(): each group's `name` (the chat row's own title), `meta` "Group story · N members" where N = the synced group's members
 *     whose role is not 'pending', counted NOW here (the rule groups.info's membersLabel uses, so the two cannot disagree) and a per-launch
 *     ref 'group-' + HMAC-SHA256(groupId) under an in-memory key that is never exported, stored or logged. The view also carries a
 *     `revision`, an FNV-1a digest of what it shows, so a rename or a member change moves it.
 *   - resolve(ref): re-derives the ref against the groups listed NOW and answers {groupId} (null for an unknown or stale ref, a ref of an
 *     earlier launch or one that no longer qualifies); throws on an unreadable state, so stories-post.ts can tell `refused` from
 *     `unavailable`.
 * Each call reads the linked state once. MSGR-11.244-DESKTOP nit 2: and indexes its groups and group conversations once (messages-group.ts
 * activeGroupIndex, the SAME active-member rule as activeIn), so the cost is the group count, not chats x groups; resolve() stops at the
 * first listed group whose ref matches and builds no meta for any other. No aci, group id or key ever leaves this module toward the renderer. Nothing logs.
 */
export type StoryGroupEntry = Readonly<{ ref: string; name: string; meta: string }>;
/** A frozen answer, the digest of what it shows and whether it is still the current one (same open store). */
export type StoryGroupsView = Readonly<{ rows: readonly StoryGroupEntry[]; revision: number; current(): boolean }>;
export interface StoryGroupsPorts {
  /** The open device store while linked, else null. */
  store(): StoriesStore | null;
  /** This linked account's aci, else null. */
  ownAci(): string | null;
  /** chats.ts members(): the listed chats, including local starts. */
  members(): readonly ChatMember[];
}
export interface StoryGroups {
  groups(): StoryGroupsView;
  resolve(ref: string): Readonly<{ groupId: string }> | null;
}

const fnv = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return h; };

export function createStoryGroups(ports: StoryGroupsPorts): StoryGroups {
  const key = randomBytes(32);
  const refOf = (groupId: string) => `group-${createHmac('sha256', key).update(`story-group\0${groupId}`, 'utf8').digest('hex').slice(0, 32)}`;
  /**
   * MSGR-11.244-DESKTOP nit 2: walks the listed chats in order, calling `take(groupId, name, group)` for each OFFERED group (the group and
   * conversation indexed once, not scanned per chat; maxStoryGroups at most); `take` answers true to stop. Throws on an unreadable state.
   */
  function walk(store: StoriesStore, own: string, take: (groupId: string, name: string, group: { members: readonly { role: string }[] }) => boolean): void {
    const applied = readApplied(store);
    if (!applied) return;
    const index = activeGroupIndex(applied), seen = new Set<string>();
    let offeredSoFar = 0;
    for (const m of ports.members()) {
      const groupId = m.groupId;
      if (m.row.kind !== 'group' || !groupId || seen.has(groupId) || !index.active(groupId, own)) continue;
      const name = m.row.title.slice(0, maxStoryGroupName), group = index.group(groupId);
      if (!group || name.trim() === '') continue;
      seen.add(groupId);
      if (take(groupId, name, group) || ++offeredSoFar >= maxStoryGroups) return;
    }
  }
  return Object.freeze({
    groups: (): StoryGroupsView => {
      const store = ports.store(), own = ports.ownAci(), rows: StoryGroupEntry[] = [];
      if (store && own) walk(store, own, (groupId, name, group) => { rows.push(Object.freeze({ ref: refOf(groupId), name, meta: storyGroupMeta(group.members.filter((x) => x.role !== 'pending').length) })); return false; });
      return Object.freeze({ rows: Object.freeze(rows), revision: fnv(JSON.stringify(rows)), current: () => store !== null && ports.store() === store });
    },
    resolve: (ref: string) => {
      const store = ports.store(), own = ports.ownAci();
      if (!store || !own || typeof ref !== 'string' || !storyGroupRef.test(ref)) return null;
      const hit: { groupId: string | null } = { groupId: null }; // stops at the first group whose ref matches: no later group is visited, no meta is built
      walk(store, own, (groupId) => { if (refOf(groupId) === ref) hit.groupId = groupId; return hit.groupId !== null; });
      return hit.groupId === null ? null : Object.freeze({ groupId: hit.groupId });
    },
  });
}
