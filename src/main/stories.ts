import { createHash, createHmac, randomBytes } from 'node:crypto';
import { accountStateRecordId, readAccountState } from './account-sync-reducers.js';
import { decodeFile, encodeFileValue } from './attachments-codec.js';
import { attachmentNamespace, attachmentRecordId } from './attachments.js';
import { thumbNamespace, thumbRecordId } from './attachment-thumbs.js';
import { activityRecordId, chatsNamespace, removedRecordId, startedRecordId, type ChatMember } from './chats.js';
import type { DeviceStore } from './device-store.js';
import { activeIn } from './messages-group.js';
import { blockDecides } from './messages-policy.js';
import { isStoryGroupId, storyBackgrounds, storyFonts, type PeerStory, type StoryText } from './messages-codec.js';
import { linkedStateRecordId, readApplied, syncNamespace } from './sync.js';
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
export type StoriesStore = Pick<DeviceStore, 'get' | 'put' | 'ids'>;
/** Commit tokens for the synced policy and the local starts, removals and activity used by chats.members(). */
export function viewerPolicyCurrent(store: Pick<DeviceStore, 'recordToken'>): () => boolean {
  const records = [[syncNamespace, linkedStateRecordId], [syncNamespace, accountStateRecordId],
    [chatsNamespace, startedRecordId], [chatsNamespace, removedRecordId], [chatsNamespace, activityRecordId]] as const;
  const tokens = records.map(([namespace, id]) => store.recordToken(namespace, id));
  return () => records.every(([namespace, id], index) => store.recordToken(namespace, id) === tokens[index]);
}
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
  /** Capture all inputs of this store's admission policy, including the supplied members port. */
  viewerPolicyCurrent?(): () => boolean;
  changed?(): void;
}
export type StoryViewerRow = Readonly<{ name: string; entries: readonly StoredStory[]; viewed: string; owner: StoriesStore; now(): number; current(index: number): boolean }>;
export interface Stories {
  accept(senderAci: string, story: PeerStory, groupTag: string | null): Promise<StoryRefusal>;
  enabled(): boolean;
  setEnabled(on: boolean): Promise<boolean>;
  markViewed(authorAci: string, timestamp: number, current?: () => boolean): Promise<boolean>;
  viewerRow(ref: string): StoryViewerRow | null;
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
const validAttachment = (v: unknown) => {
  const file = decodeFile(v);
  if (!file) return false;
  file.key.fill(0); file.nonce.fill(0); file.digest.fill(0);
  return true;
};
const validEntry = (e: unknown): e is StoredStory => isObject(e) && keysAre(e, entryFields) && isLowerUuid(e.authorAci) && time(e.timestamp)
  && (e.groupId === null || isStoryGroupId(e.groupId)) && validText(e.text) && (e.attachment === null || validAttachment(e.attachment))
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
export function syncedTitles(store: Pick<StoriesStore, 'get'>): StoryTitles {
  return titlesFrom(readApplied(store));
}
function titlesFrom(applied: ReturnType<typeof readApplied>): StoryTitles {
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
const rowKey = (e: StoredStory) => e.groupId !== null ? `group\0${e.groupId}` : `direct\0${e.authorAci}`;

function readStoryPolicy(store: StoriesStore) {
  try { return { applied: readApplied(store), versions: readAccountState(store).versions }; }
  catch { return null; }
}
/** Share the policy within one synchronous read. A later operation must check the store again. */
function admits(policy: ReturnType<typeof readStoryPolicy>, aci: string, groupId: string | null, members: StoriesPorts['members']): StoryRefusal {
  if (!policy) return 'unavailable';
  const { applied, versions } = policy, convs = applied?.conversations ?? [];
  try {
    if (!isLowerUuid(aci)) return 'unknown-sender';
    if (blockDecides(versions, convs, aci)) return 'blocked';
    if (groupId !== null) return activeIn(applied, groupId, aci) ? null : 'unknown-sender';
    const direct = convs.find((c) => c.kind === 'direct' && c.recipientAci === aci);
    if (direct) return direct.requestState === 'accepted' || Object.hasOwn(versions, `accept:${aci}`) ? null : 'unknown-sender';
    return members?.().some((m) => m.row.kind === 'direct' && m.aci === aci) ? null : 'unknown-sender';
  } catch { return 'unavailable'; }
}

export function createStories(ports: StoriesPorts): Stories {
  let revision = 0, cancel: (() => void) | null = null, stopped = false, generation = 0, queue: Promise<unknown> = Promise.resolve();
  // One list revision can cover several writes. Each commit invalidates any row cached by the viewer.
  let recordVersion = 0;
  // This service is the sole story writer. Discover IDs once per open store, then retain at most maxStories live IDs.
  // DeviceStore keeps null tombstones: neither those nor unrelated inbox traffic belong in the one-second status path.
  let indexedStore: StoriesStore | null = null, liveIds: Set<string> | null = null;
  const expired = new Set<string>();
  // Stories markViewed() flipped since the indexed store opened, so an already bound viewer row reports them viewed.
  const marked = new Set<string>();
  const refKey = randomBytes(32);
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const ref = (key: string) => createHmac('sha256', refKey).update(key, 'utf8').digest('hex').slice(0, 32);
  const read = (s: StoriesStore) => {
    try {
      if (s !== indexedStore) { indexedStore = s; liveIds = null; expired.clear(); marked.clear(); }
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
    recordVersion++;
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
      recordVersion++;
      if (s === indexedStore) { liveIds?.delete(id); marked.delete(id); }
      if (!expired.delete(id)) changed(); // expiry already changed the visible list, even if its cleanup needed retries
    }
  };
  /** A serialized operation emits at most one revision, including a partially completed deletion followed by a disk failure. */
  const change = () => { let moved = false; return () => { if (!moved) { revision++; moved = true; ports.changed?.(); } }; };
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
      if (e.expiresAt <= now) continue; // an expired story never renders, swept or not
      expiresAt = Math.min(expiresAt, e.expiresAt);
      const key = rowKey(e), at = Math.min(e.timestamp, e.receivedAt);
      const row = rows.get(key) ?? { key, group: e.groupId !== null, count: 0, newest: 0, unviewed: false,
        name: (e.groupId !== null ? titles.groups.get(e.groupId) : titles.direct.get(e.authorAci)) ?? 'Unknown' };
      row.count++; row.newest = Math.max(row.newest, at); row.unviewed ||= !e.viewed;
      rows.set(key, row);
    }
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
      if (groupTag !== null && story.groupId !== groupTag) return 'unsupported';
      const verdict = admits(readStoryPolicy(s), aci, story.groupId, ports.members);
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
    markViewed: (aci: string, timestamp: number, current?: () => boolean) => serial(async () => {
      if (stopped || current?.() === false) return false;
      const s = ports.store(), id = storyRecordId(aci, timestamp);
      if (!s || !on(s)) return false;
      // A story of the indexed collection is read alone (its id is already a validated live record), so a viewer
      // stepping through a full row costs one record per view, not one collection scan per view.
      const list = s === indexedStore && liveIds?.has(id) ? (() => { try { return readStories(s, [id]); } catch { return null; } })() : read(s);
      const found = list?.find((e) => e.authorAci === aci && e.timestamp === timestamp && e.expiresAt > ports.now() && !e.viewed);
      if (!found) return false;
      // Only the viewed flag flips: identities and order are unchanged, so rows the viewer already bound stay current
      // (recordVersion is not moved) and read the flag through `marked`. The list revision still moves once.
      await s.put(storiesNamespace, id, { format: storiesFormat, ...found, viewed: true });
      if (s === indexedStore) marked.add(id);
      revision++;
      return true;
    }),
    viewerRow: (rowRef: string) => {
      const owner = ports.store(), now = ports.now();
      const list = !stopped && owner && on(owner) ? read(owner) : null;
      if (!owner || !list) return null;
      const atVersion = recordVersion, atGeneration = generation;
      const refs = new Map<string, string>();
      const admitted = new Map<string, boolean>();
      const policy = readStoryPolicy(owner);
      if (!policy) return null;
      const entries = list.filter((e) => {
        if (e.expiresAt <= now) return false;
        const key = rowKey(e);
        const opaque = refs.get(key) ?? ref(key);
        refs.set(key, opaque);
        if (opaque !== rowRef) return false;
        if (!admitted.has(e.authorAci)) admitted.set(e.authorAci, admits(policy, e.authorAci, e.groupId, ports.members) === null);
        return admitted.get(e.authorAci);
      }).sort((a, b) => a.timestamp - b.timestamp || a.authorAci.localeCompare(b.authorAci));
      const first = entries[0];
      if (!first) return null;
      try {
        const titles = ports.titles ? ports.titles(owner) : titlesFrom(policy.applied);
        const name = first.groupId === null ? titles.direct.get(first.authorAci) : titles.groups.get(first.groupId);
        const expiresAt = Math.min(...entries.map((entry) => entry.expiresAt));
        const policyCurrent = ports.viewerPolicyCurrent?.();
        return { owner, now: () => ports.now(), name: name ?? 'Unknown', entries,
          get viewed() { return entries.map((entry) => entry.viewed || marked.has(storyRecordId(entry.authorAci, entry.timestamp)) ? '1' : '0').join(''); },
          current: (index: number) => !stopped && generation === atGeneration && recordVersion === atVersion
            && ports.store() === owner && ports.now() < expiresAt && on(owner) && !!entries[index]
            && !ports.titles && policyCurrent?.() === true };
      } catch { return null; }
    },
    list: () => snapshot()?.rows ?? [],
    snapshot,
    revision: () => revision,
    stored: () => { const s = ports.store(); return s ? read(s) : null; },
    sweep: () => serial(sweep),
    start: async () => { stopped = false; generation++; await service.sweep(); },
    stop: () => { stopped = true; generation++; cancel?.(); cancel = null; ports.changed?.(); },
    settled: async () => { await queue.catch(() => undefined); },
  });
  return service;
}
