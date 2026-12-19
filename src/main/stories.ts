import { createHash, createHmac, randomBytes } from 'node:crypto';
import { acceptedPeers, readAccountState } from './account-sync-reducers.js';
import { decodeFile, encodeFileValue } from './attachments-codec.js';
import { attachmentNamespace, attachmentRecordId } from './attachments.js';
import { thumbNamespace, thumbRecordId } from './attachment-thumbs.js';
import type { ChatMember } from './chats.js';
import type { DeviceStore } from './device-store.js';
import { activeIn } from './messages-group.js';
import { blockDecides } from './messages-policy.js';
import { httpsUrl, isStoryGroupId, storyBackgrounds, storyFonts, type PeerStory, type StoryText } from './messages-codec.js';
import { readApplied } from './sync.js';
import { isLowerUuid } from './sync-codec.js';

/**
 * The Stories list's main-process side (MSGR-23.4-DESKTOP; receiving: posting is stories-post.ts, MSGR-23.20-DESKTOP, over acceptedDirect() / myStoryAudience() below; the viewer MSGR-23.7-DESKTOP).
 * The producer is MSGR-23.2-ANDROID docs/content-schema.md `story`, read by messages-codec.ts; this module owns what happens next.
 *   - accept(): messages.ts hands over every decrypted story (an envelope tagged `story`, authorized before decryption like any
 *     other: a blocked or unknown sender never reaches here). It is kept ONLY while the local Stories switch is on, from an aci
 *     with an accepted (synced requestState or this account's accept: key), unblocked (messages-policy.ts blockDecides) direct
 *     conversation (including a locally started chat listed by chats.ts), or, when the story names a `groupId`, from an active
 *     member of that synced, unblocked group (messages-group.ts activeIn; a group-tagged envelope must name the same group).
 *     A synced pending direct supersedes a local start. Anything else, a duplicate (authorAci, timestamp) or an already
 *     expired story is acknowledged by the caller and dropped here: nothing is written. Nothing about a story is ever logged.
 *   - storage: ONE sealed record inbox/story/<authorAci>.<timestamp> {format msgr-story/1, ...entry}, keyed by (authorAci, timestamp)
 *     with groupId, the text or the attachment pointer (encoded as the attachment document's pointer: its key stays inside the
 *     encrypted store), caption, link, receivedAt, expiresAt = min(timestamp, receivedAt) + 24 h and viewed; at most maxStories
 *     (the soonest-expiring one leaves to make room). An off-schema record fails closed (nothing listed or stored) and is never
 *     overwritten by receive or expiry. It goes with the store on unlink / idle expiry (wipe.ts deletes the whole store).
 *   - expiry: sweep() deletes every story whose expiresAt has passed on the injected clock; start() sweeps once (main.ts awaits it
 *     before the link flow exists) and arms ONE timer for the next expiresAt on the injected timer port, re-armed after every
 *     change; an expired story is also excluded at read time, so it never renders between sweeps. The stable storyMediaRef
 *     names any attachment/thumb secondary records; both are nulled BEFORE the story so a failed cleanup remains retryable.
 *     This ticket downloads no media (the viewer, MSGR-23.7-DESKTOP, owns that).
 *   - the switch: the local-only inbox/stories-settings {format msgr-stories-settings/1, enabled} (absent = on; off-schema = off,
 *     fail closed). setEnabled(false) deletes every stored story in the same call; while off every story is dropped after its ack.
 *   - change signal: `revision` moves by exactly ONE per effective change (a story stored, expiry, the switch, a story marked
 *     viewed). Expiry signals even when media cleanup fails; its later cleanup never signals the same expiry twice. The
 *     renderer polls it over stories.status (the bridge is invoke-only: no push channel exists).
 *   - list(): one row per author's direct stories and one per group, New (any unviewed) then Viewed, each newest first; the name
 *     is the synced conversation's title (else the contact's username / the group's name, else Unknown) and the meta line
 *     "N update(s) · <age>" / "Group story · <age>" ("N min ago" under an hour, "N h ago" after) on the injected clock, so the
 *     renderer holds no copy; a row is named only by an opaque per-launch ref (HMAC under an in-memory key), never an aci or id.
 *   - row(ref) (MSGR-23.13-DESKTOP): the viewer's read seam, the same row's name and its unexpired stories oldest first; the
 *     viewer (stories-viewer.ts) plays them and marks each viewed through markViewed(), so no stored format changes.
 */
export const storiesNamespace = 'inbox', storiesPrefix = 'story/', storiesFormat = 'msgr-story/1';
export const storyRecordId = (authorAci: string, timestamp: number) => `${storiesPrefix}${authorAci}.${timestamp}`;
/** Internal media key, stable across launches; never sent to the renderer. Domain-separated from message media. */
export const storyMediaRef = (authorAci: string, timestamp: number) => createHash('sha256').update(`story\0${authorAci}\0${timestamp}`, 'utf8').digest('hex').slice(0, 32);
export const storiesSettingsId = 'stories-settings', storiesSettingsFormat = 'msgr-stories-settings/1';
/** min(timestamp, receivedAt) + this = expiresAt (the producer's 24 h). */
export const storyLifetimeMs = 86_400_000;
export const maxStories = 500;

export type StoredStory = Readonly<{ authorAci: string; timestamp: number; groupId: string | null; text: StoryText | null; attachment: Record<string, unknown> | null;
  caption: string | null; link: string | null; receivedAt: number; expiresAt: number; viewed: boolean }>;
export type StoryRow = Readonly<{ ref: string; name: string; meta: string; section: 'new' | 'viewed'; group: boolean }>;
export type StoryRowStories = Readonly<{ name: string; group: boolean; stories: readonly StoredStory[] }>;
/** Main-process-only snapshot; validity costs no story reads, title resolution, sorting or HMACs. */
export type StorySnapshot = Readonly<{ rows: readonly StoryRow[]; current(): boolean }>;
/** messages.ts counts these as its refusals; null = stored, or a duplicate dropped. */
export type StoryRefusal = 'blocked' | 'unknown-sender' | 'unsupported' | 'unavailable' | null;
export type StoryTitles = Readonly<{ direct: ReadonlyMap<string, string>; groups: ReadonlyMap<string, string> }>;
export type StoriesStore = Pick<DeviceStore, 'get' | 'put' | 'ids'> & Partial<Pick<DeviceStore, 'deleteAttachment'>>;
export interface StoriesPorts {
  /** The open device store while linked, else null. */
  store(): StoriesStore | null;
  now(): number;
  ownAci?(): string | null;
  /** One-shot timer (main.ts: an unref'd setTimeout); returns its cancel. */
  timer(fn: () => void, ms: number): () => void;
  /** The names rows show (main.ts: syncedTitles over the same store); absent = syncedTitles. */
  titles?(store: StoriesStore): StoryTitles;
  /** chats.ts's accepted rows, including local starts; never used to override a synced pending direct conversation. */
  members?(): readonly ChatMember[];
}
export interface Stories {
  accept(senderAci: string, story: PeerStory, groupTag: string | null): Promise<StoryRefusal>;
  enabled(): boolean;
  saveOwn(story: StoredStory, store: StoriesStore): Promise<boolean>;
  setEnabled(on: boolean): Promise<boolean>;
  /** The viewer's seam (MSGR-23.7-DESKTOP): marks one story viewed. */
  markViewed(authorAci: string, timestamp: number): Promise<boolean>;
  /** MSGR-33.14-DESKTOP (group-wipe.ts): removes every stored story naming `groupId` (pointer and thumbnail records, then the story record); throws on an unreadable store. Idempotent; how many left. */
  dropGroup(groupId: string): Promise<number>;
  /** MSGR-23.13-DESKTOP, the viewer's read seam: the list row `ref`'s name and unexpired stories, oldest first; null for no such row. */
  row(ref: string): StoryRowStories | null;
  list(): readonly StoryRow[];
  snapshot(): StorySnapshot | null;
  revision(): number;
  /** The stories stored now (expired ones included until the sweep); null when no store or off-schema. */
  stored(): readonly StoredStory[] | null;
  sweep(): Promise<number>;
  start(): Promise<void>;
  stop(): void;
  settled(): Promise<void>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const optText = (v: unknown) => v === null || typeof v === 'string';
const keysAre = (v: Record<string, unknown>, fields: readonly string[]) => { const k = Object.keys(v); return k.length === fields.length && fields.every((f, i) => k[i] === f); };
const entryFields = ['authorAci', 'timestamp', 'groupId', 'text', 'attachment', 'caption', 'link', 'receivedAt', 'expiresAt', 'viewed'] as const;
const validText = (t: unknown) => t === null || (isObject(t) && keysAre(t, ['body', 'background', 'font']) && typeof t.body === 'string'
  && (storyBackgrounds as readonly unknown[]).includes(t.background) && (storyFonts as readonly unknown[]).includes(t.font));
const validEntry = (e: unknown): e is StoredStory => isObject(e) && keysAre(e, entryFields) && isLowerUuid(e.authorAci) && time(e.timestamp)
  && (e.groupId === null || isStoryGroupId(e.groupId)) && validText(e.text) && (e.attachment === null || decodeFile(e.attachment) !== null)
  && (e.text === null) !== (e.attachment === null) && optText(e.caption) && (e.link === null || httpsUrl(e.link)) && time(e.receivedAt)
  && time(e.expiresAt) && e.expiresAt === Math.min(e.timestamp, e.receivedAt) + storyLifetimeMs && typeof e.viewed === 'boolean';
/** The stored stories: [] when absent, null when off-schema (fail closed: never listed, never overwritten). */
export function readStories(store: Pick<StoriesStore, 'get' | 'ids'>, ids: readonly string[] = store.ids(storiesNamespace)): StoredStory[] | null {
  const entries: StoredStory[] = [];
  for (const id of ids.filter((id) => id.startsWith(storiesPrefix))) {
    const v = store.get(storiesNamespace, id);
    if (v === null || v === undefined) continue;
    if (!isObject(v) || v.format !== storiesFormat) return null;
    const { format: _format, ...entry } = v;
    if (!validEntry(entry) || id !== storyRecordId(entry.authorAci, entry.timestamp)) return null;
    entries.push(entry);
  }
  return entries.length <= maxStories ? entries : null;
}
/** The local Stories switch: absent = on; anything off-schema reads OFF (fail closed: nothing stored, the rail entry hidden). */
export function storiesEnabled(store: Pick<StoriesStore, 'get'>): boolean {
  const v = store.get(storiesNamespace, storiesSettingsId);
  if (v === undefined || v === null) return true;
  return isObject(v) && keysAre(v, ['format', 'enabled']) && v.format === storiesSettingsFormat && v.enabled === true;
}
/** The synced names: a direct conversation's title (else the contact's username) by aci, a group's title (else its name) by groupId. */
export function syncedTitles(store: Pick<StoriesStore, 'get'>): StoryTitles {
  const applied = readApplied(store), direct = new Map<string, string>(), groups = new Map<string, string>();
  for (const c of applied?.contacts ?? []) if (c.username) direct.set(c.aci, c.username);
  for (const g of applied?.groups ?? []) if (g.name) groups.set(g.groupId, g.name);
  for (const c of applied?.conversations ?? []) {
    if (c.kind === 'direct' && c.recipientAci && c.title) direct.set(c.recipientAci, c.title);
    if (c.kind === 'group' && c.groupId && c.title) groups.set(c.groupId, c.title);
  }
  return { direct, groups };
}
/** The meta line's age: "N min ago" under an hour, "N h ago" after (whole units, never negative). */
export const storyAge = (ms: number) => (ms < 3_600_000 ? `${Math.floor(Math.max(0, ms) / 60_000)} min ago` : `${Math.floor(ms / 3_600_000)} h ago`);

type AudienceReads = Readonly<{ applied: ReturnType<typeof readApplied>; versions: ReturnType<typeof readAccountState>['versions']; convs: NonNullable<ReturnType<typeof readApplied>>['conversations'] }>;
/** The two records the audience rule reads; throws on an unreadable one (every caller fails closed). */
const audienceReads = (store: StoriesStore): AudienceReads => {
  const applied = readApplied(store);
  return { applied, versions: readAccountState(store).versions, convs: applied?.conversations ?? [] };
};
/**
 * MSGR-23.20-DESKTOP: THE accepted-direct rule stories share both ways (accept() admits a direct story by it; stories-post.ts posts
 * "My story" to exactly the acis it admits): a lowercase aci, not blocked (messages-policy.ts blockDecides), whose synced direct
 * conversation is accepted (requestState or this account's accept: key; a synced pending one supersedes a local start), else a
 * locally started direct chat chats.ts lists. Throws on an unreadable state.
 */
export function acceptedDirect(store: StoriesStore, aci: string, members: StoriesPorts['members'], reads: AudienceReads = audienceReads(store)): boolean {
  if (!isLowerUuid(aci) || blockDecides(reads.versions, reads.convs, aci)) return false;
  const direct = reads.convs.find((c) => c.kind === 'direct' && c.recipientAci === aci);
  if (direct) return direct.requestState === 'accepted' || acceptedPeers(store).has(aci);
  return members?.().some((m) => m.row.kind === 'direct' && m.aci === aci) ?? false;
}
/** MSGR-23.20-DESKTOP: "My story"'s audience NOW: every aci acceptedDirect() admits, deduplicated and sorted, never this account's own. Throws on an unreadable state. */
export function myStoryAudience(store: StoriesStore, ownAci: string, members: StoriesPorts['members']): string[] {
  const reads = audienceReads(store), rows = members?.() ?? [], listed = () => rows;
  const candidates = new Set([...reads.convs.filter((c) => c.kind === 'direct').map((c) => c.recipientAci), ...rows.filter((m) => m.row.kind === 'direct').map((m) => m.aci)]);
  return [...candidates].filter((aci): aci is string => typeof aci === 'string' && aci !== ownAci && acceptedDirect(store, aci, listed, reads)).sort();
}
/**
 * MSGR-23.22-DESKTOP: a custom list's audience NOW: the list's saved `acis` kept only where the SAME acceptedDirect() rule that admits a
 * received story and builds My story's audience still admits them (a member since blocked, whose synced conversation became pending,
 * no longer known or this account's own is left out), deduplicated and sorted. ONE read of the two records; throws on an unreadable state.
 * customListAudiences() is the same rule over several lists in that ONE pass (each distinct aci judged once), for the listing's counts.
 */
export function customListAudiences(store: StoriesStore, ownAci: string, members: StoriesPorts['members'], lists: readonly (readonly string[])[]): string[][] {
  const reads = audienceReads(store), rows = members?.() ?? [], listed = () => rows, judged = new Map<string, boolean>();
  const admitted = (aci: string) => {
    let ok = judged.get(aci);
    if (ok === undefined) { ok = aci !== ownAci && acceptedDirect(store, aci, listed, reads); judged.set(aci, ok); }
    return ok;
  };
  return lists.map((acis) => [...new Set(acis)].filter(admitted).sort());
}
export const customListAudience = (store: StoriesStore, ownAci: string, members: StoriesPorts['members'], acis: readonly string[]): string[] =>
  customListAudiences(store, ownAci, members, [acis])[0] ?? [];

/** Who may post: the rule over the store as it is NOW (fails closed on an unreadable state). */
function admits(store: StoriesStore, aci: string, story: PeerStory, groupTag: string | null, members: StoriesPorts['members']): StoryRefusal {
  if (groupTag !== null && story.groupId !== groupTag) return 'unsupported';
  try {
    const reads = audienceReads(store);
    if (!isLowerUuid(aci)) return 'unknown-sender';
    if (blockDecides(reads.versions, reads.convs, aci)) return 'blocked';
    if (story.groupId !== null) return activeIn(reads.applied, story.groupId, aci) ? null : 'unknown-sender';
    return acceptedDirect(store, aci, members, reads) ? null : 'unknown-sender';
  } catch { return 'unavailable'; }
}

export function createStories(ports: StoriesPorts): Stories {
  let revision = 0, cancel: (() => void) | null = null, stopped = false, generation = 0, queue: Promise<unknown> = Promise.resolve();
  // This service is the sole story writer. Discover IDs once per open store, then retain at most maxStories live IDs.
  // DeviceStore keeps null tombstones: neither those nor unrelated inbox traffic belong in the one-second status path.
  let indexedStore: StoriesStore | null = null, liveIds: Set<string> | null = null;
  const expired = new Set<string>();
  const refKey = randomBytes(32);
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  // MSGR-11.274 nit 6: a row's ref is a pure function of its key under this service's refKey, so each key is HMAC'd once and remembered (both ways):
  // list() fills it, row() resolves a viewer's ref from it. Bounded: dropped on a store change and trimmed (at a call's start) past maxStories.
  const refs = new Map<string, string>(), keysOf = new Map<string, string>();
  const forgetRefs = () => { refs.clear(); keysOf.clear(); };
  const ref = (key: string) => {
    let r = refs.get(key);
    if (r === undefined) { r = createHmac('sha256', refKey).update(key, 'utf8').digest('hex').slice(0, 32); refs.set(key, r); keysOf.set(r, key); }
    return r;
  };
  const read = (s: StoriesStore) => {
    try {
      if (s !== indexedStore) { indexedStore = s; liveIds = null; expired.clear(); forgetRefs(); }
      const entries = readStories(s, liveIds === null ? undefined : [...liveIds]);
      // An invalid bootstrap is never cached; it must keep failing closed until its actual records are readable.
      if (entries !== null) liveIds = new Set(entries.map((e) => storyRecordId(e.authorAci, e.timestamp)));
      return entries;
    } catch { return null; }
  };
  const on = (s: StoriesStore) => { try { return storiesEnabled(s); } catch { return false; } };
  const write = async (s: StoriesStore, story: StoredStory) => {
    const id = storyRecordId(story.authorAci, story.timestamp);
    await s.put(storiesNamespace, id, { format: storiesFormat, ...story });
    if (s === indexedStore) liveIds?.add(id);
  };
  const purge = async (s: StoriesStore, list: readonly StoredStory[], changed: () => void) => {
    for (const e of list) {
      const media = storyMediaRef(e.authorAci, e.timestamp);
      await s.deleteAttachment?.(media);
      for (const [ns, id] of [[attachmentNamespace, attachmentRecordId(media)], [thumbNamespace, thumbRecordId(media)]] as const) {
        if (s.get(ns, id) != null) await s.put(ns, id, null);
      }
    }
    for (const e of list) {
      const id = storyRecordId(e.authorAci, e.timestamp);
      await s.put(storiesNamespace, id, null);
      if (s === indexedStore) liveIds?.delete(id);
      if (!expired.delete(id)) changed(); // expiry already changed the visible list, even if its cleanup needed retries
    }
  };
  /** A serialized operation emits at most one revision, including a partially completed deletion followed by a disk failure. */
  const change = () => { let moved = false; return () => { if (!moved) { revision++; moved = true; } }; };
  const noteExpiry = (list: readonly StoredStory[], changed = change()) => {
    const now = ports.now();
    for (const e of list) {
      const id = storyRecordId(e.authorAci, e.timestamp);
      if (e.expiresAt <= now && !expired.has(id)) { expired.add(id); changed(); }
    }
  };
  /** ONE timer, for the soonest expiresAt still stored (none when nothing is). */
  const arm = (retry = false) => {
    cancel?.(); cancel = null;
    const s = ports.store(), list = s ? read(s) : null;
    if (stopped || !s || !list || list.length === 0) return;
    const next = on(s) ? Math.min(...list.map((e) => e.expiresAt)) : ports.now();
    const token = generation;
    cancel = ports.timer(() => {
      cancel = null;
      void serial(async () => { if (!stopped && token === generation) await sweep(); }).catch(() => 0);
    }, Math.max(retry ? 1000 : 0, next - ports.now()));
  };
  const sweep = async () => {
    const s = ports.store(), list = s ? read(s) : null;
    if (!s || !list) return 0;
    const gone = list.filter((e) => !on(s) || e.expiresAt <= ports.now());
    const changed = change();
    noteExpiry(list, changed);
    let failed = true;
    try { await purge(s, gone, changed); failed = false; return gone.length; } finally { arm(failed); }
  };
  const snapshot = (): StorySnapshot | null => {
    const s = ports.store(), list = s && on(s) ? read(s) : null;
    if (!s || !list) return null;
    noteExpiry(list); // status must signal an expired contribution even when the aggregate row count stays the same
    const now = ports.now(), atRevision = revision;
    let expiresAt = Infinity, titles: StoryTitles;
    try { titles = ports.titles ? ports.titles(s) : syncedTitles(s); } catch { return null; }
    const rows = new Map<string, { key: string; name: string; group: boolean; count: number; newest: number; unviewed: boolean }>();
    for (const e of list) {
      if (e.expiresAt <= now || e.authorAci === ports.ownAci?.()) continue;
      expiresAt = Math.min(expiresAt, e.expiresAt);
      const key = e.groupId !== null ? `group\0${e.groupId}` : `direct\0${e.authorAci}`, at = Math.min(e.timestamp, e.receivedAt);
      const row = rows.get(key) ?? { key, group: e.groupId !== null, count: 0, newest: 0, unviewed: false,
        name: (e.groupId !== null ? titles.groups.get(e.groupId) : titles.direct.get(e.authorAci)) ?? 'Unknown' };
      row.count++; row.newest = Math.max(row.newest, at); row.unviewed ||= !e.viewed;
      rows.set(key, row);
    }
    if (refs.size > maxStories) forgetRefs();
    const ordered = [...rows.values()].sort((a, b) => Number(b.unviewed) - Number(a.unviewed) || b.newest - a.newest || (a.key < b.key ? -1 : 1));
    return Object.freeze({
      rows: Object.freeze(ordered.map((r) => Object.freeze({ ref: ref(r.key), name: r.name, group: r.group, section: r.unviewed ? 'new' as const : 'viewed' as const,
        meta: `${r.group ? 'Group story' : `${r.count} ${r.count === 1 ? 'update' : 'updates'}`} · ${storyAge(now - r.newest)}` }))),
      // Invalidate the whole snapshot at its first expiry: even a surviving row's count or New/Viewed section can change.
      current: () => ports.store() === s && on(s) && revision === atRevision && ports.now() < expiresAt,
    });
  };
  const service: Stories = Object.freeze({
    accept: (aci: string, story: PeerStory, groupTag: string | null) => serial(async (): Promise<StoryRefusal> => {
      const s = ports.store();
      if (!s) return 'unavailable';
      if (!on(s)) return 'unsupported';
      const verdict = admits(s, aci, story, groupTag, ports.members);
      if (verdict !== null) return verdict;
      const now = ports.now(), expiresAt = Math.min(story.timestamp, now) + storyLifetimeMs, list = read(s);
      if (list === null) return 'unavailable';
      // An already expired story is never stored; a duplicate (authorAci, timestamp) changes nothing.
      if (expiresAt <= now || list.some((e) => e.authorAci === aci && e.timestamp === story.timestamp)) return null;
      const entry: StoredStory = { authorAci: aci, timestamp: story.timestamp, groupId: story.groupId, text: story.text ? { ...story.text } : null,
        attachment: story.attachment ? encodeFileValue(story.attachment) : null, caption: story.caption, link: story.link, receivedAt: now, expiresAt, viewed: false };
      const changed = change();
      try {
        if (list.length === maxStories) await purge(s, [...list].sort((a, b) => a.expiresAt - b.expiresAt).slice(0, 1), changed);
        await write(s, entry); changed();
      } finally { arm(); }
      return null;
    }),
    saveOwn: (story: StoredStory, s: StoriesStore) => serial(async () => {
      if (ports.store() !== s || !on(s) || story.authorAci !== ports.ownAci?.()) return false;
      const list = read(s);
      if (!list || story.expiresAt <= ports.now()) return false;
      const changed = change();
      try {
        if (list.length === maxStories && !list.some((item) => item.timestamp === story.timestamp && item.authorAci === story.authorAci)) {
          await purge(s, [...list].sort((a, b) => a.expiresAt - b.expiresAt).slice(0, 1), changed);
        }
        await write(s, story); changed();
        return true;
      } finally { arm(); }
    }),
    enabled: () => { const s = ports.store(); return s ? on(s) : false; },
    setEnabled: (enabled: boolean) => serial(async () => {
      const s = ports.store();
      if (!s || typeof enabled !== 'boolean') return false;
      const was = on(s), list = read(s);
      const setting = s.get(storiesNamespace, storiesSettingsId);
      if (setting != null && (!isObject(setting) || !keysAre(setting, ['format', 'enabled']) || setting.format !== storiesSettingsFormat
        || typeof setting.enabled !== 'boolean')) return false; // never replace an unreadable setting with an inferred preference
      if (list === null) return false;
      const changed = change();
      let failed = true;
      try {
        // A prior failed Off may still have cleanup work. On must finish it before it can expose any rows again.
        if (enabled && !was) await purge(s, list, changed);
        await s.put(storiesNamespace, storiesSettingsId, { format: storiesSettingsFormat, enabled });
        if (was !== enabled) changed();
        if (!enabled) await purge(s, list, changed);
        failed = false;
        return true;
      } finally { arm(failed); }
    }),
    markViewed: (aci: string, timestamp: number) => serial(async () => {
      const s = ports.store(), list = s ? read(s) : null;
      const i = list ? list.findIndex((e) => e.authorAci === aci && e.timestamp === timestamp && !e.viewed) : -1;
      if (!s || !list || i < 0) return false;
      await write(s, { ...list[i]!, viewed: true });
      revision++;
      return true;
    }),
    dropGroup: (groupId: string) => serial(async () => {
      const s = ports.store(), list = s ? read(s) : null;
      if (!s) throw new Error('device store closed');
      if (!list) throw new Error('stories unreadable'); // fail closed: the wipe stays journalled and is retried
      const gone = list.filter((e) => e.groupId === groupId);
      if (gone.length === 0) return 0;
      try { await purge(s, gone, change()); } finally { arm(); }
      return gone.length;
    }),
    row: (rowRef: string) => {
      const s = ports.store(), list = s && on(s) ? read(s) : null, now = ports.now();
      if (!s || !list || typeof rowRef !== 'string') return null;
      const keyOf = (e: StoredStory) => (e.groupId !== null ? `group\0${e.groupId}` : `direct\0${e.authorAci}`);
      // The same rows list() builds: this account's own stories (saveOwn) are never a received row.
      const own = ports.ownAci?.(), shown = list.filter((e) => e.expiresAt > now && e.authorAci !== own);
      // MSGR-11.274 nit 6: the ref resolves from the memo (list() already filled it); only a ref not remembered HMACs each DISTINCT row key once, never once per story.
      if (refs.size > maxStories) forgetRefs();
      let key = keysOf.get(rowRef);
      if (key === undefined) { for (const k of new Set(shown.map(keyOf))) ref(k); key = keysOf.get(rowRef); }
      if (key === undefined) return null;
      // MSGR-11.274 nit 6 (part) declined: the one read(s) and the one titles lookup per call stay. The viewer must see a fresh `viewed`, expiry and
      // enabled state and a fresh name; there is no write epoch for the stored list here, cached decoded records would hold attachment keys and
      // bodies in a second in-memory copy, and the title source (the linked snapshot) is not revisioned by this service.
      const mine = shown.filter((e) => keyOf(e) === key).sort((a, b) => a.timestamp - b.timestamp || (a.authorAci < b.authorAci ? -1 : 1));
      const first = mine[0];
      if (!first) return null;
      let titles: StoryTitles;
      try { titles = ports.titles ? ports.titles(s) : syncedTitles(s); } catch { return null; }
      const name = (first.groupId !== null ? titles.groups.get(first.groupId) : titles.direct.get(first.authorAci)) ?? 'Unknown';
      return Object.freeze({ name, group: first.groupId !== null, stories: Object.freeze(mine) });
    },
    list: () => snapshot()?.rows ?? [],
    snapshot,
    revision: () => revision,
    stored: () => { const s = ports.store(); return s ? read(s) : null; },
    sweep: () => serial(sweep),
    start: async () => { stopped = false; generation++; await service.sweep(); },
    stop: () => { stopped = true; generation++; cancel?.(); cancel = null; },
    settled: async () => { await queue.catch(() => undefined); },
  });
  return service;
}
