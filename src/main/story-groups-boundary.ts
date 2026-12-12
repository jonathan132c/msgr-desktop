import type { CapabilityHandlersFor } from './security.js';
import type { StoryGroups, StoryGroupsView } from './story-groups.js';
import { maxStoryGroups } from './stories-security.js';

/**
 * The story group-audience capabilities (MSGR-23.10-DESKTOP), reached only through dispatchCapability(). Kept apart from
 * stories-boundary.ts and story-lists-boundary.ts. No group id, member or aci crosses: a group is its chat's own name, the main
 * process's "Group story · N members" line and an opaque per-launch ref.
 *   - stories.groupAudiences {} -> {count, revision}: reads the offered groups ONCE and keeps them as the snapshot
 *     stories.groupAudience indexes; stories.groupAudience {index} -> {found, ref, name, meta} answers found: false outside the
 *     snapshot, after a store replacement (unlink) or with no service. N row requests cost N snapshot lookups, not N reads.
 * Without a service (unlinked) every call answers the empty form; a non-integer index refuses the whole call. Nothing logs.
 */
const refused = () => new Error('story groups refused');
const emptyGroup = Object.freeze({ schemaVersion: 1, found: false, ref: '', name: '', meta: '' });

export function storyGroupsBoundary(service: () => StoryGroups | null): CapabilityHandlersFor<'stories.groupAudiences' | 'stories.groupAudience'> {
  let snapshot: StoryGroupsView | null = null, owner: StoryGroups | null = null;
  return Object.freeze({
    'stories.groupAudiences': () => {
      const s = service();
      snapshot = null; owner = s;
      snapshot = s ? s.groups() : null;
      return { schemaVersion: 1, count: Math.min(snapshot?.rows.length ?? 0, maxStoryGroups), revision: snapshot?.revision ?? 0 };
    },
    'stories.groupAudience': ({ index }) => {
      if (!Number.isSafeInteger(index) || index < 0) throw refused();
      const s = service(), row = s && s === owner && snapshot?.current() && index < maxStoryGroups ? snapshot.rows[index] ?? null : null;
      return row ? { schemaVersion: 1, found: true, ref: row.ref, name: row.name, meta: row.meta } : { ...emptyGroup };
    },
  });
}
