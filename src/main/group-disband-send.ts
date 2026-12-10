import { readAccountProgress } from './account-sync.js';
import { maxBatchMessages, maxDeviceId, type OutgoingMessage, type SendAnswer } from './delivery-codec.js';
import type { Chats } from './chats.js';
import type { GroupWipe } from './group-wipe.js';
import type { GroupsClient } from './groups-ports.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { OwnDeviceSessions } from './link-native.js';
import { bundleConcurrency } from './messages-api.js';
import { encodeGroupDisband } from './messages-codec.js';
import { settledWithin, windowed } from './messages-group.js';
import type { PinLane } from './pins.js';
import { primaryDeviceId, type Ready, type SyncStore } from './sync.js';
import type { SyncedGroup, WireBundle } from './sync-codec.js';
import type { DeviceAuth } from './unlink.js';

/**
 * An admin disbands a group from this computer (MSGR-33.5-DESKTOP), main process only. The renderer reaches it only through
 * group-disband-boundary.ts by the chat list's opaque row ref; the receive / wipe half (group-disband.ts, group-wipe.ts) and the
 * groupDisband codec (messages-codec.ts encodeGroupDisband) are MSGR-33.14-DESKTOP's and reused here unchanged. disband(ref):
 *   1. THE privileged check, before anything can reach the network: the listed GROUP chat's STORED roster must name this account
 *      an admin. Anyone else (a member, a pending member, a roster this account is not on) answers `forbidden` with ZERO requests,
 *      whatever the renderer sent (a forged IPC call included). A malformed ref or a non-group chat is refused whole (it throws);
 *      a chat not listed, an unlinked or stopped service, an unreadable own-device set or a message path that is down answers
 *      `unavailable`, again before any request, so the irreversible DELETE is never made without a way to tell the others.
 *   2. The last-known roster is captured BEFORE the DELETE: the stored active members (never a pending one) other than this
 *      account, and this account's other devices (the persisted own-device set, this device never in it).
 *   3. ONE DELETE /v1/groups/<id> (groups-ports.ts delete). Only a 204 goes on: `forbidden` (the relay's 403, whatever the stored roster
 *      said) and `offline` (never sent, a lost answer, a 5xx, a bare or router 404, no client) answer as they are with NOTHING
 *      written, sealed or sent; the relay handler's own 404 "no such group" answers `gone` (the group is already disbanded: the
 *      group client's observer has started THE wipe, which this call joins (single-flight) before it answers, and no document is
 *      sent for a disband this call did not make).
 *   4. After the 204 the one document {"groupId", "kind": "groupDisband", "timestamp", "v": 1} (encodeGroupDisband) is sent 1:1,
 *      ordinary session encryption, to every device of every captured member over the message path's lane (messages.ts
 *      pinLane() queue(): the SAME seal as a text, a durable PUT /v1/messages/<aci> outbox entry tagged with the libsignal form,
 *      `ciphertext` on an established session and `prekey` on one the peer has not answered yet; its 409 / 410 corrected from the
 *      persisted per-peer device set; retained and re-sent after a reconnect when it cannot be sealed now). No history row,
 *      activity entry, request, receipt or notification is written, so no 1:1 conversation is created or touched.
 *   5. This account's other devices get the same document through the own-device sessions (link-native.ts ownDeviceSessions),
 *      sealed on the initial sync's queue (`exclusive`; a session is installed from GET /v1/keys/<own aci>/<device> when none is held
 *      or a 410 named it) and sent with delivery.ts sendNow (ephemeral: id prefix group-disband-, destination this aci, one entry
 *      to every device but this one). A 409 adds the devices it names missing and drops the extra ones (never this device, never
 *      the primary), a 410 refreshes the device, each at most maxDisbandCorrections times, and every send is bounded by
 *      disbandSendDeadlineMs on the injected timer (a stalled socket). Unreached own devices do not change the answer: they learn
 *      from the group route's own 404 (group-disband.ts gone()).
 *   6. The document's Buffer is zeroed, then THE local wipe (group-wipe.ts wipe(groupId): conversation, messages, reactions, pins,
 *      drafts, attachment files, keys, notifications) runs and the answer is `disbanded`. A wipe that answers `unavailable` (or
 *      throws) is journalled and finished on the next authenticated connect (group-wipe.ts resume()).
 * Residuals, named: the own-device sends are ephemeral and this module keeps no journal of its own, so a quit or socket loss right
 * after the 204 leaves the hint unsent to own devices and to peers not yet queued (the DELETE is the truth; every other client wipes
 * on its own group route's 404, MSGR-33.14-DESKTOP); a blocked member or one whose changed safety number is unaccepted is a recipient
 * like any member (its entry waits retained until accepted). Calls run one at a time. Nothing logs: no group name, message text or key.
 */
export const maxDisbandCorrections = 2;
/** One own-device send's own deadline (as stories-post.ts): past it the send counts as not reached. */
export const disbandSendDeadlineMs = 10_000;
/** Every own-device disband send's sendNow id starts with this, never `message-` or `account-sync-`, so no answered() hook acts on it. */
export const disbandIdPrefix = 'group-disband-';
export type DisbandState = 'disbanded' | 'forbidden' | 'offline' | 'gone' | 'unavailable';

export interface GroupDisbanderPorts {
  /** The open device store while linked, else null. */
  store(): SyncStore | null;
  context(): LinkedDeviceContext;
  chats(): Pick<Chats, 'listedChat'>;
  /** The MSGR-6.1 relay client (groups-ports.ts, built with the wipe's gone() observer); null when unconfigured (`offline`). */
  client(): Pick<GroupsClient, 'delete'> | null;
  /** messages.ts pinLane(): the 1:1 seal-and-queue lane the peers' documents ride; null while the message path is down. */
  lane(): Pick<PinLane, 'ready' | 'stamp' | 'queue'> | null;
  /** The own-device session layer for the ready context (sync-ports.ts syncSessions). */
  sessions(ready: Ready): OwnDeviceSessions | null;
  /** GET /v1/keys/<aci>/<deviceId> decoded (sync-ports.ts httpsKeyBundle). */
  fetchBundle(auth: DeviceAuth, aci: string, deviceId: number): Promise<WireBundle | null>;
  /** delivery.ts sendNow: one ephemeral batch; the relay's answer, or null when nothing was sent. */
  send(input: { id: string; destinationAci: string; timestamp: number; messages: readonly OutgoingMessage[] }): Promise<SendAnswer | null>;
  /** sync.ts exclusive(): sessions are used on the initial sync's serial queue. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** group-wipe.ts: THE one local wipe of a group. */
  wipe: Pick<GroupWipe, 'wipe'>;
  /** Runs `fn` once after `ms` (main.ts: an unref'd setTimeout); returns its cancel. Bounds every own-device send. */
  timer(fn: () => void, ms: number): () => void;
}
export interface GroupDisbander {
  /** Disbands the listed group chat `ref`; throws (refused whole) for a malformed ref or a chat that is not a group. */
  disband(ref: string): Promise<DisbandState>;
  settled(): Promise<void>;
  stop(): Promise<void>;
}

const refused = () => new Error('group refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const validDevice = (d: unknown): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= maxDeviceId;

export function createGroupDisbander(ports: GroupDisbanderPorts): GroupDisbander {
  let queue: Promise<unknown> = Promise.resolve(), stopped = false;
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const ready = (): Ready | null => {
    const store = ports.store(), ctx = ports.context();
    return !stopped && store && ctx.state === 'ready-for-initial-sync' ? { store, ctx } : null;
  };

  /** Seals `doc` to each of `devices` (sessions installed first where none is held or one is `refresh`ed), on the initial sync's queue; null when it cannot. */
  const sealOwn = (r: Ready, devices: readonly number[], refresh: ReadonlySet<number>, doc: Buffer): Promise<OutgoingMessage[] | null> => ports.exclusive(async () => {
    const sessions = ports.sessions(r);
    if (!sessions) return null;
    const messages: OutgoingMessage[] = [];
    for (const d of devices) {
      if (refresh.has(d) || !(await sessions.hasSession(d))) {
        const bundle = await ports.fetchBundle(r.ctx.deviceAuth(), r.ctx.aci, d).catch(() => null);
        if (!bundle || await sessions.install(bundle) !== 'installed') return null;
      }
      const sealed = await sessions.seal(d, doc);
      if (!sealed) return null;
      messages.push({ destinationDeviceId: d, destinationRegistrationId: sealed.registrationId, type: sealed.type, content: sealed.content });
    }
    return messages;
  });

  /** The document to this account's other devices: seal, send, and on a 409 / 410 correct the in-memory set and re-send (bounded). True once the relay answered 200. */
  async function reachOwn(r: Ready, timestamp: number, doc: Buffer, initial: readonly number[]): Promise<boolean> {
    const devices = new Set(initial), refresh = new Set<number>(), valid = (ids: readonly number[]) => ids.filter((d) => validDevice(d) && d !== r.ctx.deviceId);
    for (let round = 0; round <= maxDisbandCorrections && devices.size > 0 && devices.size <= maxBatchMessages; round++) {
      const messages = await sealOwn(r, [...devices].sort((a, b) => a - b), refresh, doc);
      if (!messages) return false;
      refresh.clear();
      const sending = ports.send({ id: `${disbandIdPrefix}${timestamp}`, destinationAci: r.ctx.aci, timestamp, messages }).catch(() => null);
      const answer = await settledWithin(sending, disbandSendDeadlineMs, ports.timer, null);
      if (answer?.kind === 'sent') return true;
      const before = [...devices].join(), after = new Set(devices);
      if (answer?.kind === 'mismatched-devices') {
        for (const d of valid(answer.extraDevices)) if (d !== primaryDeviceId) after.delete(d);
        for (const d of valid(answer.missingDevices)) after.add(d);
        devices.clear(); for (const d of after) devices.add(d);
        if ([...devices].join() === before) return false;
      } else if (answer?.kind === 'stale-devices') {
        const stale = valid(answer.staleDevices).filter((d) => devices.has(d));
        if (stale.length === 0) return false;
        for (const d of stale) refresh.add(d);
      } else return false;
    }
    return false;
  }

  async function wipeOnThisDevice(groupId: string, success: 'gone' | 'disbanded'): Promise<DisbandState> {
    try { return await ports.wipe.wipe(groupId) === 'unavailable' ? 'unavailable' : success; }
    catch { return 'unavailable'; }
  }

  return Object.freeze({
    disband(ref: string): Promise<DisbandState> {
      if (!isRef(ref)) throw refused();
      return serial(async (): Promise<DisbandState> => {
        const r = ready();
        if (!r) return 'unavailable';
        let group: SyncedGroup | null;
        try {
          const found = ports.chats().listedChat(ref);
          if (found && (found.kind !== 'group' || !found.groupId)) throw refused();
          group = found?.group ?? null;
        } catch (error) { if ((error as Error).message === 'group refused') throw error; return 'unavailable'; }
        if (!group) return 'unavailable';
        // THE privileged check: this account's role from the STORED roster, before anything that could reach the network.
        if (!group.members.some((m) => m.aci === r.ctx.aci && m.role === 'admin')) return 'forbidden';
        // The last-known roster, captured before the DELETE: every active member but this account, and this account's other devices.
        const peers = [...new Set(group.members.filter((m) => m.role !== 'pending' && m.aci !== r.ctx.aci).map((m) => m.aci))];
        let own: number[];
        try { own = readAccountProgress(r.store).devices.filter((d) => d !== r.ctx.deviceId); } catch { return 'unavailable'; }
        const lane = ports.lane(), laneReady = lane?.ready() ?? null;
        if (!lane || !laneReady) return 'unavailable';
        const client = ports.client();
        if (!client) return 'offline';
        const answer = await client.delete(group.groupId);
        if (answer.state === 'forbidden' || answer.state === 'offline') return answer.state;
        // The observer has already started THE wipe (detached); asking again joins it (single-flight), so `gone` is answered once it ran.
        if (answer.state === 'missing') return wipeOnThisDevice(group.groupId, 'gone');
        // 204: the group is gone from the relay. Tell every device of the captured roster (1:1), then wipe this computer's copy.
        const timestamp = lane.stamp(), doc = encodeGroupDisband(group.groupId, timestamp), text = doc.toString('base64');
        try {
          await windowed(peers, bundleConcurrency, async (aci) => {
            try { await lane.queue(laneReady, { peerAci: aci, timestamp, doc: text }, true); } catch { /* retained by the lane or refused */ }
            return true;
          }, () => false);
          if (own.length > 0) { try { await reachOwn(r, timestamp, doc, own); } catch { /* unreached own devices learn from the group route's 404 */ } }
        } finally { doc.fill(0); }
        return wipeOnThisDevice(group.groupId, 'disbanded');
      });
    },
    async settled(): Promise<void> { await queue.catch(() => undefined); },
    async stop(): Promise<void> { stopped = true; await queue.catch(() => undefined); },
  });
}
