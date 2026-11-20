import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { UsernameLinkSync, UsernameSync } from './account-sync-codec.js';
import { readAccountState, type SyncedLink, syncedUsername, syncedUsernameLink, usernameLinkOf, usernameStateKey } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import { maxNicknameInput, nicknamePattern, readOnboardingRecord, usernamePattern } from './onboarding.js';
import { encodeQr, qrRows } from './qr.js';
import { linkedStateRecordId, readApplied, type SyncStore, syncNamespace } from './sync.js';
import { maxLinkCiphertextBytes, type UsernameChangeClient, type UsernameLinkClient } from './username-ports.js';

/**
 * Settings > Username (MSGR-16.4-DESKTOP), main process only. The behavior of record is msgr-ios UsernameModel (MSGR-4.9-IOS);
 * the link is the opaque MSGR-2.4-SERVER link the ticket asks for.
 *   - status(): this account's username (nickname + the read-only .NN suffix), and the CURRENT opaque link with its QR matrix.
 *     The username is, in order: the converged account-state `username` key (a usernameSync, local or from another computer),
 *     the phone-synced settings.username, the finished onboarding record (onboarding.ts) — so a later snapshot never brings an
 *     older name back. Read-only, except that a link this computer owes is minted in the background (serialized, at most one
 *     in flight, retried no sooner than linkRetryMs after a failure): a never-linked account's first link, the link of this
 *     computer's own change whose mint failed, or, once no link for the current name has arrived for linkRetryMs after this
 *     computer first saw it, the link of a change made elsewhere (MSGR-11.113-DESKTOP: another computer's usernameSync can
 *     arrive before its usernameLinkSync; minting at once would replace the link it just shared). One poll reads the account
 *     state once, and the applied snapshot is re-validated only when its record changed.
 *   - check(nickname): the nickname rule first (no request when invalid), the current nickname answers `current` (no request),
 *     else ONE reserve through the injected client. Every check drops the pending reservation first (iOS: "editing the field
 *     drops the pending reservation"); only the NEWEST check's reservation is kept, in memory, bound to its store.
 *   - change(username): confirms exactly that reservation; a 410 re-reserves the SAME nickname once and confirms that (as the
 *     phone does; the discriminator may change, so the answer carries the username that stuck); a second 410 is `expired`.
 *     Confirmed: ONE usernameSync through account-sync.ts emit (applied locally first, then one sealed own-device send), then a
 *     fresh link (the server revokes the old one on a username change).
 *   - resetLink(): a fresh key and ONE POST /v1/accounts/username/link; the server REPLACES the link id, so the prior link
 *     resolves 404 from then on. copyLink(): the stored link (never anything derived from the device credentials) through the
 *     injected clipboard port, cleared after copyExpiryMs if it still holds that link (iOS: 60 s), or at once by flushCopy()
 *     (main.ts: before-quit).
 *   - The server keeps ONE link per ACCOUNT, so every mint here (background, change or reset) is also emitted as ONE
 *     usernameLinkSync (msgr-linked-username-link-v1, applied locally first): the shown link is the NEWER of this computer's
 *     record and the converged account-state `usernameLink` for the current username, so another computer's mint is adopted
 *     instead of minted over, and only a computer with no link for the current name mints in the background. Two computers
 *     minting at once converge on the later-stamped link (last-writer-wins); clock skew between them can still pick the one the
 *     server replaced first (named residual).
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
  emit(event: UsernameSync | UsernameLinkSync): Promise<EmitResult>;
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
  /** Runs a pending Copy's clear NOW (main.ts: before-quit), so a quit inside the 60 s never leaves the link on the clipboard. */
  flushCopy(): Promise<void>;
  settled(): Promise<void>;
}
type LinkRecord = Readonly<{ format: typeof usernameLinkFormat; username: string; linkId: string; key: string; mintedAt: number }>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const b64url = /^[A-Za-z0-9_-]+$/;
const refused = () => new Error('username refused');
/** A reservation token of the server's shape (re-derived on every reserve answer, never trusted from the relay). */
const tokenPattern = /^[A-Za-z0-9_-]{1,128}$/;
/** The stored link record: undefined when absent, null when off-schema. */
export function readLinkRecord(store: Pick<SyncStore, 'get'>): LinkRecord | undefined | null {
  const v = store.get(usernameLinkNamespace, usernameLinkRecordId);
  if (v === undefined) return undefined;
  if (!isObject(v) || Object.keys(v).join() !== 'format,username,linkId,key,mintedAt' || v.format !== usernameLinkFormat || typeof v.username !== 'string'
    || !usernamePattern.test(v.username) || typeof v.linkId !== 'string' || !/^[0-9a-f]{32}$/.test(v.linkId) || typeof v.key !== 'string' || !b64url.test(v.key)
    || Buffer.from(v.key, 'base64url').length !== linkKeyBytes || typeof v.mintedAt !== 'number' || !Number.isSafeInteger(v.mintedAt) || v.mintedAt < 0) return null;
  return v as LinkRecord;
}
/** The converged username and link from ONE account-state read; throws on an off-schema account state. */
type Account = Readonly<{ username: string | null; link: SyncedLink | null }>;
function readAccount(store: Pick<SyncStore, 'get'>): Account {
  const state = readAccountState(store), synced = state.versions[usernameStateKey];
  return { username: synced && usernamePattern.test(synced[1]) ? synced[1] : null, link: usernameLinkOf(state) };
}
/** The applied snapshot's settings.username, validated once per committed snapshot record (the store's record token). */
const appliedNames = new WeakMap<object, Readonly<{ token: symbol; name: string | null }>>();
function appliedUsername(store: Pick<SyncStore, 'get' | 'recordToken'>): string | null {
  const token = store.recordToken?.(syncNamespace, linkedStateRecordId), cached = appliedNames.get(store);
  if (token !== undefined && cached?.token === token) return cached.name;
  appliedNames.delete(store);
  const settings = readApplied(store)?.settings.username;
  const name = typeof settings === 'string' && usernamePattern.test(settings) ? settings : null;
  if (token !== undefined) appliedNames.set(store, { token, name });
  return name;
}
const usernameIn = (store: Pick<SyncStore, 'get'>, account: Account): string | null =>
  account.username ?? appliedUsername(store) ?? readOnboardingRecord(store)?.username ?? null;
/** This account's username (see the module comment for the order), or null; throws on an off-schema account state. */
export function currentUsername(store: Pick<SyncStore, 'get'>): string | null {
  return usernameIn(store, readAccount(store));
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
  let minting: Promise<unknown> | null = null, failedAt = -Infinity, pendingCopy: Readonly<{ link: string; cancel: () => void }> | null = null;

  /** The name this computer changed to and still owes a link for (its change's mint failed), bound to its store. */
  let owed: Readonly<{ store: UsernameStore; name: string }> | null = null;
  /** When this computer first saw `name` with no link for it (a change made elsewhere: its usernameLinkSync may follow). */
  let waiting: Readonly<{ store: UsernameStore; name: string; since: number }> | null = null;

  const syncedOf = (s: UsernameStore) => { try { return syncedUsernameLink(s); } catch { return null; } };
  type Links = Readonly<{ record: LinkRecord | undefined; synced: SyncedLink | null }>;
  /** This computer's record and the converged link (from `account` when the caller already read it); null: off-schema. */
  const linksOf = (s: UsernameStore, account?: Account): Links | null => {
    const record = readLinkRecord(s);
    if (record === null) return null;
    if (account) return { record, synced: account.link };
    try { return { record, synced: syncedUsernameLink(s) }; } catch { return null; }
  };
  /**
   * The account's current link for `name`: the newer of this computer's record and the converged usernameLinkSync (another
   * computer's mint replaced the server's link, so its link is the live one). undefined: none for this name.
   */
  const pick = ({ record, synced }: Links, name: string): Readonly<{ linkId: string; key: string }> | undefined => {
    const mine = record && record.username === name ? record : null, theirs = synced && synced.username === name ? synced : null;
    if (theirs && (!mine || theirs.timestamp > mine.mintedAt)) return theirs;
    return mine ?? undefined;
  };
  /** null: off-schema. */
  const linkFor = (s: UsernameStore, name: string) => { const links = linksOf(s); return links === null ? null : pick(links, name); };
  /** Whether status() / copyLink() may start a background mint for `name`, which has no link yet (see the module comment). */
  const owes = (s: UsernameStore, name: string, { record, synced }: Links): boolean => {
    if (record === undefined && synced === null) return true;
    if (owed !== null && owed.store === s && owed.name === name) return true;
    if (waiting === null || waiting.store !== s || waiting.name !== name) { waiting = { store: s, name, since: ports.now() }; return false; }
    return ports.now() - waiting.since >= linkRetryMs;
  };
  /** One mint for the current username (reset: even when a current link exists). Runs on the serial queue only. */
  async function mint(reset: boolean): Promise<ResetState> {
    const s = store(), name = s ? nameOf(s) : null;
    if (!s || !name) return 'none';
    const record = readLinkRecord(s);
    if (record === null) throw refused();
    if (!reset && linkFor(s, name) !== undefined) return 'reset';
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
    // Stamped after both the record and the converged link, so this mint wins last-writer-wins on every own computer.
    const linkKey = Buffer.from(key).toString('base64url');
    const at = Math.max(ports.now(), (syncedOf(s)?.timestamp ?? -1) + 1, (record?.mintedAt ?? -1) + 1);
    await s.put(usernameLinkNamespace, usernameLinkRecordId, { format: usernameLinkFormat, username: name, linkId: answer.linkId, key: linkKey, mintedAt: at });
    // The server REPLACED the account's link: this account's other computers adopt this one instead of minting over it.
    if (owed?.name === name) owed = null;
    const outcome = await ports.emit({ v: 1, kind: 'usernameLinkSync', timestamp: at, username: name, linkId: answer.linkId, key: linkKey });
    if (outcome === 'refused' || outcome === 'unlinked') throw refused();
    return 'reset';
  }
  const kick = () => {
    if (minting !== null || ports.now() - failedAt < linkRetryMs) return;
    minting = serial(() => mint(false)).catch(() => { failedAt = ports.now(); }).finally(() => { minting = null; });
  };
  /** The account's current link for the current username, or null (none yet: minted in the background when owed; or off-schema). */
  const currentLink = (s: UsernameStore, name: string, account?: Account): string | null => {
    const links = linksOf(s, account), base = ports.base();
    if (links === null) return null;
    const l = pick(links, name);
    if (l === undefined) { if (owes(s, name, links)) kick(); return null; }
    return base ? linkUrl(base, l.linkId, l.key) : null;
  };
  /** The QR matrix of the shown link, encoded once per link (status() is polled; the link changes only on a mint). */
  let drawn: Readonly<{ link: string; qr: string }> | null = null;
  const qrOf = (link: string) => { if (drawn?.link !== link) drawn = { link, qr: qrRows(encodeQr(link)) }; return drawn.qr; };
  /** Clears the clipboard only while it still holds `link` (anything copied since stays); never throws. */
  const clearIfStill = (link: string): Promise<void> => {
    let now: string | Promise<string>;
    try { now = ports.clipboard.readText(); } catch { return Promise.resolve(); }
    const decide = (text: string) => { if (text === link) ports.clipboard.writeText(''); };
    if (typeof now === 'string') { try { decide(now); } catch { /* the clipboard refused: nothing more to do */ } return Promise.resolve(); }
    return Promise.resolve(now).then(decide).catch(() => undefined);
  };
  const split = (name: string) => { const dot = name.lastIndexOf('.'); return { nickname: name.slice(0, dot), suffix: name.slice(dot) }; };

  return Object.freeze({
    status: (): UsernameStatus => {
      const s = store();
      if (!s) return Object.freeze({ state: 'unavailable', nickname: '', suffix: '', link: '', qr: '' });
      // ONE account-state read serves the name and the link (the 3 s poll, MSGR-11.113-DESKTOP).
      let account: Account, name: string | null;
      try { account = readAccount(s); name = usernameIn(s, account); } catch { return Object.freeze({ state: 'unavailable', nickname: '', suffix: '', link: '', qr: '' }); }
      if (!name) return Object.freeze({ state: 'none', nickname: '', suffix: '', link: '', qr: '' });
      // The shown link, Copy and the QR are the SAME stored link; one that cannot be drawn is not shown at all.
      let link = currentLink(s, name, account) ?? '', qr = '';
      if (link !== '') { try { qr = qrOf(link); } catch { link = ''; } }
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
      if (!usernamePattern.test(answer.username) || !answer.username.startsWith(`${n}.`) || !tokenPattern.test(answer.token)) {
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
        // The same re-derivation check() applies: this nickname plus a discriminator, and a token of the server's shape.
        if (!usernamePattern.test(again.username) || !again.username.startsWith(`${reservation.nickname}.`) || !tokenPattern.test(again.token)) {
          return { state: 'offline' as const, username: '' };
        }
        final = again.username; answer = await confirm(again.token);
        if (answer === 'expired') { if (latest === reservation) latest = null; return { state: 'expired' as const, username: '' }; }
      }
      if (answer !== 'confirmed') return { state: 'offline' as const, username: '' };
      if (latest === reservation) latest = null;
      if (store() !== s) throw refused();
      const stored = syncedUsername(s)?.[0] ?? 0;
      const outcome = await ports.emit({ v: 1, kind: 'usernameSync', timestamp: Math.max(ports.now(), stored + 1), username: final });
      if (outcome === 'refused' || outcome === 'unlinked') throw refused();
      // The server revoked the old link with the old username: mint the new one now (offline: the background retry does, as
      // this computer owes it; another computer waits for its usernameLinkSync instead).
      owed = { store: s, name: final };
      try { await mint(true); } catch { failedAt = ports.now(); }
      return { state: 'changed' as const, username: final };
    }),
    resetLink: () => serial(() => mint(true)),
    copyLink: () => {
      const s = store(), name = s ? nameOf(s) : null;
      const link = s && name ? currentLink(s, name) : null;
      if (!link) return false;
      ports.clipboard.writeText(link);
      pendingCopy?.cancel();
      // Only the link this Copy wrote is cleared: anything the user copied since stays.
      const cancel = ports.timer(() => { pendingCopy = null; void clearIfStill(link); }, copyExpiryMs);
      pendingCopy = { link, cancel };
      return true;
    },
    flushCopy: () => {
      const pending = pendingCopy;
      if (!pending) return Promise.resolve();
      pendingCopy = null;
      pending.cancel();
      return clearIfStill(pending.link);
    },
    settled: async () => { await queue.catch(() => undefined); },
  });
}
