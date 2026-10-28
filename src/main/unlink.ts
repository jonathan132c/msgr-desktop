import type { LinkedDeviceContext } from './identity-adapter.js';

/**
 * Unlinking (MSGR-12.9-DESKTOP): the two ways this computer stops being a linked device, both ending in the SAME wipe.
 *   - Phone revocation while running: a main-process watcher holds this device's authenticated socket only to observe
 *     how the server closes it (it reads no frame and acks nothing; delivery is MSGR-12.12-DESKTOP's). A close with
 *     4403 (device unlinked) or 4401 (account deleted) is an explicit server revocation and wipes once. Any other end
 *     (network loss, error, replaced, refused upgrade) is NOT a revocation: the watcher asks one authenticated probe
 *     whether the credentials still hold (401 = revoked, wipe; otherwise reconnect with bounded backoff, never wipe).
 *   - Unlink this computer, confirmed: the confirmed unlink is first made durable (the wipe marker, carrying this
 *     device id, so a quit, crash or power loss during the DELETE still finishes the wipe at the next start), then
 *     DELETE /v1/devices/<this deviceId> with this device's auth, then the wipe whatever the outcome. When the server did not confirm (network failure, 5xx, ...), the wipe records the remaining
 *     remote revocation as this device id only; the credentials are never kept or written back.
 * After the wipe this service never authenticates again: only a NEW link (a fresh service) can.
 */
export type DeviceAuth = { username: string; password: string };
export type WatchEnd = Readonly<{ kind: 'revoked' | 'network'; code: number; opened: boolean }>;
export interface RevocationSocket {
  /** Resolves once with how the socket ended; never rejects. */
  readonly ended: Promise<WatchEnd>;
  close(): void;
}
export type ProbeResult = 'revoked' | 'linked' | 'network';
export interface UnlinkPorts {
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
  wipe(pendingDeviceId: number | null): Promise<void>;
  /** Backoff wait between reconnects. */
  delay(ms: number): Promise<void>;
}
export type UnlinkState = 'unlinked' | 'watching' | 'unlinking' | 'wiped' | 'stopped';
export interface UnlinkService {
  /** Starts the revocation watcher when this computer is linked; idempotent. */
  start(): void;
  /** Unlink this computer (confirmed): remote revocation attempt, then the wipe. */
  confirmUnlink(): Promise<'unlinked' | 'failed'>;
  state(): UnlinkState;
  /** Resolves when the in-flight wipe (if any) finished; for tests and the probe. */
  settled(): Promise<void>;
  stop(): void;
}
/** Reconnect backoff: 1 s doubling to a 60 s ceiling; a socket that opened resets it. */
export const backoffMs = (attempt: number) => Math.min(1000 * 2 ** Math.min(attempt, 6), 60000);
/** The DELETE statuses that mean nothing remains to revoke remotely: done (204), already gone (404), already revoked (401). */
export const remoteDoneStatuses = Object.freeze([204, 401, 404] as const);

export function createUnlinkService(ports: UnlinkPorts): UnlinkService {
  let state: UnlinkState = 'unlinked', generation = 0;
  let socket: RevocationSocket | null = null, wiping: Promise<'unlinked' | 'failed'> | null = null;
  const halt = () => { generation++; socket?.close(); socket = null; };
  const linked = () => { const ctx = ports.context(); return ctx.state === 'ready-for-initial-sync' ? ctx : null; };
  // Exactly one wipe per service: a second revocation signal or a second confirm joins the first.
  const wipeOnce = (pending: number | null) => {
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
      const probed = await ports.probe(auth).catch((): ProbeResult => 'network');
      if (gen !== generation) return;
      if (probed === 'revoked') { await wipeOnce(null); return; }
      if (end.opened) attempt = 0;
      await ports.delay(backoffMs(attempt++));
    }
  }
  return Object.freeze({
    state: () => state,
    settled: async () => { await wiping; },
    stop: () => { halt(); if (state !== 'wiped') state = 'stopped'; },
    start(): void {
      if (state !== 'unlinked' || wiping || !linked()) return;
      state = 'watching';
      const gen = ++generation;
      void watch(gen).catch(() => { if (gen === generation) state = 'unlinked'; });
    },
    async confirmUnlink(): Promise<'unlinked' | 'failed'> {
      if (wiping) return wiping;
      const ctx = linked();
      halt(); state = 'unlinking';
      let pending: number | null = null;
      if (ctx) {
        pending = ctx.deviceId;
        // Durable BEFORE the network: if the app stops during the DELETE, startup finds the marker and finishes the
        // wipe (recording the revocation as owed). A failed write is not fatal: the wipe below writes the marker again.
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
  wipeState(pendingDeviceId: number | null): Promise<void>;
  /** Composes a fresh store + link flow (a new code, unauthenticated provisioning socket only). */
  relink(): Promise<void>;
  /** Every open window, reloaded to the exact bundled entrypoint (its account state is gone with the page). */
  resetWindows(): void;
}
/**
 * The wipe port: stop linking, close the store, wipe, reset every window, relink. The windows are reset even when the
 * wipe itself failed (its marker then finishes it at the next start), so no window keeps showing account state.
 */
export function wipeSequence(steps: WipeSteps): (pendingDeviceId: number | null) => Promise<void> {
  return async (pendingDeviceId) => {
    steps.stopLink();
    try {
      await steps.closeStore();
      await steps.wipeState(pendingDeviceId);
    } finally { steps.resetWindows(); }
    await steps.relink();
  };
}
