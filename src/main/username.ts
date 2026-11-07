import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { UsernameSync } from './account-sync-codec.js';
import { syncedUsername } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import { maxNicknameInput, nicknamePattern, readOnboardingRecord, usernamePattern } from './onboarding.js';
import { encodeQr, qrRows } from './qr.js';
import { readApplied, type SyncStore } from './sync.js';
import { maxLinkCiphertextBytes, type UsernameChangeClient, type UsernameLinkClient } from './username-ports.js';

/**
 * Settings > Username (MSGR-16.4-DESKTOP), main process only. The behavior of record is msgr-ios UsernameModel (MSGR-4.9-IOS);
 * the link is the opaque MSGR-2.4-SERVER link the ticket asks for.
 *   - status(): this account's username (nickname + the read-only .NN suffix), and the CURRENT opaque link with its QR matrix.
 *     The username is, in order: the converged account-state `username` key (a usernameSync, local or from another computer),
 *     the phone-synced settings.username, the finished onboarding record (onboarding.ts) — so a later snapshot never brings an
 *     older name back. Read-only, except that a missing or stale link (another username) is minted in the background
 *     (serialized, at most one in flight, retried no sooner than linkRetryMs after a failure).
 *   - check(nickname): the nickname rule first (no request when invalid), the current nickname answers `current` (no request),
 *     else ONE reserve through the injected client. Every check drops the pending reservation first (iOS: "editing the field
 *     drops the pending reservation"); only the NEWEST check's reservation is kept, in memory, bound to its store.
 *   - change(username): confirms exactly that reservation; a 410 re-reserves the SAME nickname once and confirms that (as the
 *     phone does; the discriminator may change, so the answer carries the username that stuck); a second 410 is `expired`.
 *     Confirmed: ONE usernameSync through account-sync.ts emit (applied locally first, then one sealed own-device send), then a
 *     fresh link (the server revokes the old one on a username change).
 *   - resetLink(): a fresh key and ONE POST /v1/accounts/username/link; the server REPLACES the link id, so the prior link
 *     resolves 404 from then on. copyLink(): the stored link (never anything derived from the device credentials) through the
 *     injected clipboard port, cleared after copyExpiryMs if it still holds that link (iOS: 60 s).
 * The link is <server origin>/u/#<linkId>.<key>: the username sealed with AES-256-GCM (node:crypto; metadata crypto like
 * diagnostics-crypto.ts, never message crypto) under a fresh random 32-byte key, nonce(12) || ciphertext || tag(16), sent as
 * unpadded base64url; the key travels only in the URL fragment, which no resolver sends to the server. It is ONE sealed
 * inbox/username-link record msgr-username-link/1 {format, username, linkId, key, mintedAt}, reused across relaunches so a
 * shared link is never silently invalidated, and wiped with the store. An off-schema record fails closed: no link, never
 * overwritten (reset refuses). Nothing here logs a name, link or key.
 */
export const usernameLinkNamespace = 'inbox', usernameLinkRecordId = 'username-link', usernameLinkFormat = 'msgr-username-link/1';
/** How long a copied link stays on the clipboard (msgr-ios UsernameModel.copyExpiry). */
export const copyExpiryMs = 60_000;
/** The shortest wait before a failed background mint is tried again. */
export const linkRetryMs = 30_000;
export const linkKeyBytes = 32, linkNonceBytes = 12, linkTagBytes = 16;

export type UsernameState = 'unavailable' | 'none' | 'set';
export type CheckState = 'available' | 'current' | 'invalid' | 'not-allowed' | 'no-free-number' | 'offline';
export type ChangeState = 'changed' | 'expired' | 'not-allowed' | 'no-free-number' | 'offline';
export type ResetState = 'reset' | 'none' | 'offline';
export type UsernameStatus = Readonly<{ state: UsernameState; nickname: string; suffix: string; link: string; qr: string }>;
export type UsernameStore = Pick<SyncStore, 'get' | 'put'>;
/** The OS clipboard (main.ts: Electron's, whose readText may answer asynchronously). */
export interface ClipboardPort { writeText(text: string): void; readText(): string | Promise<string> }
export interface UsernamePorts {
  store(): UsernameStore | null;
  linked(): boolean;
  /** The MSGR-2.1 reserve/confirm client, or null (an unconfigured build: offline, nothing sent). */
  change(): UsernameChangeClient | null;
  /** The MSGR-2.4 link client, or null. */
  links(): UsernameLinkClient | null;
  /** The validated server origin the link names, or null. */
  base(): string | null;
  /** account-sync.ts emit: local apply first, then one sealed own-device send. */
  emit(event: UsernameSync): Promise<EmitResult>;
  clipboard: ClipboardPort;
  timer(fn: () => void, ms: number): () => void;
  now(): number;
  random?(size: number): Uint8Array;
}
export interface Usernames {
  status(): UsernameStatus;
  check(nickname: string): Promise<Readonly<{ state: CheckState; username: string }>>;
  change(username: string): Promise<Readonly<{ state: ChangeState; username: string }>>;
  resetLink(): Promise<ResetState>;
  copyLink(): boolean;
  settled(): Promise<void>;
}
type LinkRecord = Readonly<{ format: typeof usernameLinkFormat; username: string; linkId: string; key: string; mintedAt: number }>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const b64url = /^[A-Za-z0-9_-]+$/;
const refused = () => new Error('username refused');
/** The stored link record: undefined when absent, null when off-schema. */
export function readLinkRecord(store: Pick<SyncStore, 'get'>): LinkRecord | undefined | null {
  const v = store.get(usernameLinkNamespace, usernameLinkRecordId);
  if (v === undefined) return undefined;
  if (!isObject(v) || Object.keys(v).join() !== 'format,username,linkId,key,mintedAt' || v.format !== usernameLinkFormat || typeof v.username !== 'string'
    || !usernamePattern.test(v.username) || typeof v.linkId !== 'string' || !/^[0-9a-f]{32}$/.test(v.linkId) || typeof v.key !== 'string' || !b64url.test(v.key)
    || Buffer.from(v.key, 'base64url').length !== linkKeyBytes || typeof v.mintedAt !== 'number' || !Number.isSafeInteger(v.mintedAt) || v.mintedAt < 0) return null;
  return v as LinkRecord;
}
/** This account's username (see the module comment for the order), or null; throws on an off-schema account state. */
export function currentUsername(store: Pick<SyncStore, 'get'>): string | null {
  const synced = syncedUsername(store);
  if (synced && usernamePattern.test(synced[1])) return synced[1];
  const settings = readApplied(store)?.settings.username;
  if (typeof settings === 'string' && usernamePattern.test(settings)) return settings;
  return readOnboardingRecord(store)?.username ?? null;
}
/** nonce || AES-256-GCM(username) || tag. */
export function sealUsername(username: string, key: Uint8Array, nonce: Uint8Array): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(username, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from(nonce), body, cipher.getAuthTag()]);
}
/** The resolver's side (a phone or browser holding the link): the username, or null when it does not open. */
export function openUsername(sealed: Uint8Array, key: Uint8Array): string | null {
  if (sealed.length <= linkNonceBytes + linkTagBytes || key.length !== linkKeyBytes) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, linkNonceBytes));
    d.setAuthTag(sealed.subarray(sealed.length - linkTagBytes));
    return Buffer.concat([d.update(sealed.subarray(linkNonceBytes, sealed.length - linkTagBytes)), d.final()]).toString('utf8');
  } catch { return null; }
}
export const linkUrl = (base: string, linkId: string, key: string) => `${base}/u/#${linkId}.${key}`;

export function createUsernames(ports: UsernamePorts): Usernames {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const random = (n: number) => (ports.random ? ports.random(n) : new Uint8Array(randomBytes(n)));
  const store = () => { try { return ports.linked() ? ports.store() : null; } catch { return null; } };
  const nameOf = (s: UsernameStore) => { try { return currentUsername(s); } catch { return null; } };
  let issued = 0, latest: { store: UsernameStore; nickname: string; username: string; token: string } | null = null;
  let minting: Promise<unknown> | null = null, failedAt = -Infinity, clearCopy: (() => void) | null = null;

  /** One mint for the current username (reset: even when the stored link is current). Runs on the serial queue only. */
  async function mint(reset: boolean): Promise<ResetState> {
    const s = store(), name = s ? nameOf(s) : null;
    if (!s || !name) return 'none';
    const record = readLinkRecord(s);
    if (record === null) throw refused();
    if (!reset && record && record.username === name) return 'reset';
    const client = ports.links(), base = ports.base();
    if (!client || !base) { failedAt = ports.now(); return 'offline'; }
    const key = random(linkKeyBytes), nonce = random(linkNonceBytes);
    if (key.length !== linkKeyBytes || nonce.length !== linkNonceBytes) throw refused();
    const sealed = sealUsername(name, key, nonce);
    if (sealed.length > maxLinkCiphertextBytes) throw refused();
    let answer;
    try { answer = await client.mint(sealed.toString('base64url')); } catch { answer = { kind: 'offline' } as const; }
    if (answer.kind !== 'minted') { failedAt = ports.now(); return 'offline'; }
    // The username or store may have changed while the request was out: the record is written only for what was sealed.
    if (store() !== s || nameOf(s) !== name) throw refused();
    await s.put(usernameLinkNamespace, usernameLinkRecordId, { format: usernameLinkFormat, username: name, linkId: answer.linkId,
      key: Buffer.from(key).toString('base64url'), mintedAt: ports.now() });
    return 'reset';
  }
  const kick = () => {
    if (minting !== null || ports.now() - failedAt < linkRetryMs) return;
    minting = serial(() => mint(false)).catch(() => { failedAt = ports.now(); }).finally(() => { minting = null; });
  };
  /** The stored link for the current username, or null (none yet, stale, or off-schema). */
  const currentLink = (s: UsernameStore, name: string): string | null => {
    const record = readLinkRecord(s), base = ports.base();
    if (record === null) return null;
    if (!record || record.username !== name) { kick(); return null; }
    return base ? linkUrl(base, record.linkId, record.key) : null;
  };
  const split = (name: string) => { const dot = name.lastIndexOf('.'); return { nickname: name.slice(0, dot), suffix: name.slice(dot) }; };

  return Object.freeze({
    status: (): UsernameStatus => {
      const s = store();
      if (!s) return Object.freeze({ state: 'unavailable', nickname: '', suffix: '', link: '', qr: '' });
      let name: string | null;
      try { name = currentUsername(s); } catch { return Object.freeze({ state: 'unavailable', nickname: '', suffix: '', link: '', qr: '' }); }
      if (!name) return Object.freeze({ state: 'none', nickname: '', suffix: '', link: '', qr: '' });
      // The shown link, Copy and the QR are the SAME stored link; one that cannot be drawn is not shown at all.
      let link = currentLink(s, name) ?? '', qr = '';
      if (link !== '') { try { qr = qrRows(encodeQr(link)); } catch { link = ''; } }
      return Object.freeze({ state: 'set', ...split(name), link, qr });
    },
    check: async (nickname: string) => {
      const s = store(), name = s ? nameOf(s) : null;
      if (typeof nickname !== 'string' || !s || !name) throw refused();
      const id = ++issued;
      latest = null;
      const n = nickname.length <= maxNicknameInput ? nickname.toLowerCase() : '';
      if (!nicknamePattern.test(n)) return { state: 'invalid' as const, username: '' };
      if (n === split(name).nickname) return { state: 'current' as const, username: name };
      const client = ports.change();
      if (!client) return { state: 'offline' as const, username: '' };
      let answer;
      try { answer = await client.reserve(n); } catch { return { state: 'offline' as const, username: '' }; }
      if (answer.kind !== 'reserved') return { state: answer.kind, username: '' };
      // Re-derived, never trusted from the relay: the server's username must be THIS nickname plus a discriminator.
      if (!usernamePattern.test(answer.username) || !answer.username.startsWith(`${n}.`) || !/^[A-Za-z0-9_-]{1,128}$/.test(answer.token)) {
        return { state: 'offline' as const, username: '' };
      }
      if (id === issued) latest = { store: s, nickname: n, username: answer.username, token: answer.token };
      return { state: 'available' as const, username: answer.username };
    },
    change: (username: string) => serial(async () => {
      const s = store(), reservation = latest;
      if (!s || reservation === null || reservation.store !== s || reservation.username !== username) throw refused();
      const client = ports.change();
      if (!client) return { state: 'offline' as const, username: '' };
      const confirm = async (token: string) => { try { return await client.confirm(token); } catch { return 'offline' as const; } };
      let final = reservation.username, answer = await confirm(reservation.token);
      if (answer === 'expired') {
        // msgr-ios UsernameManager: a 410 re-reserves the SAME nickname exactly once and confirms the new token.
        let again;
        try { again = await client.reserve(reservation.nickname); } catch { again = { kind: 'offline' } as const; }
        if (again.kind !== 'reserved') { if (latest === reservation) latest = null; return { state: again.kind, username: '' }; }
        if (!usernamePattern.test(again.username) || !again.username.startsWith(`${reservation.nickname}.`)) return { state: 'offline' as const, username: '' };
        final = again.username; answer = await confirm(again.token);
        if (answer === 'expired') { if (latest === reservation) latest = null; return { state: 'expired' as const, username: '' }; }
      }
      if (answer !== 'confirmed') return { state: 'offline' as const, username: '' };
      if (latest === reservation) latest = null;
      if (store() !== s) throw refused();
      const stored = syncedUsername(s)?.[0] ?? 0;
      const outcome = await ports.emit({ v: 1, kind: 'usernameSync', timestamp: Math.max(ports.now(), stored + 1), username: final });
      if (outcome === 'refused' || outcome === 'unlinked') throw refused();
      // The server revoked the old link with the old username: mint the new one now (offline: the background retry does).
      try { await mint(true); } catch { failedAt = ports.now(); }
      return { state: 'changed' as const, username: final };
    }),
    resetLink: () => serial(() => mint(true)),
    copyLink: () => {
      const s = store(), name = s ? nameOf(s) : null;
      const link = s && name ? currentLink(s, name) : null;
      if (!link) return false;
      ports.clipboard.writeText(link);
      clearCopy?.();
      // Only the link this Copy wrote is cleared: anything the user copied since stays.
      clearCopy = ports.timer(() => {
        clearCopy = null;
        void Promise.resolve().then(() => ports.clipboard.readText()).then((now) => { if (now === link) ports.clipboard.writeText(''); }, () => undefined);
      }, copyExpiryMs);
      return true;
    },
    settled: async () => { await queue.catch(() => undefined); },
  });
}
