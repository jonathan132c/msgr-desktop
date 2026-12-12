import type { SendAnswer } from './delivery-codec.js';
import type { GroupWipe, WipeStore } from './group-wipe.js';
import { groupHeld } from './group-wipe.js';
import type { GroupsClient } from './groups-ports.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { MessageRefusal } from './messages-api.js';
import { activeIn, windowed } from './messages-group.js';
import type { PeerGroupDisband } from './messages-codec.js';
import { readApplied } from './sync.js';
import { isLowerUuid } from './sync-codec.js';

/**
 * A received groupDisband (MSGR-33.14-DESKTOP), main process only. The document is a HINT: it never deletes anything by itself.
 * messages.ts (a peer's, after authorize-before-decrypt) and sync.ts (an own device's, which arrives as an ordinary prekey /
 * ciphertext envelope from this aci) hand it to received(), which
 *   - ignores it, with NO request, when the envelope carried a group tag (`unsupported`), the group is not held, or the sender is not
 *     an active member of the held group (messages-group.ts activeIn: a stranger cannot make this computer ask the relay about a
 *     group, msgr-android MSGR-11.230 parity), and makes no second request while a check for that group is still pending;
 *   - otherwise journals the group in ONE sealed inbox/group-disband msgr-group-disband/1 {format, pending: [groupId]} (bounded,
 *     off-schema = `unavailable`, never overwritten) and schedules a DETACHED check (never awaited here: received() runs on the
 *     message lane and the wipe needs that lane), then answers null.
 * A check is one GET /v1/groups/<id> through the production group client: found (200) or forbidden (403) drops the hint and deletes
 * nothing; the relay handler's own 404 "no such group" wipes (group-wipe.ts, THE one routine) and then drops it; an unanswered
 * request, a bare 404 or anything else keeps the hint, and resume() (main.ts: every authenticated reconnect) asks again, first
 * finishing any interrupted wipe. No timer exists: the retry is the next connect.
 * gone(groupId) is the production group client's observer (groups-ports.ts): any GET / PATCH the relay answered 404 "no such group"
 * for a held group wipes it, whichever route and whoever asked. answered(entry, answer) covers PUT /v1/groups/<id>/messages, whose 404
 * (delivery-codec `unknown-recipient`) has no body to verify: it only triggers the same GET check for a held group.
 * Never creates or touches a 1:1 conversation, message request, delivery receipt or notification. Nothing logs.
 */
export const disbandNamespace = 'inbox', disbandRecordId = 'group-disband', disbandFormat = 'msgr-group-disband/1';
/** Groups whose check may be pending at once; resume() asks the relay about at most resumeConcurrency of them at a time. */
export const maxPendingDisbands = 64, resumeConcurrency = 4;
export interface GroupDisbandPorts {
  /** The open device store, or null (closed, wiping). */
  store(): WipeStore | null;
  context(): LinkedDeviceContext;
  /** The production group client (groups-ports.ts httpsGroups, built with this service's gone()), or null while unconfigured. */
  client(): Pick<GroupsClient, 'get'> | null;
  wipe: Pick<GroupWipe, 'wipe' | 'resume' | 'settled'>;
}
export interface GroupDisband {
  /** A decrypted groupDisband from `senderAci` (`groupTag`: the envelope's group, null for a 1:1 one): null = journalled or dropped silently. */
  received(senderAci: string, doc: PeerGroupDisband, groupTag: string | null): Promise<MessageRefusal | null>;
  /** The group client's observer: the relay answered 404 "no such group" for `groupId`; wipes it when held. Never throws, never awaited by the caller. */
  gone(groupId: string): void;
  /** delivery.ts answered(): a group entry the relay answered unknown-recipient (404) triggers one check of that group. */
  answered(entry: Readonly<{ destinationAci: string; group?: true }>, answer: SendAnswer): void;
  /** Every authenticated (re)connect: finishes interrupted wipes, then re-asks the relay about every pending hint. Never throws. */
  resume(): Promise<void>;
  settled(): Promise<void>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** missing / null -> none; off-schema -> throws (fail closed, never overwritten). */
export function readDisbands(store: Pick<WipeStore, 'get'>): string[] {
  const v = store.get(disbandNamespace, disbandRecordId);
  if (v === undefined || v === null) return [];
  if (!isObject(v) || Object.keys(v).join() !== 'format,pending' || v.format !== disbandFormat || !Array.isArray(v.pending) || v.pending.length > maxPendingDisbands
    || !v.pending.every(isLowerUuid) || new Set(v.pending as string[]).size !== v.pending.length) throw new Error('group disband state unreadable');
  return [...(v.pending as string[])];
}

export function createGroupDisband(ports: GroupDisbandPorts): GroupDisband {
  const inFlight = new Set<Promise<unknown>>(), checking = new Map<string, Promise<void>>();
  const track = <T>(work: Promise<T>): Promise<T> => { inFlight.add(work); void work.finally(() => inFlight.delete(work)).catch(() => undefined); return work; };
  /** Writes the pending list through `edit`, only when it changed; throws on an off-schema record or a closed store. */
  const journal = async (edit: (pending: string[]) => string[]): Promise<void> => {
    const store = ports.store();
    if (!store) throw new Error('device store closed');
    const before = readDisbands(store), after = edit(before);
    if (after.length > maxPendingDisbands) throw new Error('group disband refused');
    if (after.length !== before.length || after.some((g, i) => g !== before[i])) await store.put(disbandNamespace, disbandRecordId, { format: disbandFormat, pending: after });
  };
  const held = (groupId: string): boolean => { try { const s = ports.store(); return !!s && groupHeld(s, groupId); } catch { return false; } };
  /** ONE GET of the group; true when the hint is settled and may be dropped, false when it must wait for the next connect. */
  async function ask(groupId: string): Promise<boolean> {
    const client = ports.client();
    if (!client) return false;
    const answer = await client.get(groupId).catch(() => null);
    if (!answer) return false;
    if (answer.state === 'found' || answer.state === 'forbidden') return true; // the group exists: the document is dropped, nothing is deleted
    if (answer.state === 'missing' && answer.noSuchGroup === true) return await ports.wipe.wipe(groupId) !== 'unavailable';
    return false; // offline, a bare or route-not-found 404: nothing proven, asked again on the next connect
  }
  /** One check per group at a time; `pending` = it is journalled, so a settled answer also drops it. */
  const check = (groupId: string, pending: boolean): Promise<void> => {
    const running = checking.get(groupId);
    if (running) return running;
    const flight = (async () => {
      if (await ask(groupId) && pending) await journal((list) => list.filter((g) => g !== groupId));
    })().catch(() => undefined).finally(() => { checking.delete(groupId); });
    checking.set(groupId, flight);
    return track(flight);
  };
  return Object.freeze({
    async received(senderAci: string, doc: PeerGroupDisband, groupTag: string | null): Promise<MessageRefusal | null> {
      if (groupTag !== null) return 'unsupported';
      const store = ports.store();
      if (!store) return 'unavailable';
      try {
        // Not held, or sent by someone who is not an active member of it: dropped with no request.
        if (!activeIn(readApplied(store), doc.groupId, senderAci)) return null;
        if (readDisbands(store).includes(doc.groupId)) return null;
        await journal((list) => [...list, doc.groupId]);
      } catch { return 'unavailable'; }
      void check(doc.groupId, true);
      return null;
    },
    gone(groupId: string) {
      if (isLowerUuid(groupId)) void ports.wipe.wipe(groupId);
    },
    answered(entry: Readonly<{ destinationAci: string; group?: true }>, answer: SendAnswer) {
      if (answer?.kind !== 'unknown-recipient' || entry?.group !== true || !isLowerUuid(entry.destinationAci) || !held(entry.destinationAci)) return;
      void check(entry.destinationAci, false);
    },
    resume: () => track((async () => {
      try {
        await ports.wipe.resume();
        const store = ports.store();
        if (!store) return;
        // At most resumeConcurrency GETs at once, so a reconnect never bursts every pending check at the relay.
        await windowed(readDisbands(store), resumeConcurrency, (groupId) => check(groupId, true), () => false);
      } catch { /* an unreadable journal changes nothing; the next connect asks again */ }
    })()),
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); await ports.wipe.settled(); },
  });
}
