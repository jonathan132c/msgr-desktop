import type { SignedTransfer } from './attachment-ports.js';
import type { DeviceStore } from './device-store.js';
import { linkedDeviceNamespace, linkedDeviceRecordId, type LinkedDeviceContext } from './identity-adapter.js';
import { imageKind, thumbEdge, type MediaThumb } from './media-decoder.js';
import { maxSealedAvatarBytes, profileCodec, profileKeyBytes, type ProfileCodec } from './profile-codec.js';
import type { ProfileClient } from './profile-ports.js';
import { isLowerUuid, strictBase64 } from './sync-codec.js';
import { readApplied } from './sync.js';

/**
 * Encrypted private profiles, resolved and shown (MSGR-15.18-DESKTOP), main process only. A contact's profile reaches this
 * computer the way it reaches the phones (msgr-ios MSGR-2.9-IOS): its 32-byte profileKey arrives only inside encrypted content
 * (a peer text's optional `profileKey`, messages.ts -> learned(); or the phone-synced snapshot's contacts[].profileKey, read
 * from the store by refreshKnown()), then GET /v1/profile/<aci> (profile-ports.ts, device auth) returns ciphertexts only, opened
 * here with THE codec (profile-codec.ts; this module adds no crypto). The avatar ciphertext is fetched over the signed GET
 * (never an Authorization header), opened with the codec in main-process memory, and decoded ONLY by the isolated media worker
 * (the `decode` port: media-decoder.ts prepare, a JPEG only, its <= thumbEdge thumbnail); the opened bytes are zeroed.
 *   - own profile: refreshOwn() fetches GET /v1/profile/<own aci> with the ACCOUNT's profile key (identity-adapter.ts
 *     profileKey(), shared by the phone at link time); the edit piece reuses it after publishing.
 *   - storage: ONE sealed record per account in the encrypted store's per-record inbox namespace, inbox/profile/<aci>
 *     msgr-profile/1 {format, key (base64), updatedAt (the server's opaque version token, equality only) | null, name | null,
 *     about | null, avatar {width, height, rgba (base64)} | null}; it goes with the store by the one wipe. An off-schema record
 *     fails closed: it reads as unreadable (no name, no picture) and is never overwritten.
 *   - failures: ANY open failure (a wrong version, truncated value, bad tag, wrong key), a transport failure or a worker failure
 *     applies NOTHING: the previous name, about and picture stay, and updatedAt is not advanced, so a later trigger retries.
 *     An avatar that is not a JPEG is applied as no picture (the initials stay); a refused JPEG decode keeps the whole previous profile.
 *   - change signal: revision() moves only when a decrypted name, about or picture actually changed; chats-boundary.ts and
 *     search-boundary.ts fold it into the revisions the polling renderer keys on, so a change shows without a restart.
 *   - display name: displayName() is THE fallback: the decrypted profile name, then the synced username, then the phone-synced
 *     conversation label, '' (the renderer's "Unknown") only when none exists. The snapshot has no address-book name field. Contact
 *     discovery stays phone-synced only: no lookup route exists here.
 * Work is serialized, one job at a time (pending triggers for an account coalesce to the latest key, all callers awaiting it);
 * received / own keys run ahead of passive refreshKnown() sweep jobs still waiting. Nothing here logs; no key, name or
 * picture ever leaves the main process except the RGBA the boundary hands the renderer under the media protection.
 */
export const profileNamespace = 'inbox' as const, profileFormat = 'msgr-profile/1';
export const profileRecordId = (aci: string) => `profile/${aci}`;
/** At most this many profile records (one per authorized sender or synced contact; a relay cannot grow it). */
export const maxProfileRecords = 5000;
/** At most this many decoded pictures stay cached; the least recently read one leaves only after pictureIdleReads further reads. */
export const maxCachedPictures = 128, pictureIdleReads = 4096;
export const profileRefusals = Object.freeze(['decrypt', 'offline', 'missing', 'unavailable'] as const);
export type ProfileRefusal = (typeof profileRefusals)[number];
export type ProfileRecord = Readonly<{ key: Buffer; updatedAt: string | null; name: string | null; about: string | null; avatar: MediaThumb | null }>;

/**
 * THE display-name fallback (AC3): profile > username > contact label; '' only when none has a value. The contact-label input
 * is limited to what the phone synced (currently a conversation title; no address-book field exists in the closed wire schema).
 */
export function displayName(profile?: string | null, username?: string | null, contact?: string | null): string {
  for (const v of [profile, username, contact]) if (typeof v === 'string' && v.trim() !== '') return v;
  return '';
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const textOrNull = (v: unknown, max: number) => v === null || (typeof v === 'string' && !v.includes('\u0000') && Buffer.byteLength(v, 'utf8') <= max && Buffer.from(v, 'utf8').toString('utf8') === v);
const dim = (v: unknown) => Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= thumbEdge;
const fields = 'format,key,updatedAt,name,about,avatar';
/** The stored profile of `aci`: null when none; throws on an off-schema record (fail closed, never overwritten). */
export function readProfile(store: Pick<DeviceStore, 'get'>, aci: string, withAvatar = true): ProfileRecord | null {
  const v = store.get(profileNamespace, profileRecordId(aci));
  if (v === undefined) return null;
  const key = isObject(v) ? strictBase64(v.key, profileKeyBytes) : null;
  if (!isObject(v) || Object.keys(v).join() !== fields || v.format !== profileFormat || !key
    || !(v.updatedAt === null || typeof v.updatedAt === 'string' && v.updatedAt.length > 0 && v.updatedAt.length <= 256)
    || !textOrNull(v.name, 128) || v.name === '' || !textOrNull(v.about, 512)) throw new Error('profile record unreadable');
  let avatar: MediaThumb | null = null;
  if (v.avatar !== null) {
    const a = v.avatar;
    if (!isObject(a) || Object.keys(a).join() !== 'width,height,rgba' || !dim(a.width) || !dim(a.height) || typeof a.rgba !== 'string') throw new Error('profile record unreadable');
    const rgba = strictBase64(a.rgba, (a.width as number) * (a.height as number) * 4);
    if (!rgba) throw new Error('profile record unreadable');
    if (withAvatar) avatar = { width: a.width as number, height: a.height as number, rgba }; else rgba.fill(0);
  }
  return Object.freeze({ key, updatedAt: v.updatedAt as string | null, name: v.name as string | null, about: v.about as string | null, avatar });
}
const recordValue = (r: ProfileRecord) => ({ format: profileFormat, key: r.key.toString('base64'), updatedAt: r.updatedAt, name: r.name, about: r.about,
  avatar: r.avatar ? { width: r.avatar.width, height: r.avatar.height, rgba: Buffer.from(r.avatar.rgba.buffer, r.avatar.rgba.byteOffset, r.avatar.rgba.length).toString('base64') } : null });

export interface ProfilePorts {
  /** The open device store, or null (closed, wiping). */
  store(): (Pick<DeviceStore, 'get' | 'put' | 'ids'> & Partial<Pick<DeviceStore, 'version'>>) | null;
  /** The linked-device context (own aci and the account's profile key). */
  context(): LinkedDeviceContext;
  /** GET /v1/profile/<aci> (profile-ports.ts httpsProfiles), or null when unconfigured. */
  client(): ProfileClient | null;
  /** The signed GET of the avatar ciphertext (attachment-ports.ts signedTransfer), or null. */
  transfer(): Pick<SignedTransfer, 'get'> | null;
  /** The isolated media worker's thumbnail of a JPEG (media-decoder.ts prepare); null when it is no decodable image; rejects on a worker failure. */
  decode(jpeg: Uint8Array): Promise<MediaThumb | null>;
  /** THE codec (absent: the production one). */
  codec?: ProfileCodec;
}
export interface Profiles {
  /** A peer's profile key arrived in encrypted content (messages.ts, after authorize-before-decrypt): stored, then resolved. */
  learned(aci: string, profileKey: Uint8Array): Promise<void>;
  /** This account's own profile, with the account's profile key (account-sync.ts: own content changed elsewhere; the edit piece after publishing). */
  refreshOwn(): Promise<void>;
  /** Every phone-synced contact key, plus unresolved stored profiles (launch, reconnect and after a snapshot applies). */
  refreshKnown(): Promise<void>;
  /** The decrypted profile name / about of `aci`, or null. */
  name(aci: string): string | null;
  about(aci: string): string | null;
  /** The decoded picture of `aci` (RGBA, long edge <= thumbEdge), or null. */
  picture(aci: string): MediaThumb | null;
  /** This account's aci when linked (the boundary's Note to Self). */
  own(): string | null;
  /** Moves only when a decrypted name, about or picture changed. */
  revision(): number;
  refusals(): Readonly<Record<ProfileRefusal, number>>;
  settled(): Promise<void>;
  /** Stops permanently and aborts an active signed avatar GET before unlink drains the queue. */
  stop(): void;
}

export function createProfiles(ports: ProfilePorts): Profiles {
  const codec = ports.codec ?? profileCodec;
  let pumping: Promise<void> | null = null, rev = 0, stopped = false;
  const aborts = new AbortController();
  const queued = new Map<string, { work: () => Promise<void>; done: Promise<void>; settle: () => void; urgent: boolean }>(), inFlight = new Set<Promise<unknown>>();
  const lanes = { urgent: [] as string[], passive: [] as string[] };
  const counts = Object.fromEntries(profileRefusals.map((r) => [r, 0])) as Record<ProfileRefusal, number>;
  const ready = () => { const ctx = ports.context(), store = ports.store(); return !stopped && ctx.state === 'ready-for-initial-sync' && store ? { ctx, store } : null; };
  // Picture passes ask for our identity for every row / member (and the media guard). Cache ONLY the validated aci,
  // never the secret-bearing context. A landed linked-record write, store replacement/loss or stop invalidates it.
  let ownCache: { store: NonNullable<ReturnType<ProfilePorts['store']>>; version: number; aci: string | null } | null = null;
  const own = (): string | null => {
    try {
      const store = ports.store();
      if (stopped || !store) { ownCache = null; return null; }
      const version = store.version?.(linkedDeviceNamespace, linkedDeviceRecordId);
      if (version !== undefined && ownCache?.store === store && ownCache.version === version) return ownCache.aci;
      const ctx = ports.context(), aci = ctx.state === 'ready-for-initial-sync' ? ctx.aci : null;
      ownCache = version === undefined ? null : { store, version, aci }; // Unversioned adapters remain read-through.
      return aci;
    } catch { ownCache = null; return null; }
  };
  // The store versions advance only on a landed put: unchanged list/picker polls neither clone the avatar's base64 nor
  // decode it again. Validate the WHOLE record once per version even for a name-only read (a corrupt picture fails closed).
  // Keep metadata for the bounded profile set, but at most maxCachedPictures decoded pictures; never share a cached pixel buffer out.
  // A renderer pass asks the same people in the same order every time, so a plain first-in-first-out (or LRU) set evicts exactly
  // the entry the next lap needs first once more than maxCachedPictures are listed. Instead a hit refreshes the entry's recency,
  // and the least recently used picture is evicted only once it sat unread for pictureIdleReads picture reads; until then the
  // new picture is served uncached, so the cached ones keep hitting on every lap.
  type Cached = { version: number; record: ProfileRecord | null; used?: number };
  let cachedStore: ReturnType<ProfilePorts['store']> = null, pictureReads = 0;
  const metadata = new Map<string, Cached>(), pictures = new Map<string, Cached>();
  const clearCache = () => {
    for (const c of metadata.values()) c.record?.key.fill(0);
    for (const c of pictures.values()) { c.record?.key.fill(0); c.record?.avatar?.rgba.fill(0); }
    metadata.clear(); pictures.clear(); cachedStore = null;
  };
  const read = (aci: string, withAvatar = false): ProfileRecord | null => {
    const store = ports.store();
    if (store !== cachedStore) { clearCache(); cachedStore = store; }
    if (stopped || !store || !isLowerUuid(aci)) return null;
    try {
      const version = store.version?.(profileNamespace, profileRecordId(aci));
      // Unversioned adapters remain read-through: never cache a value whose mutations cannot be observed.
      if (version === undefined) return readProfile(store, aci, withAvatar);
      const used = withAvatar ? ++pictureReads : 0, hit = (withAvatar ? pictures : metadata).get(aci);
      if (hit?.version === version) {
        if (withAvatar) { hit.used = used; pictures.delete(aci); pictures.set(aci, hit); }
        return hit.record;
      }
      const record = readProfile(store, aci, withAvatar);
      if (!metadata.has(aci) && metadata.size >= maxProfileRecords) { clearCache(); cachedStore = store; }
      metadata.set(aci, { version, record: record ? { ...record, avatar: null } : null });
      if (withAvatar) {
        if (!pictures.has(aci) && pictures.size >= maxCachedPictures) {
          const [oldest, entry] = pictures.entries().next().value!;
          if (used - (entry.used ?? 0) <= pictureIdleReads) return record;
          entry.record?.avatar?.rgba.fill(0); pictures.delete(oldest);
        }
        pictures.set(aci, { version, record, used });
      }
      return record;
    } catch { return null; }
  };
  /**
   * A newly learned key replaces pending work; a passive refresh must not replace it with an older stored key. One job runs at a
   * time; a received or own key (replace) runs ahead of every passive sweep job still waiting, so a large refreshKnown() sweep
   * never delays the name a new message's key brings.
   */
  const enqueue = (aci: string, work: () => Promise<void>, replace = true): Promise<void> => {
    if (stopped) return Promise.resolve();
    const pending = queued.get(aci);
    if (pending) {
      if (replace) { pending.work = work; if (!pending.urgent) { pending.urgent = true; lanes.urgent.push(aci); } }
      return pending.done;
    }
    let settle!: () => void;
    const done = new Promise<void>((resolve) => { settle = resolve; });
    queued.set(aci, { work, done, settle, urgent: replace });
    (replace ? lanes.urgent : lanes.passive).push(aci);
    inFlight.add(done); void done.finally(() => inFlight.delete(done));
    if (!pumping) pumping = pump();
    return done;
  };
  async function pump(): Promise<void> {
    await null;
    for (;;) {
      const aci = lanes.urgent.shift() ?? lanes.passive.shift();
      if (aci === undefined) { pumping = null; return; }
      const job = queued.get(aci);
      if (!job) continue; // already run from the other lane (a promoted job), or dropped by stop()
      queued.delete(aci);
      try { if (!stopped) await job.work(); } catch { counts.unavailable++; }
      job.settle();
    }
  }
  /** Writes `next` unless it equals what is stored; moves the revision when something shown changed. */
  async function write(store: Pick<DeviceStore, 'put'>, aci: string, before: ProfileRecord | null, next: ProfileRecord): Promise<void> {
    await store.put(profileNamespace, profileRecordId(aci), recordValue(next));
    const pic = (r: ProfileRecord | null) => (r?.avatar ? `${r.avatar.width}x${r.avatar.height}:${Buffer.from(r.avatar.rgba).toString('base64')}` : '');
    if (before?.name !== next.name || before?.about !== next.about || pic(before) !== pic(next)) rev++;
  }
  const roomFor = (store: Pick<DeviceStore, 'ids'>) => store.ids(profileNamespace).filter((id) => id.startsWith('profile/')).length < maxProfileRecords;
  /** One GET + open + (avatar) fetch/open/decode for `aci` under `key`; applies all of it or nothing. */
  async function resolve(aci: string, key: Buffer): Promise<void> {
    const r = ready(), client = ports.client();
    if (!r) return;
    let before: ProfileRecord | null;
    try { before = readProfile(r.store, aci); } catch { counts.unavailable++; return; } // off-schema: fail closed, never overwritten
    if (!before && !roomFor(r.store)) { counts.unavailable++; return; }
    // The key travels only inside encrypted content: it is recorded (sealed) before any request, so a later trigger can retry.
    const keyed = before?.key.equals(key) ? before : Object.freeze({ key: Buffer.from(key), updatedAt: null, name: before?.name ?? null, about: before?.about ?? null, avatar: before?.avatar ?? null });
    if (keyed !== before) await r.store.put(profileNamespace, profileRecordId(aci), recordValue(keyed));
    if (stopped) return;
    if (!client) { counts.offline++; return; }
    const answer = await client.get(aci);
    if (stopped) return;
    if (answer.kind !== 'found') { counts[answer.kind]++; return; }
    if (keyed.updatedAt !== null && answer.updatedAt === keyed.updatedAt) return; // the same profile as last time
    let name: string, about: string, avatar: MediaThumb | null = null;
    try { name = codec.openName(key, answer.nameCiphertext); about = codec.openAbout(key, answer.aboutCiphertext); } catch { counts.decrypt++; return; }
    if (answer.avatarUrl !== null) {
      const transfer = ports.transfer();
      if (!transfer) { counts.offline++; return; }
      let sealed: Buffer, jpeg: Buffer;
      try { sealed = await transfer.get(answer.avatarUrl, maxSealedAvatarBytes, aborts.signal); } catch { if (!stopped) counts.offline++; return; }
      if (stopped) { sealed.fill(0); return; }
      try { jpeg = codec.openAvatar(key, sealed); } catch { counts.decrypt++; return; } finally { sealed.fill(0); }
      try {
        if (imageKind(jpeg.subarray(0, 16)) === 'jpeg') {
          avatar = await ports.decode(jpeg);
          if (!avatar) { counts.unavailable++; return; }
        }
      } catch { counts.unavailable++; return; } finally { jpeg.fill(0); }
    }
    const now = ready();
    if (!now || stopped || now.store !== r.store || now.ctx.aci !== r.ctx.aci) return;
    await write(now.store, aci, before, Object.freeze({ key: Buffer.from(key), updatedAt: answer.updatedAt, name, about, avatar }));
  }
  return Object.freeze({
    learned: (aci: string, profileKey: Uint8Array) => {
      if (!isLowerUuid(aci) || !(profileKey instanceof Uint8Array) || profileKey.length !== profileKeyBytes) return Promise.resolve();
      const key = Buffer.from(profileKey);
      return enqueue(aci, () => resolve(aci, key)).finally(() => key.fill(0));
    },
    refreshOwn: () => {
      const r = ready(), key = r?.ctx.profileKey() ?? null;
      if (!r || !key) return Promise.resolve();
      const aci = r.ctx.aci;
      return enqueue(aci, () => resolve(aci, key)).finally(() => key.fill(0));
    },
    refreshKnown: async () => {
      const r = ready();
      if (!r) return;
      let contacts: readonly { aci: string; profileKey?: string }[] = [];
      try { contacts = readApplied(r.store)?.contacts ?? []; } catch { contacts = []; }
      const keys = new Map<string, Buffer>();
      // Retry unresolved records, and refresh every keyed synced contact even when already resolved: a phone snapshot or
      // reconnect can follow a profile edit without another peer text. A message-learned (stored) key wins over the snapshot's.
      for (const id of r.store.ids(profileNamespace)) {
        const aci = id.startsWith('profile/') ? id.slice('profile/'.length) : '', stored = read(aci);
        if (stored && stored.updatedAt === null) keys.set(aci, Buffer.from(stored.key));
      }
      for (const c of contacts) {
        const stored = read(c.aci), synced = strictBase64(c.profileKey, profileKeyBytes);
        if (synced && !keys.has(c.aci)) keys.set(c.aci, stored ? Buffer.from(stored.key) : synced);
        if (synced && keys.get(c.aci) !== synced) synced.fill(0);
      }
      await Promise.all([...keys].map(([aci, key]) => enqueue(aci, async () => {
        const now = ready();
        if (!now || now.store !== r.store || now.ctx.aci !== r.ctx.aci) return;
        // A received-key job may already be running, with its first put still pending when this passive refresh was
        // scheduled. Re-read AFTER that job settles: its newly persisted key wins over the older scheduling snapshot too.
        const stored = readProfile(now.store, aci, false);
        try { await resolve(aci, stored?.key ?? key); } finally { stored?.key.fill(0); }
      }, false).finally(() => key.fill(0))));
    },
    name: (aci: string) => read(aci)?.name ?? null,
    about: (aci: string) => read(aci)?.about ?? null,
    picture: (aci: string) => { const a = read(aci, true)?.avatar; return a ? { width: a.width, height: a.height, rgba: Uint8Array.from(a.rgba) } : null; },
    own,
    revision: () => rev,
    refusals: () => Object.freeze({ ...counts }),
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    stop: () => {
      stopped = true; aborts.abort();
      for (const job of queued.values()) job.settle(); // a waiting job never runs now; its callers stop waiting
      queued.clear(); lanes.urgent.length = 0; lanes.passive.length = 0; clearCache(); ownCache = null;
    },
  });
}
