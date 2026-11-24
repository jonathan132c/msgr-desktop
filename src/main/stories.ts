import { createHash, createHmac, randomBytes } from 'node:crypto';
import { acceptedPeers, accountNamespace, accountStateRecordId, readAccountState } from './account-sync-reducers.js';
import { decodeFile, encodeFileValue } from './attachments-codec.js';
import { attachmentNamespace, attachmentRecordId } from './attachments.js';
import { thumbNamespace, thumbRecordId } from './attachment-thumbs.js';
import type { ChatMember } from './chats.js';
import type { DeviceStore } from './device-store.js';
import { activeIn } from './messages-group.js';
import { blockDecides } from './messages-policy.js';
import { isStoryGroupId, storyBackgrounds, storyFonts, type PeerStory, type StoryText } from './messages-codec.js';
import { linkedStateRecordId, readApplied, syncNamespace, type AppliedState } from './sync.js';
import { isLowerUuid } from './sync-codec.js';

/**
 * The Stories list's main-process side (MSGR-23.4-DESKTOP; receive only: posting is MSGR-23.10-DESKTOP, the viewer MSGR-23.7-DESKTOP).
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
 *     (MSGR-11.165-DESKTOP: at the cap the soonest-expiring story of the author / group holding the MOST stories leaves, the
 *     newcomer counted in its own, so one sender's flood evicts its own stories, never everyone else's; ties go to the
 *     soonest-expiring of the tied). An off-schema record fails closed (nothing listed or stored) and is never
 *     overwritten by receive or expiry. It goes with the store on unlink / idle expiry (wipe.ts deletes the whole store).
 *   - expiry: sweep() deletes every story whose expiresAt has passed on the injected clock; start() sweeps once (main.ts awaits it
 *     before the link flow exists) and arms ONE timer for the next expiresAt on the injected timer port, re-armed after every
 *     change; an expired story is also excluded at read time, so it never renders between sweeps. The stable storyMediaRef
 *     names any attachment/thumb secondary records; both are nulled BEFORE the story so a failed cleanup remains retryable.
 *     This ticket downloads no media (the viewer, MSGR-23.7-DESKTOP, owns that).
 *   - the switch: the local-only inbox/stories-settings {format msgr-stories-settings/1, enabled} (absent = on; off-schema = off,
 *     fail closed). setEnabled(false) deletes every stored story in the same call; while off every story is dropped after its ack.
 *   - change signal: `revision` moves by exactly ONE per effective change (a story stored, expiry, the switch, a story marked
 *     viewed, and, MSGR-11.165-DESKTOP, a story hidden or shown again by a block / membership change). Expiry signals even when
 *     media cleanup fails; its later cleanup never signals the same expiry twice. The renderer polls it over stories.status (the
 *     bridge is invoke-only: no push channel exists).
 *   - read-time admission (MSGR-11.165-DESKTOP): a stored story is listed only while its author is still unblocked
 *     (blockDecides) and, for a group story, still an active member of that synced group (activeIn; no linked-state record at
 *     all leaves membership unjudged), the same primitives accept() applies; a hidden story stays stored until it expires. The titles and these inputs are derived ONCE per
 *     committed linked-state / account-state record (the store's record tokens), so a 1 s status poll over unchanged synced
 *     state decodes nothing; an unreadable synced state lists nothing (fail closed).
 *   - list(): one row per author's direct stories and one per group, New (any unviewed) then Viewed, each newest first; the name
 *     is the synced conversation's title (else the contact's username / the group's name, else Unknown) and the meta line
 *     "N update(s) · <age>" / "Group story · <age>" ("N min ago" under an hour, "N h ago" after) on the injected clock, so the
 *     renderer holds no copy; a row is named only by an opaque per-launch ref (HMAC under an in-memory key), never an aci or id.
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
/** Main-process-only snapshot; validity costs no story reads, title resolution, sorting or HMACs. */
export type StorySnapshot = Readonly<{ rows: readonly StoryRow[]; current(): boolean }>;
/** messages.ts counts these as its refusals; null = stored, or a duplicate dropped. */
export type StoryRefusal = 'blocked' | 'unknown-sender' | 'unsupported' | 'unavailable' | null;
export type StoryTitles = Readonly<{ direct: ReadonlyMap<string, string>; groups: ReadonlyMap<string, string> }>;
/** recordToken (DeviceStore's) lets snapshot() reuse its synced-state derivation; without it every snapshot derives afresh. */
export type StoriesStore = Pick<DeviceStore, 'get' | 'put' | 'ids'> & Partial<Pick<DeviceStore, 'recordToken'>>;
export interface StoriesPorts {
  /** The open device store while linked, else null. */
  store(): StoriesStore | null;
  now(): number;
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
  setEnabled(on: boolean): Promise<boolean>;
  /** The viewer's seam (MSGR-23.7-DESKTOP): marks one story viewed. */
  markViewed(authorAci: string, timestamp: number): Promise<boolean>;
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
const https = (v: unknown) => { try { return typeof v === 'string' && new URL(v).protocol === 'https:'; } catch { return false; } };
const validEntry = (e: unknown): e is StoredStory => isObject(e) && keysAre(e, entryFields) && isLowerUuid(e.authorAci) && time(e.timestamp)
  && (e.groupId === null || isStoryGroupId(e.groupId)) && validText(e.text) && (e.attachment === null || decodeFile(e.attachment) !== null)
  && (e.text === null) !== (e.attachment === null) && optText(e.caption) && (e.link === null || https(e.link)) && time(e.receivedAt)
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
export const syncedTitles = (store: Pick<StoriesStore, 'get'>): StoryTitles => titlesOf(readApplied(store));
function titlesOf(applied: AppliedState | null): StoryTitles {
  const direct = new Map<string, string>(), groups = new Map<string, string>();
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

/** Who may post: the rule over the store as it is NOW (fails closed on an unreadable state). */
function admits(store: StoriesStore, aci: string, story: PeerStory, groupTag: string | null, members: StoriesPorts['members']): StoryRefusal {
  if (groupTag !== null && story.groupId !== groupTag) return 'unsupported';
  try {
    const applied = readApplied(store), versions = readAccountState(store).versions, convs = applied?.conversations ?? [];
    if (!isLowerUuid(aci)) return 'unknown-sender';
    if (blockDecides(versions, convs, aci)) return 'blocked';
    if (story.groupId !== null) return activeIn(applied, story.groupId, aci) ? null : 'unknown-sender';
    const direct = convs.find((c) => c.kind === 'direct' && c.recipientAci === aci);
    if (direct) return direct.requestState === 'accepted' || acceptedPeers(store).has(aci) ? null : 'unknown-sender';
    return members?.().some((m) => m.row.kind === 'direct' && m.aci === aci) ? null : 'unknown-sender';
  } catch { return 'unavailable'; }
}
/** A list row's key: one per author's direct stories, one per group. */
const bucketOf = (e: Pick<StoredStory, 'authorAci' | 'groupId'>) => (e.groupId !== null ? `group\0${e.groupId}` : `direct\0${e.authorAci}`);
/** MSGR-11.165-DESKTOP: at the cap, the soonest-expiring story of the fullest bucket (the newcomer counted in its own). */
function evictee(list: readonly StoredStory[], newcomer: StoredStory): StoredStory {
  const counts = new Map<string, number>([[bucketOf(newcomer), 1]]);
  for (const e of list) counts.set(bucketOf(e), (counts.get(bucketOf(e)) ?? 0) + 1);
  const most = Math.max(...counts.values());
  // Never empty at the cap: a newcomer bucket holding the maximum alone would need every other bucket below one story.
  return list.filter((e) => counts.get(bucketOf(e)) === most).sort((a, b) => a.expiresAt - b.expiresAt)[0]!;
}
/** What snapshot() derives from the synced state: the names and who may still be listed (accept()'s primitives). */
type Policy = Readonly<{ titles: StoryTitles; listed(e: StoredStory): boolean }>;

export function createStories(ports: StoriesPorts): Stories {
  let revision = 0, cancel: (() => void) | null = null, stopped = false, generation = 0, queue: Promise<unknown> = Promise.resolve();
  // This service is the sole story writer. Discover IDs once per open store, then retain at most maxStories live IDs.
  // DeviceStore keeps null tombstones: neither those nor unrelated inbox traffic belong in the one-second status path.
  let indexedStore: StoriesStore | null = null, liveIds: Set<string> | null = null;
  const expired = new Set<string>();
  // MSGR-11.165-DESKTOP: the synced-state derivation, kept while both committed records' tokens stand; the live stories the
  // last snapshot hid (null = no snapshot of this store yet), so a block / membership change moves `revision` once.
  let policy: Readonly<{ store: StoriesStore; linked: symbol; account: symbol; view: Policy }> | null = null, hidden: Set<string> | null = null;
  const refKey = randomBytes(32);
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const ref = (key: string) => createHmac('sha256', refKey).update(key, 'utf8').digest('hex').slice(0, 32);
  const read = (s: StoriesStore) => {
    try {
      if (s !== indexedStore) { indexedStore = s; liveIds = null; expired.clear(); hidden = null; policy = null; }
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
  /** The committed synced records' tokens; undefined when the store offers none (then nothing is reused). */
  const marks = (s: StoriesStore) => [s.recordToken?.(syncNamespace, linkedStateRecordId), s.recordToken?.(accountNamespace, accountStateRecordId)] as const;
  const sameMarks = (s: StoriesStore, was: readonly (symbol | undefined)[]) => {
    try { const [linked, account] = marks(s); return linked === was[0] && account === was[1]; } catch { return false; }
  };
  /** Titles + read-time admission, derived once per committed linked-state / account-state record (MSGR-11.165-DESKTOP). */
  const policyOf = (s: StoriesStore, [linked, account]: readonly (symbol | undefined)[]): Policy => {
    if (policy !== null && policy.store === s && linked !== undefined && policy.linked === linked && account !== undefined && policy.account === account) return policy.view;
    policy = null;
    const applied = readApplied(s), versions = readAccountState(s).versions, convs = applied?.conversations ?? [];
    const view: Policy = Object.freeze({ titles: ports.titles ? ports.titles(s) : titlesOf(applied),
      // No linked-state record at all says nothing about membership (accept() never admits a group story without one).
      listed: (e: StoredStory) => !blockDecides(versions, convs, e.authorAci) && (e.groupId === null || applied === null || activeIn(applied, e.groupId, e.authorAci)) });
    if (linked !== undefined && account !== undefined) policy = { store: s, linked, account, view };
    return view;
  };
  const snapshot = (): StorySnapshot | null => {
    const s = ports.store(), list = s && on(s) ? read(s) : null;
    if (!s || !list) return null;
    noteExpiry(list); // status must signal an expired contribution even when the aggregate row count stays the same
    const now = ports.now();
    let expiresAt = Infinity, view: Policy, synced: readonly (symbol | undefined)[];
    try { synced = marks(s); view = policyOf(s, synced); } catch { return null; } // unreadable synced state: fail closed
    const rows = new Map<string, { key: string; name: string; group: boolean; count: number; newest: number; unviewed: boolean }>();
    const live = new Set<string>(), hiding = new Set<string>(), titles = view.titles;
    for (const e of list) {
      if (e.expiresAt <= now) continue; // an expired story never renders, swept or not
      const id = storyRecordId(e.authorAci, e.timestamp);
      live.add(id);
      if (!view.listed(e)) { hiding.add(id); continue; } // blocked since, or no longer an active member: hidden, not deleted
      expiresAt = Math.min(expiresAt, e.expiresAt);
      const key = bucketOf(e), at = Math.min(e.timestamp, e.receivedAt);
      const row = rows.get(key) ?? { key, group: e.groupId !== null, count: 0, newest: 0, unviewed: false,
        name: (e.groupId !== null ? titles.groups.get(e.groupId) : titles.direct.get(e.authorAci)) ?? 'Unknown' };
      row.count++; row.newest = Math.max(row.newest, at); row.unviewed ||= !e.viewed;
      rows.set(key, row);
    }
    // A live story newly hidden, or hidden before and listed again, is an effective change; one that expired since is not.
    const was = hidden;
    if (was !== null && ([...hiding].some((id) => !was.has(id)) || [...was].some((id) => live.has(id) && !hiding.has(id)))) revision++;
    hidden = hiding;
    const atRevision = revision;
    const ordered = [...rows.values()].sort((a, b) => Number(b.unviewed) - Number(a.unviewed) || b.newest - a.newest || (a.key < b.key ? -1 : 1));
    return Object.freeze({
      rows: Object.freeze(ordered.map((r) => Object.freeze({ ref: ref(r.key), name: r.name, group: r.group, section: r.unviewed ? 'new' as const : 'viewed' as const,
        meta: `${r.group ? 'Group story' : `${r.count} ${r.count === 1 ? 'update' : 'updates'}`} · ${storyAge(now - r.newest)}` }))),
      // Invalidate the whole snapshot at its first expiry: even a surviving row's count or New/Viewed section can change.
      // MSGR-11.165-DESKTOP: and once a synced record commits (a block or membership change may hide a row before the next status).
      current: () => ports.store() === s && on(s) && revision === atRevision && ports.now() < expiresAt && sameMarks(s, synced),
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
        if (list.length === maxStories) await purge(s, [evictee(list, entry)], changed);
        await write(s, entry); changed();
      } finally { arm(); }
      return null;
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
