import { encodeGroupKeyDocument } from './groups-codec.js';
import { bundleConcurrency } from './messages-api.js';
import { settledWithin, windowed } from './messages-group.js';
import type { PinLane } from './pins.js';
import { pad } from './sync-codec.js';

/**
 * The groupKey hand-off (MSGR-15.3-DESKTOP, moved here unchanged by MSGR-15.6-DESKTOP so Add members hands the key to ONLY the
 * newly added people through the same code Create uses). Main process only.
 */
/** The ONE bound on how long Create (or resume()) waits for the lane to take a new group's keys, whatever the group's size. */
export const handOffDeadlineMs = 5_000;
/** The production hand-off timer: unref'd, so a pending deadline never holds the process open. */
export const unrefTimer = (fn: () => void, ms: number) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); };

export interface HandOffPorts {
  /** messages.ts pinLane(): the 1:1 seal-and-queue lane the groupKey hand-off rides; null while the message path is down. */
  lane(): Pick<PinLane, 'ready' | 'stamp' | 'queue'> | null;
  /** Arms `fn` after `ms` (the hand-off deadline); returns its cancel. Defaults to an unref'd setTimeout. */
  timer?(fn: () => void, ms: number): () => void;
}

/** The groupKey document 1:1 to each member over the message path's lane (sealed per device there; retained offline); false
 *  when the lane is down, so nothing was handed over and the caller keeps the hand-off owed. The members are queued
 *  bundleConcurrency at a time, each a first attempt (a stalled bundle download holds its queue call at most firstFetchWaitMs,
 *  the key retained and leaving once that fetch lands), and the caller waits for all of it at most handOffDeadlineMs on the
 *  injected timer, whatever the group's size (the lane runs one call at a time, so N members can take N x firstFetchWaitMs).
 *  Past the deadline the queueing goes on in the background, nothing queued twice, under its own key copy zeroed once it
 *  settled (each document zeroed after its own call). Residual: a quit before the lane took a late member's key loses it.
 *  MSGR-11.212-DESKTOP nit 1, declined: `doc.toString('base64')` puts the padded key document in an immutable JS string no code
 *  can wipe. It is the lane's own contract: messages.ts pinLane's queue() takes the document as a base64 string and keeps it in
 *  the sealed (encrypted-at-rest) progress record for the offline re-send (messages-progress.ts Retained.doc), so the only real
 *  fix is a Buffer-typed lane contract across messages-api.ts / messages-progress.ts / outbox.ts, a cross-module change outside a
 *  nit ticket; a shorter-lived string would still be unwipeable. The zeroing claim covers the Buffers this module owns (key,
 *  held, doc), zeroed on every path. The same holds for CreateRecord's base64 key / stateCiphertext, which the sealed
 *  idempotency record must keep durably by design. */
export async function handOffGroupKey(ports: HandOffPorts, groupId: string, key: Buffer, revision: number, members: readonly string[]): Promise<boolean> {
  const lane = ports.lane(), r = lane?.ready() ?? null;
  if (!lane || !r) return false;
  const held = Buffer.from(key);
  const work = windowed(members, bundleConcurrency, async (aci) => {
    const doc = pad(encodeGroupKeyDocument(groupId, held, revision));
    try { await lane.queue(r, { peerAci: aci, timestamp: lane.stamp(), doc: doc.toString('base64') }, true); } catch { /* retained by the lane or refused */ } finally { doc.fill(0); }
    return true;
  }, () => false).finally(() => held.fill(0));
  await settledWithin(work, handOffDeadlineMs, ports.timer ?? unrefTimer, 'late' as const);
  return true;
}
