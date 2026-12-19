import type { CapabilityHandlersFor } from './security.js';
import type { Stories, StorySnapshot } from './stories.js';
import type { StoryPoster } from './stories-post.js';
import type { storyMedia } from './story-media.js';
import { storyPostFailedNote } from './stories-security.js';

/**
 * The Stories list capabilities (MSGR-23.4-DESKTOP), reached only through dispatchCapability(). No aci, group id, timestamp,
 * content, attachment pointer or key crosses: a row is its name, its meta line, its section and an opaque per-launch ref.
 *   - stories.status {} -> {enabled, rows, revision}: the local Stories switch (the rail entry shows only while it is on), how
 *     many rows the list has and the change signal (stories.ts `revision`, which moves by exactly one per effective change,
 *     including expiry while media cleanup retries). Each call derives the list ONCE from the bounded live-record index and
 *     keeps it as the snapshot stories.list indexes; historical tombstones and unrelated inbox records are not scanned.
 *   - stories.list {index} -> {found, ref, name, meta, section new | viewed, group}: one row of the latest status snapshot,
 *     found: false outside it, after any effective change, store replacement or the snapshot's first expiry (even before a
 *     sweep). Validity is checked without deriving the list again; N row requests cost N constant-time snapshot lookups.
 *   - stories.setEnabled {on} -> {done}: the Settings > Privacy switch (local to this computer); off deletes every stored story.
 *   - stories.post {text, background, font, link, audience} -> {state posted | failed | refused | unavailable, note}
 *     (MSGR-23.20-DESKTOP): ONE text story to My story through stories-post.ts (which re-validates the input whole); `note` is
 *     the main process's failure copy on `failed` (stories-security.ts storyPostFailedNote), else ''. No poster (unlinked) is
 *     `unavailable`. Nothing about who received it crosses.
 * Without a service every call answers the empty / off form; a non-integer index refuses the whole call. Nothing logs.
 */
export const maxListedStories = 500;
const refused = () => new Error('stories refused');
const empty = Object.freeze({ schemaVersion: 1, found: false, ref: '', name: '', meta: '', section: '', group: false });

export function storiesBoundary(service: () => Stories | null, poster: () => StoryPoster | null = () => null,
  media?: ReturnType<typeof storyMedia>, reveal: () => boolean = () => false):
  CapabilityHandlersFor<'stories.status' | 'stories.list' | 'stories.setEnabled' | 'stories.post' | 'stories.postMedia' | 'stories.ownMedia'> {
  let snapshot: StorySnapshot | null = null, owner: Stories | null = null;
  return Object.freeze({
    'stories.status': () => {
      const s = service(), enabled = s?.enabled() ?? false;
      owner = s;
      snapshot = s && enabled ? s.snapshot() : null;
      return { schemaVersion: 1, enabled, rows: Math.min(snapshot?.rows.length ?? 0, maxListedStories), revision: s?.revision() ?? 0 };
    },
    'stories.list': ({ index }) => {
      if (!Number.isSafeInteger(index) || index < 0) throw refused();
      const s = service();
      // A status snapshot never grants access after unlink, disabling, expiry or another effective change.
      const row = s && s === owner && snapshot?.current() && index < maxListedStories ? snapshot.rows[index] : null;
      return row ? { schemaVersion: 1, found: true, ref: row.ref, name: row.name, meta: row.meta, section: row.section, group: row.group } : { ...empty };
    },
    'stories.setEnabled': async ({ on }) => {
      const s = service();
      snapshot = null; owner = null;
      return { schemaVersion: 1, done: s ? await s.setEnabled(on) : false };
    },
    'stories.postMedia': async ({ ref, audience, caption }) => {
      const state = await poster()?.postMedia({ ref, audience, caption }) ?? 'unavailable';
      return { schemaVersion: 1, state, note: state === 'failed' ? storyPostFailedNote : '' };
    },
    'stories.ownMedia': async ({ index, includeMedia }) => media?.own(index, includeMedia, reveal) ??
      { schemaVersion: 1, state: 'none', count: 0, revision: 0, mime: '', bytes: new Uint8Array(), kind: '', text: '', background: '', font: '' },
    'stories.post': async ({ text, background, font, link, audience }) => {
      const p = poster(), state = p ? await p.post({ text, background, font, link, audience }) : 'unavailable';
      return { schemaVersion: 1, state, note: state === 'failed' ? storyPostFailedNote : '' };
    },
  });
}
