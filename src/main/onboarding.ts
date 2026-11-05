import { readApplied } from './sync.js';

/**
 * Onboarding for a linked account without a username (MSGR-12.13-DESKTOP), main process only. Desktop never registers an
 * account (the phone does, and links this computer by QR): onboarding only CLAIMS a username for the account this computer
 * is already linked to, then offers profile setup and find contacts, both skippable.
 *   - status(): `undecided` until this computer is linked AND the phone's initial state applied (the synced settings.username
 *     is optional, so "no username" is only known then); `done` once the synced settings carry a username, or the completion
 *     record says onboarding finished (also before the initial state applied, so a relaunch goes straight to the main screen);
 *     else `onboarding`, at step `username`, or `profile` once a username was claimed here but onboarding not yet finished.
 *   - check(nickname): the username step's availability, through the REQUIRED injected client only (main.ts: the msgr-server
 *     MSGR-2.1 PUT /v1/accounts/username/reserve over device auth). The server picks the two-digit discriminator and holds the
 *     name for this account for a few minutes; the answer is `available` + the full username, `unavailable` (taken, exhausted
 *     or reserved), `invalid` (the server's nickname rule, checked here first: no request) or `offline`. Only the newest
 *     check's reservation is kept, in memory, bound to the store it was made over (a relink never reuses it).
 *   - claim(username): confirms exactly the newest reservation (PUT /v1/accounts/username/confirm), then writes the record.
 *     A username that is not the newest reservation, or a call outside the username step, is refused whole (throws).
 *   - complete(): marks the claimed record finished (the skips of profile setup and find contacts). Without a claim it does
 *     nothing (false): onboarding never finishes without a username.
 * The record is ONE sealed inbox/onboarding record, exactly {format: msgr-onboarding/1, username, claimedAt, completedAt
 * (null until finished)}, in the per-record `inbox` namespace, so it goes with the store on unlink or idle expiry (wipe.ts) and
 * a relinked account without a username onboards again. An off-schema record fails closed: onboarding at the username step,
 * never overwritten (claim refuses). Nothing here reads an address book, writes a profile or logs.
 */
export const onboardingNamespace = 'inbox', onboardingRecordId = 'onboarding', onboardingFormat = 'msgr-onboarding/1';
/** msgr-server reserved-nicknames.ts NICKNAME_PATTERN (3-32 of a-z, 0-9 or _, not starting with a digit), on the lowercased input. */
export const nicknamePattern = /^[a-z_][a-z0-9_]{2,31}$/;
/** A full username as the server assigns it: the nickname, a dot and the two-digit discriminator (01-99). */
export const usernamePattern = /^[a-z_][a-z0-9_]{2,31}\.[0-9]{2}$/;
/** The longest nickname input looked at (the server's body bound); a longer one is `invalid` with no request. */
export const maxNicknameInput = 128;

export type OnboardingState = 'undecided' | 'onboarding' | 'done';
export type OnboardingStep = '' | 'username' | 'profile';
export type Availability = 'available' | 'unavailable' | 'invalid' | 'offline';
export type ClaimState = 'claimed' | 'expired' | 'offline';
export type Reservation = Readonly<{ kind: 'reserved'; username: string; token: string } | { kind: 'unavailable' } | { kind: 'invalid' } | { kind: 'offline' }>;
export interface UsernameClient {
  reserve(nickname: string): Promise<Reservation>;
  confirm(token: string): Promise<'confirmed' | 'expired' | 'offline'>;
}
export interface OnboardingStore {
  get(namespace: 'profile' | 'inbox', id: string): unknown;
  put(namespace: 'inbox', id: string, value: unknown): Promise<void>;
}
export interface OnboardingPorts {
  /** The open device store, or null (closed, wiping). */
  store(): OnboardingStore | null;
  /** This computer is linked. */
  linked(): boolean;
  /** The username client, or null (an unconfigured build: every check is `offline`, nothing is sent). */
  usernames(): UsernameClient | null;
  now(): number;
}
export type OnboardingStatus = Readonly<{ state: OnboardingState; step: OnboardingStep }>;
export interface Onboarding {
  status(): OnboardingStatus;
  check(nickname: string): Promise<Readonly<{ state: Availability; username: string }>>;
  claim(username: string): Promise<ClaimState>;
  complete(): Promise<boolean>;
  settled(): Promise<void>;
}
type OnboardingRecord = Readonly<{ format: typeof onboardingFormat; username: string; claimedAt: number; completedAt: number | null }>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, fields: readonly string[]) => { const k = Object.keys(v); return k.length === fields.length && fields.every((f, i) => k[i] === f); };
const stamp = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
/** The stored record: undefined when absent, null when off-schema. */
export function readOnboardingRecord(store: Pick<OnboardingStore, 'get'>): OnboardingRecord | undefined | null {
  const v = store.get(onboardingNamespace, onboardingRecordId);
  if (v === undefined) return undefined;
  if (!isObject(v) || !keysAre(v, ['format', 'username', 'claimedAt', 'completedAt']) || v.format !== onboardingFormat
    || typeof v.username !== 'string' || !usernamePattern.test(v.username) || !stamp(v.claimedAt)
    || !(v.completedAt === null || (stamp(v.completedAt) && v.completedAt >= v.claimedAt))) return null;
  return v as OnboardingRecord;
}
const undecided: OnboardingStatus = Object.freeze({ state: 'undecided', step: '' });
const done: OnboardingStatus = Object.freeze({ state: 'done', step: '' });
const atUsername: OnboardingStatus = Object.freeze({ state: 'onboarding', step: 'username' });
const atProfile: OnboardingStatus = Object.freeze({ state: 'onboarding', step: 'profile' });
/** The route for this store (fail closed: an unreadable store or applied state is `undecided`, an off-schema record onboards). */
export function onboardingRoute(store: OnboardingStore | null): OnboardingStatus {
  if (!store) return undecided;
  try {
    const record = readOnboardingRecord(store);
    if (record && record.completedAt !== null) return done;
    const applied = readApplied(store);
    if (applied && typeof applied.settings.username === 'string' && applied.settings.username !== '') return done;
    if (record) return atProfile;
    if (record === null) return atUsername;
    return applied ? atUsername : undecided;
  } catch { return undecided; }
}

export function createOnboarding(ports: OnboardingPorts): Onboarding {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const store = () => (ports.linked() ? ports.store() : null);
  // The newest check's reservation, bound to the store it was made over; `issued` orders the checks so an older answer that
  // arrives late never replaces a newer reservation.
  let issued = 0, latest: { id: number; store: OnboardingStore; username: string; token: string } | null = null;
  const atUsernameStep = (s: OnboardingStore | null): s is OnboardingStore => s !== null && onboardingRoute(s).step === 'username';
  return Object.freeze({
    status: () => onboardingRoute(store()),
    check: async (nickname: string) => {
      const s = store();
      if (typeof nickname !== 'string' || !atUsernameStep(s)) throw new Error('onboarding refused');
      const id = ++issued;
      const name = nickname.length <= maxNicknameInput ? nickname.toLowerCase() : '';
      if (!nicknamePattern.test(name)) return { state: 'invalid' as const, username: '' };
      const client = ports.usernames();
      if (!client) return { state: 'offline' as const, username: '' };
      let answer: Reservation;
      try { answer = await client.reserve(name); } catch { return { state: 'offline' as const, username: '' }; }
      if (answer.kind !== 'reserved') return { state: answer.kind, username: '' };
      // Re-derived, never trusted from the relay: the server's username must be THIS nickname plus a discriminator.
      if (!usernamePattern.test(answer.username) || !answer.username.startsWith(`${name}.`) || !/^[A-Za-z0-9_-]{1,128}$/.test(answer.token)) {
        return { state: 'offline' as const, username: '' };
      }
      if (latest === null || id > latest.id) latest = { id, store: s, username: answer.username, token: answer.token };
      return { state: 'available' as const, username: answer.username };
    },
    claim: (username: string) => serial(async () => {
      const s = store();
      if (!atUsernameStep(s) || latest === null || latest.store !== s || latest.username !== username) throw new Error('onboarding refused');
      if (readOnboardingRecord(s) === null) throw new Error('onboarding refused');
      const client = ports.usernames();
      if (!client) return 'offline' as const;
      const reservation = latest;
      let answer: 'confirmed' | 'expired' | 'offline';
      try { answer = await client.confirm(reservation.token); } catch { return 'offline' as const; }
      if (answer === 'expired') { if (latest === reservation) latest = null; return 'expired' as const; }
      if (answer !== 'confirmed') return 'offline' as const;
      if (latest === reservation) latest = null;
      if (store() !== s) throw new Error('onboarding refused');
      await s.put(onboardingNamespace, onboardingRecordId, { format: onboardingFormat, username: reservation.username, claimedAt: ports.now(), completedAt: null });
      return 'claimed' as const;
    }),
    complete: () => serial(async () => {
      const s = store();
      if (!s) return false;
      const record = readOnboardingRecord(s);
      if (!record) return false;
      if (record.completedAt !== null) return true;
      await s.put(onboardingNamespace, onboardingRecordId, { format: onboardingFormat, username: record.username, claimedAt: record.claimedAt,
        completedAt: Math.max(ports.now(), record.claimedAt) });
      return true;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
