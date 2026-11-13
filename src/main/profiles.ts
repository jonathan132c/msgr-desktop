import { randomBytes } from 'node:crypto';
import type { ChatsStore } from './chats.js';
import type { DeviceStore } from './device-store.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import { imageKind, thumbEdge, type MediaDecoder, type MediaThumb } from './media-decoder.js';
import { onboardingNamespace, onboardingRecordId } from './onboarding.js';
import { profileCodec, profileAvatarMaxBytes, type ProfileCodec } from './profile-codec.js';
import type { ProfileObjects, ProfileRoutes } from './profile-ports.js';
import { isLowerUuid, strictBase64 } from './sync-codec.js';
import { linkedStateRecordId, readApplied, syncNamespace } from './sync.js';
import { currentUsername } from './username.js';

/** Only available phone-synced values participate. This never creates a contact, discovery match or group member. */
export function profileDisplayName(profile: string | null | undefined, username: string | null | undefined, contact: string | null | undefined): string {
  return [profile, username, contact].find((v): v is string => typeof v === 'string' && v.trim() !== '') ?? '';
}
/** Delivery calls this after initial sync settles. Unchanged envelopes must not clone or validate the whole snapshot. */
export function createSyncedProfilesRefresh(store: () => Pick<DeviceStore, 'get' | 'revision'> | null, refreshKnown: () => Promise<void>): () => void {
  let previous: { store: Pick<DeviceStore, 'get' | 'revision'>; revision: number; snapshot: string } | null = null;
  return () => {
    try {
      const current = store();
      if (!current) { previous = null; return; }
      // Tokens belong to one open store and one record, independently of profile-cache or sync-progress writes.
      const revision = current.revision(syncNamespace, linkedStateRecordId);
      if (previous?.store === current && previous.revision === revision) return;
      const applied = readApplied(current), snapshot = applied ? JSON.stringify(applied.applied) : '';
      const changed = snapshot !== '' && (previous?.store !== current || previous?.snapshot !== snapshot);
      previous = { store: current, revision, snapshot };
      if (changed) void refreshKnown();
    } catch { /* unavailable state never starts a lookup; a later delivery may retry */ }
  };
}
export const profileCacheFormat = 'msgr-private-profile/1';
export const profileCacheId = (aci: string) => `private-profile/${aci}`;
type Cached = { format: typeof profileCacheFormat; key: string; name: string; about: string; version: string;
  avatar: string; avatarVersion: string; pictureRef: string };
export type ProfilePerson = Readonly<{ name: string; about: string; pictureRef: string }>;
export type ProfileOutcome = 'updated' | 'unavailable' | 'transport' | 'decrypt' | 'decoder' | 'store' | 'stopped';
export interface ProfilesPorts {
  store(): ChatsStore | null;
  context(): LinkedDeviceContext;
  routes: ProfileRoutes;
  objects: ProfileObjects;
  media: Pick<MediaDecoder, 'prepare'>;
  /** The production composition uses profileCodec. Tests may observe the same codec at this native seam. */
  codec?: ProfileCodec;
}
export interface Profiles {
  /** ONLY authorized decrypted peer text calls this. It does not wait for the remote profile on the message lane. */
  learn(aci: string, profileKey: string): Promise<ProfileOutcome>;
  refresh(aci: string): Promise<ProfileOutcome>;
  /** Reusable by the later editor after its publish. Always uses the LINKED context's own key, never a document's key. */
  refreshOwn(): Promise<ProfileOutcome>;
  refreshKnown(): Promise<void>;
  name(aci: string): string | null;
  person(aci: string, contactName?: string): ProfilePerson;
  picture(aci: string, pictureRef: string): Promise<MediaThumb | null>;
  revision(): number;
  outcomes(): Readonly<Record<ProfileOutcome, number>>;
  settled(): Promise<void>;
  stop(): void;
}
const empty = (): Cached => ({ format: profileCacheFormat, key: '', name: '', about: '', version: '', avatar: '', avatarVersion: '', pictureRef: '' });
const validPixels = (t: MediaThumb | null): t is MediaThumb => t !== null && Number.isInteger(t.width) && t.width > 0 && t.width <= thumbEdge
  && Number.isInteger(t.height) && t.height > 0 && t.height <= thumbEdge && t.rgba instanceof Uint8Array && t.rgba.length === t.width * t.height * 4;
/** Cached-name reads work across relaunches and never cause a network operation. */
export function profileNameFromCache(store: ChatsStore, aci: string): string | null {
  try { return isLowerUuid(aci) ? readCached(store, aci).name || null : null; } catch { return null; }
}
function readCached(store: ChatsStore, aci: string): Cached {
  const revision = store.revision?.('inbox', profileCacheId(aci)), previous = validatedProfiles.get(store)?.get(aci);
  if (revision !== undefined && previous?.revision === revision) {
    if (!previous.value) throw new Error('profile cache refused');
    return previous.value;
  }
  const stored = store.get('inbox', profileCacheId(aci)); // Transient store failures are retried, never memoized as corrupt data.
  let value: Cached | null;
  try { value = validateCached(stored); } catch { value = null; }
  if (revision !== undefined) {
    let records = validatedProfiles.get(store);
    if (!records) { records = new Map(); validatedProfiles.set(store, records); }
    records.set(aci, { revision, value });
  }
  if (!value) throw new Error('profile cache refused');
  return value;
}
// Main-process only, weakly scoped to the OPEN store. A record revision is checked before every reuse, including misses.
// Name reads never repeatedly clone/validate/decode the same cached JPEG; only picture() opens its bytes on demand.
const validatedProfiles = new WeakMap<ChatsStore, Map<string, { revision: number; value: Cached | null }>>();
function validateCached(v: unknown): Cached {
  if (v === undefined) return empty();
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('profile cache refused');
  const c = v as Cached;
  if (Object.keys(c).sort().join() !== 'about,avatar,avatarVersion,format,key,name,pictureRef,version' || c.format !== profileCacheFormat
    || typeof c.key !== 'string' || c.key.length !== 44 || !strictBase64(c.key, 32) || typeof c.name !== 'string' || c.name.length > 256 || typeof c.about !== 'string' || c.about.length > 1024
    || typeof c.version !== 'string' || c.version.length > 256 || typeof c.avatarVersion !== 'string' || c.avatarVersion.length > 256
    || typeof c.pictureRef !== 'string' || (c.pictureRef !== '' && !/^[0-9a-f]{32}$/.test(c.pictureRef))
    || typeof c.avatar !== 'string' || c.avatar.length > Math.ceil(profileAvatarMaxBytes / 3) * 4
    || (c.avatar !== '' && !validAvatar(c.avatar))) throw new Error('profile cache refused');
  return Object.freeze({ ...c });
}
const validAvatar = (encoded: string): boolean => {
  const bytes = strictBase64(encoded);
  if (!bytes) return false;
  bytes.fill(0); return true;
};
/** Per-identity jobs; obsolete keys/closed stores cannot commit. All persistent bytes use the managed encrypted store. */
export function createProfiles(ports: ProfilesPorts): Profiles {
  const cipher = ports.codec ?? profileCodec;
  let stopped = false, generation = 0, revision = 0;
  const counts: Record<ProfileOutcome, number> = { updated: 0, unavailable: 0, transport: 0, decrypt: 0, decoder: 0, store: 0, stopped: 0 };
  type Job = { key: string; abort: AbortController; dirty: boolean; promise: Promise<ProfileOutcome> };
  const jobs = new Map<string, Job>(), tasks = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => { tasks.add(p); void p.finally(() => tasks.delete(p)).catch(() => undefined); return p; };
  let lastStore: ChatsStore | null = null;
  const ready = () => {
    const ctx = ports.context(), store = ports.store();
    if (stopped || ctx.state !== 'ready-for-initial-sync' || !store) return null;
    if (lastStore && lastStore !== store) validatedProfiles.delete(lastStore);
    lastStore = store;
    return { ctx, store };
  };
  const read = readCached;
  const cached = (aci: string): Cached | null => { const r = ready(); if (!r || !isLowerUuid(aci)) return null; try { return read(r.store, aci); } catch { return null; } };
  type Names = { usernames: Map<string, string>; titles: Map<string, string>; ownTitle: string; ownUsername: string };
  let names: { store: ChatsStore; revision: number; onboarding: number; value: Names } | null = null;
  const availableNames = (store: ChatsStore): Names => {
    const revision = store.revision?.('profile'), onboarding = store.revision?.(onboardingNamespace, onboardingRecordId);
    if (revision !== undefined && names?.store === store && names.revision === revision && names.onboarding === onboarding) return names.value;
    const state = readApplied(store), titles = new Map<string, string>();
    for (const c of state?.conversations ?? []) if (c.kind === 'direct' && c.recipientAci && !titles.has(c.recipientAci)) titles.set(c.recipientAci, c.title ?? '');
    let ownUsername = '';
    try { ownUsername = currentUsername(store) ?? ''; } catch { /* An unreadable own username must not discard peers' available values. */ }
    const value = { usernames: new Map((state?.contacts ?? []).map((c) => [c.aci, c.username ?? ''])), titles,
      ownTitle: state?.conversations.find((c) => c.kind === 'noteToSelf')?.title ?? '', ownUsername };
    if (revision !== undefined && onboarding !== undefined) names = { store, revision, onboarding, value };
    return value;
  };
  const person = (aci: string, contactName = ''): ProfilePerson => {
    const r = ready(), c = cached(aci);
    let username = '', title = contactName;
    try {
      const value = r ? availableNames(r.store) : null, own = aci === r?.ctx.aci;
      username = (own ? value?.ownUsername : value?.usernames.get(aci)) ?? '';
      title ||= (own ? value?.ownTitle : value?.titles.get(aci)) ?? '';
    } catch { /* fail closed to the already available presentation */ }
    return Object.freeze({ name: profileDisplayName(c?.name, username, title) || 'Unknown', about: c?.about ?? '', pictureRef: c?.pictureRef ?? '' });
  };
  function launch(aci: string, encoded: string): Promise<ProfileOutcome> {
    const r = ready();
    if (!r || !isLowerUuid(aci) || !strictBase64(encoded, 32)) return Promise.resolve('unavailable');
    const previous = jobs.get(aci);
    // A second content/lifecycle notification while a GET is in flight requests ONE trailing refresh. Otherwise a phone
    // edit arriving after that GET's response but before its avatar decode could be lost until the next foreground.
    if (previous?.key === encoded && !previous.abort.signal.aborted) { previous.dirty = true; return previous.promise; }
    previous?.abort.abort();
    const abort = new AbortController(), gen = generation;
    const live = () => {
      const now = ports.context();
      return !stopped && generation === gen && ports.store() === r.store && now.state === 'ready-for-initial-sync'
        && now.aci === r.ctx.aci && now.deviceId === r.ctx.deviceId && !abort.signal.aborted && jobs.get(aci) === job;
    };
    const run = async (): Promise<ProfileOutcome> => {
      await previous?.promise;
      if (!live()) return 'stopped';
      let before: Cached;
      try {
        before = read(r.store, aci);
        // Key learning survives a failed/offline fetch, but never discards the previous usable presentation.
        if (before.key !== encoded) { await r.store.put('inbox', profileCacheId(aci), { ...before, key: encoded, avatarVersion: '' }); }
      } catch { return 'store'; }
      if (!live()) return 'stopped';
      let record;
      try { record = await ports.routes.get(aci, r.ctx.deviceAuth(), abort.signal); } catch { return live() ? 'transport' : 'stopped'; }
      if (!live()) return 'stopped';
      const key = strictBase64(encoded, 32)!;
      let name: string, about: string, sealed: Buffer | undefined, jpeg: Buffer | undefined;
      try {
        let avatar = '', pictureRef = '';
        if (record.avatarUrl) {
          if (before.key === encoded && before.avatarVersion === record.updatedAt && before.avatar !== '') {
            avatar = before.avatar; pictureRef = before.pictureRef;
          } else {
            try { sealed = await ports.objects.get(record.avatarUrl, abort.signal); } catch { return live() ? 'transport' : 'stopped'; }
            if (!live()) return 'stopped';
          }
        }
        // A transport failure above calls neither the codec nor the decoder. Completed bytes that fail authentication
        // below are a distinct decrypt outcome. Nothing is committed until every requested field is usable.
        try { name = cipher.openName(key, record.nameCiphertext); about = cipher.openAbout(key, record.aboutCiphertext); }
        catch { return 'decrypt'; }
        if (sealed) {
          try { jpeg = cipher.openAvatar(key, sealed); } catch { return 'decrypt'; }
          if (imageKind(jpeg) !== 'jpeg') return 'decoder';
          try {
            const result = await ports.media.prepare(jpeg);
            if (!live()) { if (result.ok) { result.bytes.fill(0); result.thumb?.rgba.fill(0); } return 'stopped'; }
            if (!result.ok || result.format !== 'jpeg' || !validPixels(result.thumb) || result.bytes.length > profileAvatarMaxBytes) return 'decoder';
            avatar = Buffer.from(result.bytes).toString('base64'); pictureRef = randomBytes(16).toString('hex');
            result.bytes.fill(0); result.thumb.rgba.fill(0);
          } catch { return live() ? 'decoder' : 'stopped'; }
        }
        if (!live()) return 'stopped';
        const next: Cached = { format: profileCacheFormat, key: encoded, name, about, version: record.updatedAt,
          avatar, avatarVersion: avatar === '' ? '' : record.updatedAt, pictureRef };
        try { await r.store.put('inbox', profileCacheId(aci), next); } catch { return 'store'; }
        if (!live()) return 'stopped';
        revision++;
        return 'updated';
      } finally { key.fill(0); sealed?.fill(0); jpeg?.fill(0); }
    };
    const job: Job = { key: encoded, abort, dirty: false, promise: Promise.resolve<ProfileOutcome>('unavailable') };
    jobs.set(aci, job);
    // Enter on a microtask only after the job is registered (live() must see itself).
    job.promise = track(Promise.resolve().then(async () => {
      let outcome: ProfileOutcome;
      do { job.dirty = false; outcome = await run().catch((): ProfileOutcome => 'store'); counts[outcome]++; } while (job.dirty && live());
      return outcome;
    }).then((outcome) => {
      if (jobs.get(aci) === job) jobs.delete(aci); return outcome;
    }));
    return job.promise;
  }
  const refresh = (aci: string) => {
    const r = ready(); if (!r || !isLowerUuid(aci)) return Promise.resolve<ProfileOutcome>('unavailable');
    let key: string | undefined;
    try { key = read(r.store, aci).key || readApplied(r.store)?.contacts.find((p) => p.aci === aci)?.profileKey; } catch { return Promise.resolve<ProfileOutcome>('store'); }
    return key ? launch(aci, key) : Promise.resolve<ProfileOutcome>('unavailable');
  };
  const refreshOwn = () => {
    const r = ready(); if (!r) return Promise.resolve<ProfileOutcome>('unavailable');
    const key = r.ctx.profileKey(); if (!key) return Promise.resolve<ProfileOutcome>('unavailable');
    try { return launch(r.ctx.aci, key.toString('base64')); } finally { key.fill(0); }
  };
  return Object.freeze({ learn: launch, refresh, refreshOwn, name: (aci: string) => cached(aci)?.name || null, person,
    refreshKnown: () => track((async () => {
      const r = ready(); if (!r) return;
      // Validate the snapshot and index its keys ONCE per sweep, not once per contact. Record revisions let later
      // batches notice a replaced snapshot without reparsing it after unrelated profile/account-state writes.
      const index = () => {
        const revision = r.store.revision?.('profile', linkedStateRecordId), state = readApplied(r.store);
        const keys = new Map((state?.contacts ?? []).map((c) => [c.aci, c.profileKey]));
        for (const g of state?.groups ?? []) for (const m of g.members) if (m.role !== 'pending' && !keys.has(m.aci)) keys.set(m.aci, undefined);
        for (const c of state?.conversations ?? []) if (c.recipientAci && !keys.has(c.recipientAci)) keys.set(c.recipientAci, undefined);
        return { revision, keys };
      };
      let known: ReturnType<typeof index>, acis: string[];
      try {
        known = index(); acis = [...known.keys.keys()].filter((aci) => aci !== r.ctx.aci);
      } catch { return; }
      await refreshOwn();
      // Bound the profile fan-out; local listing itself NEVER starts network activity.
      for (let at = 0; at < acis.length; at += 4) {
        const now = ready();
        if (!now || now.store !== r.store || now.ctx.aci !== r.ctx.aci || now.ctx.deviceId !== r.ctx.deviceId) return;
        try { if (known.revision !== undefined && r.store.revision?.('profile', linkedStateRecordId) !== known.revision) known = index(); } catch { return; }
        await Promise.all(acis.slice(at, at + 4).map((aci) => {
          let key: string | undefined;
          // Re-read each cache at dispatch: a key learned while an earlier batch awaited must supersede the snapshot.
          try { key = read(r.store, aci).key || known.keys.get(aci); } catch { return Promise.resolve<ProfileOutcome>('store'); }
          return key ? launch(aci, key) : Promise.resolve<ProfileOutcome>('unavailable');
        }));
      }
    })()),
    picture: (aci: string, pictureRef: string) => track((async () => {
      const r = ready(), before = cached(aci), gen = generation;
      if (!r || !before || !pictureRef || before.pictureRef !== pictureRef || !before.avatar) return null;
      const bytes = strictBase64(before.avatar); if (!bytes) return null;
      try {
        const result = await ports.media.prepare(bytes), after = cached(aci);
        if (!result.ok) return null;
        result.bytes.fill(0);
        if (stopped || gen !== generation || ports.store() !== r.store || after?.pictureRef !== pictureRef || !validPixels(result.thumb)) { result.thumb?.rgba.fill(0); return null; }
        return result.thumb;
      } catch { return null; } finally { bytes.fill(0); }
    })()),
    revision: () => revision, outcomes: () => Object.freeze({ ...counts }),
    settled: async () => { while (tasks.size) await Promise.allSettled([...tasks]); },
    stop: () => {
      stopped = true; generation++; revision++; names = null;
      if (lastStore) validatedProfiles.delete(lastStore);
      lastStore = null;
      for (const job of jobs.values()) job.abort.abort();
    },
  });
}
