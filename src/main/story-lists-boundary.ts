import type { CapabilityHandlersFor } from './security.js';
import type { StoryListCandidate, StoryListEntry, StoryLists, StoryListsView } from './story-lists.js';
import { maxStoryListMembers, maxStoryLists } from './stories-security.js';

/**
 * The story custom-list capabilities (MSGR-23.22-DESKTOP), reached only through dispatchCapability(). Kept apart from
 * stories-boundary.ts, whose exports stay exactly {maxListedStories, storiesBoundary}. No aci, list id, key or member name crosses: a
 * list is its own name, the main process's meta line and an opaque per-launch ref; a candidate is a chat's name and an opaque ref.
 *   - stories.customLists {} -> {count, revision}: derives the saved lists ONCE and keeps them as the snapshot stories.customList
 *     indexes; stories.customList {index} -> {found, ref, name, meta} answers found: false outside it, after a save, a store
 *     replacement (unlink) or with no service. N row requests cost N snapshot lookups.
 *   - stories.listCandidates {} / stories.listCandidate {index}: the same pair over the accepted direct conversations a new list may hold.
 *   - stories.createList {name, refs} -> {state saved | unavailable, ref}: refs are the candidates' refs space-joined; the service
 *     re-derives every one NOW and a refusal becomes 'capability refused' (the dispatcher's one refusal). It drops both snapshots.
 * Without a service (unlinked) every call answers the empty form and createList `unavailable`; a non-integer index refuses the whole
 * call. Nothing logs.
 */
const refused = () => new Error('story lists refused');
const emptyList = Object.freeze({ schemaVersion: 1, found: false, ref: '', name: '', meta: '' });
const emptyCandidate = Object.freeze({ schemaVersion: 1, found: false, ref: '', name: '' });

export function storyListsBoundary(service: () => StoryLists | null):
  CapabilityHandlersFor<'stories.customLists' | 'stories.customList' | 'stories.listCandidates' | 'stories.listCandidate' | 'stories.createList'> {
  let lists: StoryListsView<StoryListEntry> | null = null, candidates: StoryListsView<StoryListCandidate> | null = null, owner: StoryLists | null = null;
  const live = <T>(s: StoryLists | null, snapshot: StoryListsView<T> | null, index: number, max: number): T | null => {
    if (!Number.isSafeInteger(index) || index < 0) throw refused();
    return s && s === owner && snapshot?.current() && index < max ? snapshot.rows[index] ?? null : null;
  };
  return Object.freeze({
    'stories.customLists': () => {
      const s = service();
      lists = null; owner = s;
      lists = s ? s.lists() : null;
      return { schemaVersion: 1, count: Math.min(lists?.rows.length ?? 0, maxStoryLists), revision: s?.revision() ?? 0 };
    },
    'stories.customList': ({ index }) => {
      const row = live(service(), lists, index, maxStoryLists);
      return row ? { schemaVersion: 1, found: true, ref: row.ref, name: row.name, meta: row.meta } : { ...emptyList };
    },
    'stories.listCandidates': () => {
      const s = service();
      candidates = null; owner = s;
      candidates = s ? s.candidates() : null;
      return { schemaVersion: 1, count: Math.min(candidates?.rows.length ?? 0, maxStoryListMembers) };
    },
    'stories.listCandidate': ({ index }) => {
      const row = live(service(), candidates, index, maxStoryListMembers);
      return row ? { schemaVersion: 1, found: true, ref: row.ref, name: row.name } : { ...emptyCandidate };
    },
    'stories.createList': async ({ name, refs }) => {
      const s = service();
      lists = null; candidates = null; owner = null;
      if (!s) return { schemaVersion: 1, state: 'unavailable', ref: '' };
      const created = await s.create(name, refs.split(' '));
      return { schemaVersion: 1, state: created.state, ref: created.ref };
    },
  });
}
