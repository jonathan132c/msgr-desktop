import type { ProbeResult, RevocationSocket, UnlinkPorts, WatchEnd } from './unlink.js';

/**
 * Idle expiry (MSGR-12.10-DESKTOP): the relay unlinks a linked device after 45 days without use; this computer mirrors
 * that clock locally so it can warn from day 38 and, at day 45, enter the SAME wipe-and-relink flow as a revocation
 * (unlink.ts expireIdle(), joining the one wipeOnce(null)). The relay stays the authority: an idle-unlinked device's
 * next authenticated contact gets WS 4403 / 401 UNAUTHORIZED, which the 12.9 watcher already wipes on.
 *
 * The record lives in the encrypted device store (namespace `session`, id `idle-use`), AES-GCM sealed and bound to its
 * namespace, as exactly {format: 'msgr-idle-use/1', lastUseAt, highWater}. Renewal evidence is ONLY authenticated
 * contact (renewingPorts below: a watch socket that opened and ended without a revocation close, the periodic check
 * while one is open, a probe answered 'linked', a fresh link); reconnect attempts
 * that never authenticated renew nothing, and lastUseAt is written only by recordUse(). Clock changes cannot renew:
 *   - effective time is max(wall clock, persisted highWater, in-session anchor + monotonic elapsed), so a wall clock
 *     moved back neither shortens the elapsed idle time nor (while running) stops it growing;
 *   - a clock moved forward only brings expiry sooner (never a renewal);
 *   - an off-schema record is never overwritten by a renewal: it reads as expired (fail closed).
 * A MISSING record on a linked store (a store linked before 12.10) is initialized to the effective time once.
 * Deleting the store's session file resets the local clock; that limit is named in contracts/msgr-12-10-desktop.yaml.
 */
export const idleUseNamespace = 'session';
export const idleUseRecordId = 'idle-use';
export const idleUseFormat = 'msgr-idle-use/1';
export const idleUseFields = Object.freeze(['format', 'lastUseAt', 'highWater'] as const);
export const dayMs = 24 * 60 * 60 * 1000;
/** The warning starts on day 38 of no use; the relay unlinks at day 45. */
export const warnAfterDays = 38;
export const expireAfterDays = 45;
/** How often the running app re-checks (and persists the clock high-water). */
export const checkIntervalMs = 60 * 60 * 1000;

export type IdleUseRecord = { format: typeof idleUseFormat; lastUseAt: number; highWater: number };
export type IdlePhase = 'ok' | 'warning' | 'expired';
export type IdleStatus = Readonly<{ state: 'unlinked' | IdlePhase; daysLeft: number }>;
export interface IdleExpiryPorts {
  /** Whether this computer is linked (ready-for-initial-sync); idle expiry is inert otherwise. */
  linked(): boolean;
  /** The stored record (undefined when missing); throws when the store is closed or unreadable. */
  read(): unknown;
  write(record: IdleUseRecord): Promise<void>;
  /** Wall clock, ms. */
  now(): number;
  /** Monotonic clock, ms (performance.now in production): unaffected by wall-clock changes. */
  monotonic(): number;
  /** The shared wipe-and-relink (unlink.ts expireIdle()). */
  expire(): Promise<unknown>;
  /** True while an authenticated socket is open: that is use, so a periodic check records it. */
  inUse?(): boolean;
}
export interface IdleExpiry {
  /** Records authenticated contact at the effective time; a no-op unless linked with a valid or missing record. */
  recordUse(): Promise<void>;
  /** The read-only phase for the renderer (writes nothing). */
  status(): IdleStatus;
  /** Persists the high-water, initializes a missing record, and expires (exactly once in flight) at day 45. */
  check(): Promise<IdlePhase | 'unlinked'>;
}

const finiteTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
/** Exactly the record's fields, in order, each a finite time, lastUseAt never after highWater. */
export function validIdleRecord(value: unknown): value is IdleUseRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value), r = value as Record<string, unknown>;
  return keys.length === idleUseFields.length && idleUseFields.every((k, i) => keys[i] === k) && r.format === idleUseFormat
    && finiteTime(r.lastUseAt) && finiteTime(r.highWater) && r.lastUseAt <= r.highWater;
}
/** The phase at effective time `at` (already the max of every clock floor). */
export function idlePhase(record: IdleUseRecord, at: number): { phase: IdlePhase; daysLeft: number } {
  const elapsed = Math.max(at, record.highWater) - record.lastUseAt;
  const daysLeft = Math.max(0, Math.ceil((expireAfterDays * dayMs - elapsed) / dayMs));
  return { phase: elapsed >= expireAfterDays * dayMs ? 'expired' : elapsed >= warnAfterDays * dayMs ? 'warning' : 'ok', daysLeft };
}

export function createIdleExpiry(ports: IdleExpiryPorts): IdleExpiry {
  let anchor: { at: number; mono: number } | null = null, expiring: Promise<unknown> | null = null;
  // Writes are serialized so a renewal and a high-water persist never interleave.
  let queue: Promise<void> = Promise.resolve();
  const serial = (work: () => Promise<void>) => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const effective = (record: IdleUseRecord | null) => {
    const wall = ports.now(), mono = ports.monotonic();
    const t = Math.max(wall, record?.highWater ?? 0, anchor ? anchor.at + Math.max(0, mono - anchor.mono) : 0);
    anchor = { at: t, mono };
    return t;
  };
  const read = (): { kind: 'missing' } | { kind: 'invalid' } | { kind: 'valid'; record: IdleUseRecord } => {
    let value: unknown;
    try { value = ports.read(); } catch { return { kind: 'invalid' }; }
    if (value === undefined) return { kind: 'missing' };
    return validIdleRecord(value) ? { kind: 'valid', record: value } : { kind: 'invalid' };
  };
  const persist = (lastUseAt: number, highWater: number) => ports.write({ format: idleUseFormat, lastUseAt, highWater });
  const recordUse = () => serial(async () => {
    if (!ports.linked()) return;
    const found = read();
    if (found.kind === 'invalid') return; // never overwrite an off-schema record with a renewal
    const t = effective(found.kind === 'valid' ? found.record : null);
    await persist(t, t);
  });
  return Object.freeze({
    recordUse,
    status(): IdleStatus {
      if (!ports.linked()) return Object.freeze({ state: 'unlinked', daysLeft: 0 });
      const found = read();
      if (found.kind === 'invalid') return Object.freeze({ state: 'expired', daysLeft: 0 });
      // Missing: check() initializes it at startup; until then the full window remains.
      if (found.kind === 'missing') return Object.freeze({ state: 'ok', daysLeft: expireAfterDays });
      const { phase, daysLeft } = idlePhase(found.record, effective(found.record));
      return Object.freeze({ state: phase, daysLeft });
    },
    async check(): Promise<IdlePhase | 'unlinked'> {
      if (!ports.linked()) return 'unlinked';
      if (ports.inUse?.() === true) await recordUse();
      // The whole decision runs inside the serialized job, so a second check either joins the expiry in flight or,
      // once it finished, finds this computer no longer linked: the expiry is entered exactly once.
      const out: { phase: IdlePhase | 'unlinked'; wait: Promise<unknown> | null } = { phase: 'unlinked', wait: null };
      await serial(async () => {
        if (!ports.linked()) return;
        if (expiring) { out.phase = 'expired'; out.wait = expiring; return; }
        const found = read();
        const t = found.kind === 'invalid' ? 0 : effective(found.kind === 'valid' ? found.record : null);
        out.phase = found.kind === 'invalid' ? 'expired' : found.kind === 'missing' ? 'ok' : idlePhase(found.record, t).phase;
        if (out.phase === 'expired') {
          const entered: Promise<unknown> = ports.expire().finally(() => { expiring = null; });
          expiring = entered; out.wait = entered;
          return;
        }
        if (found.kind === 'missing') await persist(t, t);
        else if (found.kind === 'valid' && t > found.record.highWater) await persist(found.record.lastUseAt, t);
      }).catch(() => undefined);
      if (out.wait) await out.wait.catch(() => undefined);
      return out.phase;
    },
  });
}

/**
 * Wraps the unlink ports so only AUTHENTICATED contact renews: a watch socket renews when it ends having opened (the
 * wss upgrade with this device's auth succeeded) and was NOT closed as a revocation; a probe counts only when it
 * answered 'linked'. A socket that never opened, a probe that hit the network or a revocation renews nothing.
 * MSGR-11.116-DESKTOP: opening alone renews nothing. The relay may accept the upgrade and then close it 4403/4401, so
 * whether an opened socket was authenticated use is known only at its end: the opened signal just makes it in use.
 * `inUse()` is true while an opened socket has not ended, so the idle expiry's periodic check (createIdleExpiry
 * `inUse`) records use during a long-lived session; that check is the only renewal while a socket is open.
 */
export function renewingPorts(base: UnlinkPorts, recordUse: () => Promise<void>): { ports: UnlinkPorts; inUse(): boolean } {
  let open = 0;
  const renew = () => { void recordUse().catch(() => undefined); };
  const ports: UnlinkPorts = {
    ...base,
    watch: (auth) => {
      const socket = base.watch(auth);
      let counted = false;
      void socket.opened?.then(() => { counted = true; open++; });
      const ended = socket.ended.then((end: WatchEnd) => {
        if (counted) open--;
        if (end.opened && end.kind !== 'revoked') renew();
        return end;
      });
      return Object.freeze({ ...(socket.opened ? { opened: socket.opened } : {}), ended, close: () => socket.close() }) as RevocationSocket;
    },
    probe: async (auth) => {
      const answer: ProbeResult = await base.probe(auth);
      if (answer === 'linked') renew();
      return answer;
    },
  };
  return { ports, inUse: () => open > 0 };
}
