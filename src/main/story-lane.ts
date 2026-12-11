import type { GroupOutgoingMessage, OutgoingMessage, SendAnswer } from './delivery-codec.js';
import type { MessagePorts, StoryLane } from './messages-api.js';
import { correctGroupDevices, membersOf, sendableGroup } from './messages-group.js';
import { blockedDirect, correctDirectDevices } from './messages-policy.js';
import { readMessagesProgress, type Outbound, type Progress, type Retained, type RetainedGroup } from './messages-progress.js';
import type { WireBundle } from './sync-codec.js';
import type { Ready } from './sync.js';

/**
 * The lane stories-post.ts sends a story through (MSGR-23.20-DESKTOP's 1:1 seal / correct, moved here unchanged out of messages.ts for
 * its size gate; MSGR-23.10-DESKTOP's group form). messages.ts owns every session, progress and group-key detail and hands this module
 * only the pieces it needs (`Internals`); nothing here reads a store key of its own.
 *   - seal(aci, doc) / correct(aci, answer): a story to ONE direct peer, every known device, envelope type `story`; never the own aci
 *     nor a blocked peer, never retained.
 *   - sealGroup(groupId, doc, timestamp): a story to a GROUP, sealed as a group text is (messages.ts deliverGroup): this device's
 *     sender key 1:1 to each member device lacking it (those documents are senderKeyDistribution, never a story), then `doc`
 *     groupEncrypt-ed ONCE into the group batch, each item tagged `story`. deliverGroup hands the batch back through `storyOut`
 *     instead of the outbox, so nothing is enqueued, counted or retained. Refused (null) when not ready, when the group is not one this
 *     account may send to (a synced, unblocked group it is an active member of) or when a seal fails or a safety-number hold applies.
 *     MSGR-11.244-DESKTOP nit 1: like the 1:1 seal (first = true) the group seal waits at most firstFetchWaitMs (the injected timer) for each
 *     GET /v1/keys download, so a stalled one frees the lane and answers null ('unreached': the post fails and its retry reuses the
 *     timestamp): a hand-off's late fetch is kept for the retry, a registration id's late fetch is dropped. deliverGroup derives the
 *     bound from storyItems, so a group TEXT, attachment or typing item keeps its unbounded, retained fetches.
 *   - correctGroup(groupId, answer): a group send's 409/410 applied to the group's device sets, only for the synced active members.
 * Named residual: `doc` crosses deliverGroup as a base64 string, which cannot be zeroed (as MSGR-11.212 for groupKey and group typing);
 * the Buffers on either side are zeroed by their owners.
 */
export interface StoryLaneInternals {
  lane<T>(work: () => Promise<T>): Promise<T>;
  ready(): Ready | null;
  seal(r: Ready, item: Retained, bundles: Map<string, Promise<WireBundle | null>>, first: boolean, doc: Buffer):
    Promise<Readonly<{ devices: readonly number[]; messages: OutgoingMessage[] }> | null>;
  refreshed(r: Ready, aci: string, devices: readonly number[]): Promise<void>;
  save(r: Ready, progress: Progress): Promise<unknown>;
  deliverGroup(r: Ready, item: RetainedGroup): Promise<boolean>;
  /** The items messages.ts seals as stories (envelope type `story`), and the sealed group batches it hands back for them. */
  storyItems: WeakSet<Outbound>;
  storyOut: WeakMap<Outbound, GroupOutgoingMessage[]>;
  sendNow: MessagePorts['sendNow'];
}

export function createStoryLane(i: StoryLaneInternals): StoryLane {
  return Object.freeze({ send: i.sendNow,
    seal: (aci: string, doc: Buffer) => i.lane(async () => {
      const r = i.ready(), item: Retained = { peerAci: aci, timestamp: 0, doc: '' };
      if (!r || typeof aci !== 'string' || aci === r.ctx.aci || blockedDirect(r, aci)) return null;
      i.storyItems.add(item); const s = await i.seal(r, item, new Map(), true, doc);
      if (s) await i.refreshed(r, aci, s.devices);
      return s && Object.freeze({ messages: s.messages, devices: s.devices });
    }).catch(() => null),
    correct: (aci: string, answer: SendAnswer) => i.lane(async () => {
      const r = i.ready(), progress = r ? readMessagesProgress(r.store) : null, changed = !!r && !!progress && correctDirectDevices(progress, aci, answer);
      if (r && progress && changed) await i.save(r, progress); return changed; }).catch(() => false),
    sealGroup: (groupId: string, doc: Buffer, timestamp: number) => i.lane(async () => {
      const r = i.ready();
      if (!r || typeof groupId !== 'string' || !Number.isSafeInteger(timestamp) || timestamp < 0 || !sendableGroup(r, groupId)) return null;
      const item: RetainedGroup = { groupId, timestamp, doc: doc.toString('base64') };
      i.storyItems.add(item); // MSGR-11.244-DESKTOP nit 1: a story item is what makes deliverGroup bound its bundle waits by firstFetchWaitMs
      const delivered = await i.deliverGroup(r, item), messages = i.storyOut.get(item);
      i.storyOut.delete(item);
      return delivered && messages && messages.length > 0 ? Object.freeze({ messages }) : null;
    }).catch(() => null),
    correctGroup: (groupId: string, answer: SendAnswer) => i.lane(async () => {
      const r = i.ready(), progress = r ? readMessagesProgress(r.store) : null;
      if (!r || !progress || typeof groupId !== 'string' || !correctGroupDevices(progress, groupId, r.ctx.aci, new Set(membersOf(r, groupId) ?? []), answer)) return false;
      await i.save(r, progress); return true;
    }).catch(() => false) });
}
