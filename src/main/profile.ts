import { signedUrl } from './attachments-codec.js';
import type { SignedTransfer } from './attachment-ports.js';
import type { DeviceStore } from './device-store.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { MediaDecoder, MediaThumb } from './media-decoder.js';
import { thumbEdge } from './media-decoder.js';
import { avatarMaxSealedBytes, canonicalBase64, profileCodec, profileKey } from './profile-codec.js';
import { readApplied, type SyncStore } from './sync.js';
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
export function phoneLabels(conversations: NonNullable<ReturnType<typeof readApplied>>['conversations']) {
  const labels = new Map<string, string>();
  for (const { kind, recipientAci, title } of conversations) {
    if (kind === 'direct' && recipientAci && title && !labels.has(recipientAci)) labels.set(recipientAci, title);
  }
  return labels;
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
  const names = new Map<string, { token: symbol; name: string }>();
  let nameStore: SyncStore | null = null;
  let revision = 0, lastReconnect = -Infinity, running: Promise<void> | null = null, active: Job | null = null;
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
    return previous?.learned ? previous.key : readApplied(r.store)?.contacts.find((c) => c.aci === aci)?.profileKey;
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
    if (previous?.displayKey === key && previous.updatedAt === wire.updatedAt) return 'unchanged';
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
      return changed ? 'updated' : 'unchanged';
    });
  }
  async function drain() {
    while (jobs.size && !stop.signal.aborted) {
      const next = [...jobs].find(([, job]) => job.urgent) ?? jobs.entries().next().value;
      if (!next) return;
      const [aci, job] = next;
      active = job;
      job.repeat = false;
      const r = ready();
      const outcome = r ? await resolveProfile(r, aci).catch(() => 'unavailable' as const) : 'stopped';
      active = null;
      if (job.repeat && !stop.signal.aborted) continue;
      jobs.delete(aci);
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
      existing.urgent ||= urgent;
      existing.repeat ||= repeat && existing === active;
      return existing.promise;
    }
    let resolve!: Resolve;
    const promise = new Promise<ProfileOutcome>((done) => { resolve = done; });
    jobs.set(aci, { promise, resolve, urgent, repeat: false });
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
    refreshOwn(): Promise<ProfileOutcome> {
      const r = ready();
      return r ? enqueue(r.ctx.aci, true, true) : Promise.resolve('stopped');
    },
    async refreshKnown(reason: 'launch' | 'snapshot' | 'reconnect'): Promise<void> {
      const r = ready();
      if (!r) return;
      const now = ports.monotonic();
      if (reason === 'reconnect' && now - lastReconnect < reconnectInterval) return;
      if (reason === 'reconnect') lastReconnect = now;
      try {
        const contacts = readApplied(r.store)?.contacts ?? [];
        const keyed = contacts.filter((c) => {
          if (c.aci === r.ctx.aci) return false;
          try { return c.profileKey || readRecord(r.store, c.aci)?.learned; } catch { return false; }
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
      jobs.clear();
      await writes;
    },
  });
}

export type Profiles = ReturnType<typeof createProfiles>;
