import { createHmac, randomBytes } from 'node:crypto';
import type { ChatMember } from './chats.js';
import { customListAudiences, myStoryAudience, type StoriesStore } from './stories.js';
import { maxStoryListMembers, maxStoryLists, storyListMeta, storyListNameOk, storyListRef } from './stories-security.js';
import { isLowerUuid } from './sync-codec.js';

/**
 * Story custom lists (MSGR-23.22-DESKTOP), main process only: the lists this account posts a story to instead of My story. ONE
 * sealed record of the encrypted device store, inbox/story-lists, exactly {format: msgr-story-lists/1, lists: [{id, name, members,
 * createdAt}]} (this module is its producer and its listing / posting consumers' reader; contracts/msgr-23-22-desktop.yaml). It lives in
 * the per-record `inbox` namespace, so a save re-seals this one record and never the `session` file; the store encrypts it (the record's
 * file name is an HMAC), so neither a list name nor a member aci is ever plaintext at rest. The list is LOCAL: no sender, outbox or
 * account-sync port exists here (nothing is synced to this account's other devices) and wipe.ts's whole-store delete removes it on
 * unlink or idle expiry. A member is a peer aci, stored as such only here; no aci, list id or key ever reaches the renderer.
 *   - readStoryLists(): [] when the record is absent, null when it is off-schema (exact keys in order, the format, unique 32-hex ids, a
 *     trimmed name of 1..256, 1..500 distinct lowercase-uuid members, a safe-integer createdAt, at most maxStoryLists lists). An
 *     off-schema record fails closed everywhere and is NEVER overwritten.
 *   - lists(): each list's name, its meta "Custom list · N people" where N is customListAudience() NOW (stories.ts, one pass over every list: the members still accepted and
 *     unblocked, re-derived at read time like a pin or a quote), and a per-launch ref (HMAC under an in-memory key that is never
 *     exported, stored or logged, so a saved ref never survives a relaunch).
 *   - candidates(): the direct rows of chats.ts members() whose aci myStoryAudience() admits (the one accepted-direct rule: never a
 *     group, Note to Self, a blocked, pending, request or contact-only peer, nor this account), as {ref, name} sorted by name.
 *   - create(name, refs): serialized; every relayed ref is re-derived against candidates() NOW and the whole call throws 'story list
 *     refused' on a bad name, an unknown, duplicate or now-ineligible ref, or maxStoryLists lists already saved. No store, an
 *     unreadable state or an off-schema record answers `unavailable` and writes nothing.
 *   - resolve(ref): the list a ref names now ({id, members}), null for an unknown or stale ref; throws on an unreadable record, so
 *     stories-post.ts can tell `refused` from `unavailable`.
 * Nothing here logs.
 */
export const storyListsNamespace = 'inbox', storyListsRecordId = 'story-lists', storyListsFormat = 'msgr-story-lists/1';
export const storyListFields = Object.freeze(['id', 'name', 'members', 'createdAt'] as const);

export type StoredStoryList = Readonly<{ id: string; name: string; members: readonly string[]; createdAt: number }>;
export type StoryListEntry = Readonly<{ ref: string; name: string; meta: string }>;
export type StoryListCandidate = Readonly<{ ref: string; name: string }>;
/** A frozen answer plus whether it is still the current one (same open store, no save since). */
export type StoryListsView<T> = Readonly<{ rows: readonly T[]; current(): boolean }>;
export type StoryListCreated = Readonly<{ state: 'saved'; ref: string }> | Readonly<{ state: 'unavailable'; ref: '' }>;
export interface StoryListsPorts {
  /** The open device store while linked, else null. */
  store(): StoriesStore | null;
  /** This linked account's aci, else null. */
  ownAci(): string | null;
  /** chats.ts members(): the listed chats, including local starts. */
  members(): readonly ChatMember[];
  now(): number;
}
export interface StoryLists {
  lists(): StoryListsView<StoryListEntry>;
  candidates(): StoryListsView<StoryListCandidate>;
  create(name: string, refs: readonly string[]): Promise<StoryListCreated>;
  resolve(ref: string): Readonly<{ id: string; members: readonly string[] }> | null;
  revision(): number;
  settled(): Promise<void>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, fields: readonly string[]) => { const k = Object.keys(v); return k.length === fields.length && fields.every((f, i) => k[i] === f); };
const distinct = (items: readonly unknown[]) => new Set(items).size === items.length;
const validList = (l: unknown): l is StoredStoryList => isObject(l) && keysAre(l, storyListFields) && typeof l.id === 'string' && storyListRef.test(l.id) && storyListNameOk(l.name)
  && Array.isArray(l.members) && l.members.length >= 1 && l.members.length <= maxStoryListMembers && l.members.every(isLowerUuid) && distinct(l.members)
  && typeof l.createdAt === 'number' && Number.isSafeInteger(l.createdAt) && l.createdAt >= 0;
/** The saved lists: [] when the record is absent, null when off-schema (fail closed: never listed, never overwritten). */
export function readStoryLists(store: Pick<StoriesStore, 'get'>): StoredStoryList[] | null {
  const v = store.get(storyListsNamespace, storyListsRecordId);
  if (v === undefined || v === null) return [];
  if (!isObject(v) || !keysAre(v, ['format', 'lists']) || v.format !== storyListsFormat || !Array.isArray(v.lists) || v.lists.length > maxStoryLists) return null;
  const lists = v.lists as unknown[];
  return lists.every(validList) && distinct(lists.map((l) => (l as StoredStoryList).id)) ? (lists as StoredStoryList[]) : null;
}

export function createStoryLists(ports: StoryListsPorts): StoryLists {
  // The per-launch key: refs are HMACs of an id / aci under it, so they are opaque, stable within a launch and never reusable after one.
  const key = randomBytes(32);
  const refOf = (domain: string, value: string) => createHmac('sha256', key).update(`${domain}\0${value}`, 'utf8').digest('hex').slice(0, 32);
  const listRef = (id: string) => refOf('story-list', id), candidateRef = (aci: string) => refOf('story-list-candidate', aci);
  let revision = 0, queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const view = <T>(store: StoriesStore | null, rows: readonly T[]): StoryListsView<T> => {
    const at = revision;
    return Object.freeze({ rows: Object.freeze(rows), current: () => store !== null && ports.store() === store && revision === at });
  };
  /** The candidate rows with their acis (main process only; the public candidates() drops the aci). */
  const candidateRows = (store: StoriesStore, own: string) => {
    const rows = ports.members(), audience = new Set(myStoryAudience(store, own, () => rows)), seen = new Set<string>();
    const found: { aci: string; ref: string; name: string }[] = [];
    for (const m of rows) {
      if (m.row.kind !== 'direct' || m.aci === null || !audience.has(m.aci) || seen.has(m.aci)) continue;
      seen.add(m.aci); found.push({ aci: m.aci, ref: candidateRef(m.aci), name: m.row.title });
    }
    return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.ref < b.ref ? -1 : 1));
  };
  const unreadable = () => new Error('story lists unreadable');
  return Object.freeze({
    lists: (): StoryListsView<StoryListEntry> => {
      const store = ports.store(), own = ports.ownAci();
      if (!store || !own) return view(null, []);
      const saved = readStoryLists(store);
      if (saved === null) return view(store, []);
      const rows = ports.members(), counts = customListAudiences(store, own, () => rows, saved.map((l) => l.members));
      return view(store, saved.map((l, i) => ({ ref: listRef(l.id), name: l.name, meta: storyListMeta(counts[i]?.length ?? 0) })));
    },
    candidates: (): StoryListsView<StoryListCandidate> => {
      const store = ports.store(), own = ports.ownAci();
      return !store || !own ? view(null, []) : view(store, candidateRows(store, own).slice(0, maxStoryListMembers).map(({ ref, name }) => ({ ref, name })));
    },
    create: (name: string, refs: readonly string[]) => serial(async (): Promise<StoryListCreated> => {
      // Re-derived HERE, never trusted from the relay: the whole call is refused LOUDLY on any doubt.
      if (!storyListNameOk(name) || !Array.isArray(refs) || refs.length < 1 || refs.length > maxStoryListMembers || !refs.every((r) => typeof r === 'string' && storyListRef.test(r)) || !distinct(refs)) {
        throw new Error('story list refused');
      }
      const store = ports.store(), own = ports.ownAci(), createdAt = ports.now();
      if (!store || !own || !Number.isSafeInteger(createdAt) || createdAt < 0) return { state: 'unavailable', ref: '' };
      let saved: StoredStoryList[] | null, candidates: ReturnType<typeof candidateRows>;
      try { saved = readStoryLists(store); candidates = candidateRows(store, own); } catch { return { state: 'unavailable', ref: '' }; }
      if (saved === null) return { state: 'unavailable', ref: '' };
      const byRef = new Map(candidates.map((c) => [c.ref, c.aci]));
      const members = refs.map((r) => byRef.get(r));
      if (members.some((aci) => aci === undefined) || saved.length >= maxStoryLists) throw new Error('story list refused');
      const id = randomBytes(16).toString('hex');
      await store.put(storyListsNamespace, storyListsRecordId, { format: storyListsFormat, lists: [...saved, { id, name, members: members as string[], createdAt }] });
      revision++;
      return { state: 'saved', ref: listRef(id) };
    }),
    resolve: (ref: string) => {
      const store = ports.store();
      if (!store) return null;
      const saved = readStoryLists(store);
      if (saved === null) throw unreadable();
      const list = typeof ref === 'string' && storyListRef.test(ref) ? saved.find((l) => listRef(l.id) === ref) : undefined;
      return list ? Object.freeze({ id: list.id, members: Object.freeze([...list.members]) }) : null;
    },
    revision: () => revision,
    settled: async () => { await queue.catch(() => undefined); },
  });
}
