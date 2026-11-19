import type { LinkedDeviceContext } from './identity-adapter.js';
import type { PendingRevocation } from './wipe.js';

/**
 * Unlinking (MSGR-12.9-DESKTOP): the two ways this computer stops being a linked device, both ending in the SAME wipe.
 *   - Phone revocation while running: a main-process watcher holds this device's authenticated socket and observes
 *     how the server closes it (the watcher itself reads no frame and acks nothing; MSGR-12.12-DESKTOP's delivery session
 *     rides the same socket through unlink-ports' SocketLink, and this loop stays its only owner). A close with
 *     4403 (device unlinked) or 4401 (account deleted) is an explicit server revocation and wipes once. Any other end
 *     (network loss, error, replaced, refused upgrade) is NOT a revocation. When the upgrade failed before the socket
 *     opened, the watcher asks one authenticated probe whether the credentials still hold (401 = revoked, wipe); a socket
 *     that opened has just proved them, so its end is not probed. Either way it reconnects with bounded, jittered backoff
 *     and never wipes. Only a socket that stayed open for stableOpenMs resets that backoff, so a server that closes each
 *     socket right after it opens (4409 replaced, 1011/1013) cannot hold the watcher in a 1 s reconnect loop.
 *   - Unlink this computer, confirmed: the confirmed unlink is first made durable (the wipe marker, carrying this
 *     device id, so when that write landed a quit, crash or power loss during the DELETE still finishes the wipe at the
 *     next start; a marker that could not be written covers nothing, and the wipe then relies on key.wrapped going first), then
 *     DELETE /v1/devices/<this deviceId> with this device's auth, then the wipe whatever the outcome. When the server did not confirm (network failure, 5xx, ...), the wipe records the remaining
 *     remote revocation as this device id only; the credentials are never kept or written back. Over an UNREADABLE
 *     store no id or credential can be read, so nothing is sent and the wipe records the revocation as owed for an
 *     unknown id ('unknown'), which the settings screen names so the user removes this computer on the phone.
 *   - Relay idle expiry (MSGR-12.10-DESKTOP, idle-expiry.ts): 45 days without use; expireIdle() is the same wipe, owing
 *     nothing remotely (the relay already unlinked this device).
 * After the wipe this service never authenticates again: only a NEW link (a fresh service) can.
 */
export type DeviceAuth = { username: string; password: string };
/** How the socket ended; `openMs` is how long it stayed open (0 when it never opened). */
export type WatchEnd = Readonly<{ kind: 'revoked' | 'network'; code: number; opened: boolean; openMs: number }>;
export interface RevocationSocket {
  /** Resolves once with how the socket ended; never rejects. */
  readonly ended: Promise<WatchEnd>;
  /** Resolves once the authenticated upgrade succeeded (MSGR-12.10-DESKTOP renewal evidence); stays pending otherwise. */
  readonly opened?: Promise<void>;
  close(): void;
}
export type ProbeResult = 'revoked' | 'linked' | 'network';
export interface UnlinkPorts {
  /** Synchronous protected-output invalidation, before marker persistence or network waits. */
  protect?(): void;
  context(): LinkedDeviceContext;
  /** Opens the authenticated socket the watcher observes. */
  watch(auth: DeviceAuth): RevocationSocket;
  /** One authenticated request that tells revoked credentials (401) from a live link or an unreachable server. */
  probe(auth: DeviceAuth): Promise<ProbeResult>;
  /** Persists a confirmed unlink of `deviceId` (wipe.ts recordUnlinkIntent) before the DELETE is sent; deletes nothing. */
  markUnlink(deviceId: number): Promise<void>;
  /** DELETE /v1/devices/:deviceId; resolves with the HTTP status. */
  deleteDevice(auth: DeviceAuth, deviceId: number): Promise<number>;
  /** The shared local wipe; `pendingDeviceId` is set only when the remote revocation is still owed. */
  wipe(pendingDeviceId: PendingRevocation): Promise<void>;
  /** Backoff wait between reconnects. */
  delay(ms: number): Promise<void>;
  /** The jitter source in [0, 1]; Math.random when absent. */
  random?(): number;
}
export type UnlinkState = 'unlinked' | 'watching' | 'unlinking' | 'wiped' | 'stopped';
export interface UnlinkService {
  /** Starts the revocation watcher when this computer is linked; idempotent. */
  start(): void;
  /**
   * Unlink this computer (confirmed): remote revocation attempt, then the wipe. Joins a wipe already in flight;
   * otherwise refuses contexts other than ready-for-initial-sync and unreadable without stopping work or changing state.
   */
  confirmUnlink(): Promise<'unlinked' | 'failed'>;
  /**
   * Relay idle expiry (MSGR-12.10-DESKTOP): 45 days without use. The relay has already unlinked this device, so nothing
   * is owed remotely and nothing is sent: the SAME wipe as a revocation (wipeOnce(null)), joining any wipe in flight.
   */
  expireIdle(): Promise<'unlinked' | 'failed'>;
  state(): UnlinkState;
  /** Resolves when the in-flight wipe (if any) finished; for tests and the probe. */
  settled(): Promise<void>;
  stop(): void;
}
/** Reconnect backoff: 1 s doubling to a 60 s ceiling; only a socket that stayed open for stableOpenMs resets it. */
export const backoffMs = (attempt: number) => Math.min(1000 * 2 ** Math.min(attempt, 6), 60000);
/** How long a socket must stay open before its end counts as a fresh start (the backoff ceiling). */
export const stableOpenMs = 60000;
/** Equal jitter: a wait in [ms/2, ms], so clients one server restart dropped together do not reconnect together. */
export const jitteredMs = (ms: number, random: number) => Math.round(ms / 2 + (ms / 2) * Math.min(Math.max(random, 0), 1));
/** The DELETE statuses that mean nothing remains to revoke remotely: done (204), already gone (404), already revoked (401). */
export const remoteDoneStatuses = Object.freeze([204, 401, 404] as const);

export function createUnlinkService(ports: UnlinkPorts): UnlinkService {
  let state: UnlinkState = 'unlinked', generation = 0;
  let socket: RevocationSocket | null = null, wiping: Promise<'unlinked' | 'failed'> | null = null;
  const halt = () => { generation++; socket?.close(); socket = null; };
  const linked = () => { const ctx = ports.context(); return ctx.state === 'ready-for-initial-sync' ? ctx : null; };
  // Exactly one wipe per service: a second revocation signal or a second confirm joins the first.
  const wipeOnce = (pending: PendingRevocation) => {
    ports.protect?.();
    wiping ??= (async () => {
      halt(); state = 'wiped';
      try { await ports.wipe(pending); return 'unlinked' as const; } catch { return 'failed' as const; }
    })();
    return wiping;
  };
  async function watch(gen: number): Promise<void> {
    let attempt = 0;
    while (gen === generation) {
      const ctx = linked();
      if (!ctx) { state = 'unlinked'; return; }
      const auth = ctx.deviceAuth();
      socket = ports.watch(auth);
      const end = await socket.ended;
      if (gen !== generation) return;
      socket = null;
      if (end.kind === 'revoked') { await wipeOnce(null); return; }
      if (!end.opened) {
        const probed = await ports.probe(auth).catch((): ProbeResult => 'network');
        if (gen !== generation) return;
        if (probed === 'revoked') { await wipeOnce(null); return; }
      }
      if (end.opened && end.openMs >= stableOpenMs) attempt = 0;
      await ports.delay(jitteredMs(backoffMs(attempt++), (ports.random ?? Math.random)()));
    }
  }
  return Object.freeze({
    state: () => state,
    settled: async () => { await wiping; },
    stop: () => { halt(); if (state !== 'wiped') state = 'stopped'; },
    expireIdle: () => wipeOnce(null),
    start(): void {
      if (state !== 'unlinked' || wiping || !linked()) return;
      state = 'watching';
      const gen = ++generation;
      void watch(gen).catch(() => { if (gen === generation) state = 'unlinked'; });
    },
    async confirmUnlink(): Promise<'unlinked' | 'failed'> {
      ports.protect?.();
      if (wiping) return wiping;
      const current = ports.context();
      if (current.state !== 'ready-for-initial-sync' && current.state !== 'unreadable') return 'failed';
      const ctx = current.state === 'ready-for-initial-sync' ? current : null;
      halt(); state = 'unlinking';
      // Unreadable: no id or credential to send with, so the revocation stays owed for an unknown device id.
      let pending: PendingRevocation = current.state === 'unreadable' ? 'unknown' : null;
      if (ctx) {
        pending = ctx.deviceId;
        // Durable BEFORE the network: if this marker landed and the app stops during the DELETE, startup finds it and
        // finishes the wipe (recording the revocation as owed). A failed write is not fatal, but then a stop during the
        // DELETE leaves no marker and nothing is finished at the next start; the wipe below tries the marker again and
        // deletes key.wrapped first either way.
        await ports.markUnlink(ctx.deviceId).catch(() => undefined);
        try {
          const status = await ports.deleteDevice(ctx.deviceAuth(), ctx.deviceId);
          if ((remoteDoneStatuses as readonly number[]).includes(status)) pending = null;
        } catch { /* network-unavailable: the wipe still runs and records the remaining remote work */ }
      }
      return wipeOnce(pending);
    },
  });
}

/** The steps main.ts composes into the wipe port, in the order wipeSequence() runs them. */
export interface WipeSteps {
  /** Stops the link flow and every in-flight provisioning socket. */
  stopLink(): void;
  /** Closes the open device store (zeroing its in-memory keys) and forgets it. */
  closeStore(): Promise<void>;
  /** wipe.ts wipeDeviceState() over userData. */
  wipeState(pendingDeviceId: PendingRevocation): Promise<void>;
  /** Composes a fresh store + link flow (a new code, unauthenticated provisioning socket only). */
  relink(): Promise<void>;
  /** Every open window, reloaded to the exact bundled entrypoint (its account state is gone with the page). */
  resetWindows(): void;
}
/**
 * The wipe port: stop linking, close the store, wipe, reset every window, relink. The windows are reset even when the
 * wipe itself failed (a marker that landed then finishes it at the next start; with no marker nothing does), so no
 * window keeps showing account state.
 */
export function wipeSequence(steps: WipeSteps): (pendingDeviceId: PendingRevocation) => Promise<void> {
  return async (pendingDeviceId) => {
    steps.stopLink();
    try {
      await steps.closeStore();
      await steps.wipeState(pendingDeviceId);
    } finally { steps.resetWindows(); }
    await steps.relink();
  };
}
