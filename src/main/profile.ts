import { signedUrl } from './attachments-codec.js';
import type { SignedTransfer } from './attachment-ports.js';
import type { DeviceStore } from './device-store.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { MediaDecoder, MediaThumb } from './media-decoder.js';
import { thumbEdge } from './media-decoder.js';
import { avatarMaxSealedBytes, canonicalBase64, profileCodec, profileKey } from './profile-codec.js';
import { linkedStateRecordId, readApplied, syncNamespace, type AppliedState, type SyncStore } from './sync.js';
import { isLowerUuid } from './sync-codec.js';
import type { DeviceAuth } from './unlink.js';

const format = 'msgr-profile/1';
const recordId = (aci: string) => `profile/${aci}`;
const reconnectInterval = 60_000;
const avatarDeadlineMs = 20_000;
export const profileResponseLimit = 16_384;
export type ProfileDisplay = Readonly<{ name: string; about: string; avatar: MediaThumb | null }>;
type StoredAvatar = Readonly<{ width: number; height: number; rgba: string }>;
type Record = Readonly<{ format: typeof format; key: string; learned: boolean; displayKey: string | null; updatedAt: string | null;
  name: string; about: string; avatar: StoredAvatar | null }>;
type Ready = { store: SyncStore; ctx: Extract<LinkedDeviceContext, { state: 'ready-for-initial-sync' }> };
export type ProfileOutcome = 'updated' | 'unchanged' | 'unavailable' | 'transport' | 'decrypt' | 'decode' | 'stopped';
type Resolve = (outcome: ProfileOutcome) => void;
type Job = { promise: Promise<ProfileOutcome>; resolve: Resolve; urgent: boolean; repeat: boolean };

interface ProfilePorts {
  store(): (SyncStore & Partial<Pick<DeviceStore, 'recordToken'>>) | null;
  context(): LinkedDeviceContext;
  get(auth: DeviceAuth, aci: string, signal: AbortSignal): Promise<{ status: number; body: Uint8Array }>;
  transfer: Pick<SignedTransfer, 'get'>;
  media: Pick<MediaDecoder, 'prepare'>;
  monotonic(): number;
}

export function httpsProfile(send: (method: 'GET', path: string, auth: DeviceAuth, body: undefined, signal: AbortSignal) =>
  Promise<{ status: number; body: Uint8Array }>): ProfilePorts['get'] {
  return (auth, aci, signal) => {
    if (!isLowerUuid(aci)) return Promise.reject(new Error('profile unavailable'));
    return send('GET', `/v1/profile/${aci}`, auth, undefined, signal);
  };
}

export const displayName = (name?: string | null, username?: string | null, contact?: string | null) => name || username || contact || 'Unknown';
/**
 * MSGR-18.6-DESKTOP: THE displayed-name precedence for a contact, which every surface reads (chats.ts rows / picker / requests /
 * group member names, and through their titles the conversation header, contact profile, notifications, quotes and safety copy;
 * main.ts's profileName port for sync.ts / stories.ts): this account's private nickname, then the decrypted profile name, then
 * the known username, then the synced title, else Unknown. Never an aci or phone number.
 */
export const displayedName = (nickname?: string | null, name?: string | null, username?: string | null, contact?: string | null) =>
  displayName(nickname || name, username, contact);
export function phoneLabels(conversations: NonNullable<ReturnType<typeof readApplied>>['conversations']) {
  const labels = new Map<string, string>();
  for (const { kind, recipientAci, title } of conversations) {
    if (kind === 'direct' && recipientAci && title && !labels.has(recipientAci)) labels.set(recipientAci, title);
  }
  return labels;
}
type Contacts = AppliedState['contacts'];
/** MSGR-11.204-DESKTOP nit 5: one aci -> username map per applied state read (first contact wins, as find() did). */
const usernames = new WeakMap<Contacts, ReadonlyMap<string, string | undefined>>();
function usernameOf(contacts: Contacts, aci: string) {
  let names = usernames.get(contacts);
  if (!names) {
    const built = new Map<string, string | undefined>();
    for (const c of contacts) if (!built.has(c.aci)) built.set(c.aci, c.username);
    usernames.set(contacts, names = built);
  }
  return names.get(aci);
}
/**
 * sync.ts's conversationTitle port (main.ts): Note to Self keeps its label; a direct chat is the profile name, else the
 * contact's username, else the synced title. sync.status() titles every accepted conversation on each poll over ONE state
 * object, so the contacts are walked once per read, never once per conversation (MSGR-11.204-DESKTOP nit 5).
 */
export function conversationTitle(name: (aci: string) => string | undefined) {
  return (row: AppliedState['conversations'][number], state: Pick<AppliedState, 'contacts'>): string => {
    if (row.kind === 'noteToSelf') return row.title || 'Note to Self';
    const aci = row.recipientAci;
    return aci ? displayName(name(aci), usernameOf(state.contacts, aci), row.title) : displayName(row.title);
  };
}
/**
 * MSGR-11.204-DESKTOP nit 2: the applied snapshot's contacts and their aci -> profileKey, read and validated (readApplied:
 * a structured copy, a stringify and decodeLinkedState) once per committed snapshot record, keyed on its record token. A
 * store without record tokens (an injected reader) is read afresh, as before.
 */
type Snapshot = Readonly<{ token: symbol | undefined; contacts: Contacts; keys: ReadonlyMap<string, string> }>;
const snapshots = new WeakMap<object, Snapshot>();
function appliedContacts(store: SyncStore): Snapshot {
  const token = store.recordToken?.(syncNamespace, linkedStateRecordId), cached = snapshots.get(store);
  if (token !== undefined && cached?.token === token) return cached;
  snapshots.delete(store);
  const contacts = readApplied(store)?.contacts ?? [];
  const keys = new Map<string, string>();
  for (const c of contacts) if (c.profileKey && !keys.has(c.aci)) keys.set(c.aci, c.profileKey);
  const snapshot = { token, contacts, keys };
  if (token !== undefined) snapshots.set(store, snapshot);
  return snapshot;
}
const object = (v: unknown): v is { [key: string]: unknown } => typeof v === 'object' && v !== null && !Array.isArray(v);
const closed = (v: { [key: string]: unknown }, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));
const edge = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= thumbEdge;
const version = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 4096;
const displayText = (v: unknown, max: number): v is string => typeof v === 'string' && Buffer.byteLength(v) <= max
  && !v.includes('\0') && Buffer.from(v).toString() === v;

function readRecord(store: SyncStore, aci: string): Record | null {
  const raw = store.get('inbox', recordId(aci));
  if (raw === undefined) return null;
  if (object(raw) && closed(raw, ['format', 'key', 'learned', 'displayKey', 'updatedAt', 'name', 'about', 'avatar'])
    && raw.format === format && profileKey(raw.key) && typeof raw.learned === 'boolean'
    && displayText(raw.name, 128) && displayText(raw.about, 512)
    && (raw.updatedAt === null ? raw.displayKey === null && raw.name === '' && raw.about === '' && raw.avatar === null
      : version(raw.updatedAt) && profileKey(raw.displayKey) && raw.name !== '')
    && (raw.avatar === null || (object(raw.avatar) && closed(raw.avatar, ['width', 'height', 'rgba'])
      && edge(raw.avatar.width) && edge(raw.avatar.height) && canonicalBase64(raw.avatar.rgba, raw.avatar.width * raw.avatar.height * 4)))) {
    return raw as Record;
  }
  throw new Error('profile unavailable');
}

function relayProfile(bytes: Uint8Array) {
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!object(raw) || !closed(raw, ['nameCiphertext', 'aboutCiphertext', 'identityKey', 'updatedAt',
    ...(object(raw) && Object.hasOwn(raw, 'avatarUrl') ? ['avatarUrl'] : [])])
    || typeof raw.nameCiphertext !== 'string' || typeof raw.aboutCiphertext !== 'string' || typeof raw.identityKey !== 'string'
    || !version(raw.updatedAt) || (raw.avatarUrl != null && !signedUrl(raw.avatarUrl))) throw new Error('profile unavailable');
  return { name: raw.nameCiphertext, about: raw.aboutCiphertext, updatedAt: raw.updatedAt,
    avatarUrl: typeof raw.avatarUrl === 'string' ? raw.avatarUrl : null };
}

const empty = (key: string, learned: boolean): Record =>
  ({ format, key, learned, displayKey: null, updatedAt: null, name: '', about: '', avatar: null });

export function createProfiles(ports: ProfilePorts) {
  const stop = new AbortController(), jobs = new Map<string, Job>();
  // MSGR-11.204-DESKTOP nit 6: the queued urgent jobs' acis in the order they became urgent, so drain() never copies the queue.
  const urgentJobs = new Set<string>();
  // MSGR-11.204-DESKTOP nit 7: each contact's last settled resolve (monotonic time and the key it used), for snapshot sweeps.
  const fresh = new Map<string, { at: number; key: string }>();
  const names = new Map<string, { token: symbol; name: string }>();
  let nameStore: SyncStore | null = null;
  let revision = 0, lastReconnect = -Infinity, lastOwnSync = -Infinity, running: Promise<void> | null = null, active: Job | null = null;
  let writes = Promise.resolve();

  function ready(): Ready | null {
    if (stop.signal.aborted) return null;
    const store = ports.store(), ctx = ports.context();
    return store && ctx.state === 'ready-for-initial-sync' ? { store, ctx } : null;
  }
  function current(r: Ready) {
    const now = ready();
    return now?.store === r.store && now.ctx.aci === r.ctx.aci && now.ctx.deviceId === r.ctx.deviceId;
  }
  function write<T>(work: () => Promise<T>): Promise<T> {
    const result = writes.then(work);
    writes = result.then(() => undefined, () => undefined);
    return result;
  }
  function keyFor(r: Ready, aci: string, previous: Record | null) {
    if (aci === r.ctx.aci) {
      const own = r.ctx.profileKey();
      try { return own ? Buffer.from(own).toString('base64') : undefined; }
      finally { own?.fill(0); }
    }
    return previous?.learned ? previous.key : appliedContacts(r.store).keys.get(aci);
  }
  /** The relay answered for this key and the record now shows it. */
  function settled(aci: string, key: string, outcome: ProfileOutcome): ProfileOutcome {
    fresh.set(aci, { at: ports.monotonic(), key });
    return outcome;
  }
  async function resolveProfile(r: Ready, aci: string): Promise<ProfileOutcome> {
    const previous = readRecord(r.store, aci), key = keyFor(r, aci, previous);
    if (!key) return 'unavailable';
    let wire: ReturnType<typeof relayProfile>;
    try {
      const answer = await ports.get(r.ctx.deviceAuth(), aci, stop.signal);
      if (answer.status !== 200) return 'transport';
      wire = relayProfile(answer.body);
    } catch { return 'transport'; }
    if (!current(r)) return 'stopped';
    if (previous?.displayKey === key && previous.updatedAt === wire.updatedAt) return settled(aci, key, 'unchanged');
    const rawKey = Buffer.from(key, 'base64');
    let jpeg: Buffer | null = null, name: string, about: string;
    try {
      name = profileCodec.openText(rawKey, 'name', wire.name);
      about = profileCodec.openText(rawKey, 'about', wire.about);
      if (wire.avatarUrl) {
        let sealed: Buffer;
        try { sealed = await ports.transfer.get(wire.avatarUrl, avatarMaxSealedBytes, AbortSignal.any([stop.signal, AbortSignal.timeout(avatarDeadlineMs)])); }
        catch { return 'transport'; }
        if (!current(r)) return 'stopped';
        jpeg = profileCodec.openAvatar(rawKey, sealed);
      }
    } catch { return 'decrypt'; }
    finally { rawKey.fill(0); }
    let avatar: StoredAvatar | null = null;
    if (jpeg) {
      try {
        const result = await ports.media.prepare(jpeg);
        if (!result.ok || result.format !== 'jpeg' || !result.thumb) return 'decode';
        const { width, height, rgba } = result.thumb;
        if (!edge(width) || !edge(height) || !(rgba instanceof Uint8Array) || rgba.length !== width * height * 4) return 'decode';
        avatar = { width, height, rgba: Buffer.from(rgba).toString('base64') };
      } catch { return 'decode'; }
      finally { jpeg.fill(0); }
    }
    return write(async () => {
      if (!current(r)) return 'stopped';
      const latest = readRecord(r.store, aci);
      if (keyFor(r, aci, latest) !== key) {
        if (active) active.repeat = true;
        return 'unchanged';
      }
      const changed = latest?.name !== name || latest.about !== about || JSON.stringify(latest.avatar) !== JSON.stringify(avatar);
      await r.store.put('inbox', recordId(aci), { format, key, learned: latest?.learned ?? false, displayKey: key,
        updatedAt: wire.updatedAt, name, about, avatar });
      if (!current(r)) return 'stopped';
      if (changed) revision++;
      return settled(aci, key, changed ? 'updated' : 'unchanged');
    });
  }
  async function drain() {
    while (jobs.size && !stop.signal.aborted) {
      const urgent = urgentJobs.values().next();
      const next: [string, Job] | undefined = urgent.done ? jobs.entries().next().value : [urgent.value, jobs.get(urgent.value) as Job];
      if (!next) return;
      const [aci, job] = next;
      active = job;
      job.repeat = false;
      const r = ready();
      const outcome = r ? await resolveProfile(r, aci).catch(() => 'unavailable' as const) : 'stopped';
      active = null;
      if (job.repeat && !stop.signal.aborted) continue;
      jobs.delete(aci); urgentJobs.delete(aci);
      job.resolve(stop.signal.aborted ? 'stopped' : outcome);
    }
  }
  function kick() {
    if (running || !jobs.size || stop.signal.aborted) return;
    running = Promise.resolve().then(drain).finally(() => { running = null; kick(); });
  }
  function enqueue(aci: string, urgent: boolean, repeat = false): Promise<ProfileOutcome> {
    if (stop.signal.aborted || !isLowerUuid(aci)) return Promise.resolve('stopped');
    const existing = jobs.get(aci);
    if (existing) {
      if (urgent && !existing.urgent) urgentJobs.add(aci);
      existing.urgent ||= urgent;
      existing.repeat ||= repeat && existing === active;
      return existing.promise;
    }
    let resolve!: Resolve;
    const promise = new Promise<ProfileOutcome>((done) => { resolve = done; });
    jobs.set(aci, { promise, resolve, urgent, repeat: false });
    if (urgent) urgentJobs.add(aci);
    kick();
    return promise;
  }
  return Object.freeze({
    revision: () => revision,
    name(aci: string): string | undefined {
      try {
        const store = ports.store();
        if (stop.signal.aborted || !store || !isLowerUuid(aci)) return undefined;
        if (store !== nameStore) { names.clear(); nameStore = store; }
        const id = recordId(aci), cached = names.get(aci);
        if (cached && cached.token === store.recordToken?.('inbox', id)) return cached.name;
        names.delete(aci);
        const name = readRecord(store, aci)?.name;
        const token = name && store.recordToken?.('inbox', id);
        if (name && token) names.set(aci, { token, name });
        return name;
      }
      catch { return undefined; }
    },
    display(aci: string): ProfileDisplay | null {
      try {
        const r = ready(), saved = r && isLowerUuid(aci) ? readRecord(r.store, aci) : null;
        if (!saved?.name) return null;
        const avatar = saved.avatar && { ...saved.avatar, rgba: Buffer.from(saved.avatar.rgba, 'base64') };
        return { name: saved.name, about: saved.about, avatar };
      } catch { return null; }
    },
    async learned(aci: string, supplied: string): Promise<void> {
      const r = ready(), key = profileKey(supplied);
      if (!r || !key || !isLowerUuid(aci) || aci === r.ctx.aci) return;
      // Resolve only when owed: a new key, or one no successful resolve has displayed yet (so a failed first try is retried).
      const none = { needed: false, changed: false };
      const { needed, changed } = await write(async () => {
        if (!current(r)) return none;
        const previous = readRecord(r.store, aci);
        if (previous?.learned && previous.key === key) return { needed: previous.displayKey !== key, changed: false };
        await r.store.put('inbox', recordId(aci), { ...(previous ?? empty(key, true)), key, learned: true });
        return { needed: previous?.key !== key || previous?.displayKey !== key, changed: previous?.key !== key };
      }).catch(() => none);
      if (needed && current(r)) void enqueue(aci, true, changed);
    },
    /**
     * Link and launch refresh at once. MSGR-11.204-DESKTOP nit 1: `sentSync` (account-sync.ts, every text this account sends
     * from another own device) carries no profile-change signal (its profileKey is optional and repeats the same key), so it
     * refreshes at most once per reconnectInterval on the monotonic clock; a text inside the interval joins any queued own
     * job or asks nothing.
     */
    refreshOwn(reason?: 'sentSync'): Promise<ProfileOutcome> {
      const r = ready();
      if (!r) return Promise.resolve('stopped');
      if (reason === 'sentSync') {
        const now = ports.monotonic();
        if (now - lastOwnSync < reconnectInterval) return jobs.get(r.ctx.aci)?.promise ?? Promise.resolve('unchanged');
        lastOwnSync = now;
      }
      return enqueue(r.ctx.aci, true, true);
    },
    async refreshKnown(reason: 'launch' | 'snapshot' | 'reconnect'): Promise<void> {
      const r = ready();
      if (!r) return;
      const now = ports.monotonic();
      if (reason === 'reconnect' && now - lastReconnect < reconnectInterval) return;
      if (reason === 'reconnect') lastReconnect = now;
      try {
        const contacts = appliedContacts(r.store).contacts;
        // MSGR-11.204-DESKTOP nit 7: snapshotApplied sweeps after EVERY applied snapshot, so one skips a contact this
        // resolver settled within reconnectInterval under the key it would use now (a new or re-keyed contact still goes).
        // MSGR-11.204-DESKTOP: declined for 'launch' — main.ts sweeps at launch once per composed resolver (a fresh `fresh`
        // map), so there is no repeat to throttle, and the first sweep after opening must always run.
        const keyed = contacts.filter((c) => {
          if (c.aci === r.ctx.aci) return false;
          try {
            const record = readRecord(r.store, c.aci), key = record?.learned ? record.key : c.profileKey;
            const seen = fresh.get(c.aci);
            return Boolean(key) && !(reason === 'snapshot' && seen !== undefined && seen.key === key && now - seen.at < reconnectInterval);
          } catch { return false; }
        });
        await Promise.all(keyed
          .map((c) => enqueue(c.aci, false)));
      } catch { /* unreadable snapshot or profile */ }
    },
    async stop(): Promise<void> {
      stop.abort();
      names.clear(); nameStore = null;
      for (const job of jobs.values()) if (job !== active) job.resolve('stopped');
      await running;
      jobs.clear(); urgentJobs.clear(); fresh.clear();
      await writes;
    },
  });
}

export type Profiles = ReturnType<typeof createProfiles>;
