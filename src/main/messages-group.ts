import { maxBatchMessages, type SendAnswer } from './delivery-codec.js';
import type { PeerSessions } from './link-native.js';
import type { MessagePorts, MessageRefusal } from './messages-api.js';
import type { PeerGroupDisband, PeerGroupKey, PeerScreenshotLock, PeerScreenshotPolicy, PeerStory } from './messages-codec.js';
import { device, type Progress } from './messages-progress.js';
import { readApplied, type Ready } from './sync.js';

/**
 * messages.ts group-send helpers (MSGR-14.1-DESKTOP), split out of messages.ts unchanged; pure, no state, nothing logs.
 * MSGR-14.17-DESKTOP moved membersOf / rosterOf / devicesOf / sendableGroup / needInstall here unchanged (messages.ts's size gate).
 */
/**
 * MSGR-33.14-DESKTOP: where a decrypted document that is not a message goes after authorize-before-decrypt: a story to stories.ts accept()
 * (MSGR-23.4-DESKTOP), a groupDisband to group-disband.ts received(). A refusal word, or null (kept or dropped silently); a missing port
 * or a rejection is `unavailable`. Writes no history, activity or receipt itself. MSGR-15.5-DESKTOP: a groupKey goes to the link joiner's
 * journal (groups-join.ts keyOffered), only from a 1:1 envelope (inside a group envelope it is `unsupported`).
 * MSGR-33.11-DESKTOP: a screenshotPolicy / screenshotLock goes to the `screenshots` port ONLY from a 1:1 envelope (a group tag is `unsupported`,
 * nothing changes); a lock is the sending DEVICE's report, so `deviceId` (the envelope's source device) rides with it.
 */
export async function handOffDocument(ports: Pick<MessagePorts, 'stories' | 'groupDisband' | 'groupJoins' | 'screenshots'>, aci: string,
  doc: PeerStory | PeerGroupDisband | PeerGroupKey | PeerScreenshotPolicy | PeerScreenshotLock, groupTag: string | null, deviceId = 0): Promise<MessageRefusal | null> {
  try {
    if (doc.kind === 'screenshotPolicy' || doc.kind === 'screenshotLock') {
      if (groupTag !== null) return 'unsupported';
      const screenshots = ports.screenshots();
      if (!screenshots) return 'unavailable';
      if (doc.kind === 'screenshotPolicy') await screenshots.received(aci, doc); else await screenshots.lockReceived(aci, deviceId, doc);
      return null;
    }
    if (doc.kind === 'groupKey' && groupTag !== null) return 'unsupported';
    const result = doc.kind === 'story' ? await ports.stories?.()?.accept(aci, doc, groupTag) : doc.kind === 'groupKey' ? await ports.groupJoins?.()?.keyOffered(aci, doc)
      : await ports.groupDisband?.()?.received(aci, doc, groupTag);
    return result === undefined ? 'unavailable' : result;
  } catch { return 'unavailable'; }
}
/** `fn` over `items`, at most `limit` at a time (one slice after another), results in order; stops after a slice with a `failed` result. */
export async function windowed<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>, failed: (r: R) => boolean): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length && !out.some(failed); i += limit) out.push(...await Promise.all(items.slice(i, i + limit).map(fn)));
  return out;
}
export type Applied = ReturnType<typeof readApplied>;
type AppliedGroup = NonNullable<Applied>['groups'][number];
type AppliedConversation = NonNullable<Applied>['conversations'][number];
/** THE active-member rule (one definition, so activeIn and activeGroupIndex cannot drift): the group and its unblocked conversation exist and `aci` is a non-pending member. */
const activeMember = (group: AppliedGroup | undefined, conv: AppliedConversation | undefined, aci: string): boolean =>
  !!group && !!conv && !conv.blocked && group.members.some((m) => m.aci === aci && m.role !== 'pending');
/** `aci` is an active (not pending) member of the synced group `groupId`, whose conversation is not blocked. */
export const activeIn = (applied: Applied, groupId: string | null | undefined, aci: string): boolean =>
  activeMember(applied?.groups.find((g) => g.groupId === groupId), applied?.conversations.find((c) => c.kind === 'group' && c.groupId === groupId), aci);
/**
 * MSGR-11.244-DESKTOP nit 2: activeIn / the group lookup for MANY groups over one applied state: the groups and the group conversations
 * are indexed ONCE (first one wins, as Array.find does, so a duplicate id answers what activeIn answers), then each question is two map
 * reads and the shared rule, not a scan of both arrays.
 */
export function activeGroupIndex(applied: NonNullable<Applied>): Readonly<{ group(groupId: string): AppliedGroup | undefined; active(groupId: string, aci: string): boolean }> {
  const groups = new Map<string, AppliedGroup>(), conversations = new Map<string, AppliedConversation>();
  for (const g of applied.groups) if (!groups.has(g.groupId)) groups.set(g.groupId, g);
  for (const c of applied.conversations) if (c.kind === 'group' && typeof c.groupId === 'string' && !conversations.has(c.groupId)) conversations.set(c.groupId, c);
  return Object.freeze({ group: (groupId: string) => groups.get(groupId), active: (groupId: string, aci: string) => activeMember(groups.get(groupId), conversations.get(groupId), aci) });
}
/**
 * MSGR-22.3-DESKTOP: the conversation a received typing naming `groupId` goes to: the synced group's own conversation, only when
 * the sender `aci` is an active member of that synced, unblocked group and, for a group envelope (`envelopeGroup`), the envelope
 * is that same group's; else null: an unknown group, a non-member or another group's envelope changes no entry.
 */
export function groupTypingConversation(r: Ready, groupId: string, aci: string, envelopeGroup: string | null): string | null {
  if (envelopeGroup !== null && envelopeGroup !== groupId) return null;
  let applied: Applied;
  try { applied = readApplied(r.store); } catch { return null; }
  if (!activeIn(applied, groupId, aci)) return null;
  return applied?.conversations.find((c) => c.kind === 'group' && c.groupId === groupId)?.id ?? null;
}
/** The synced group's active member acis (always the synced membership, so a later sync's removal counts); null when unknown. */
export function membersOf(r: Ready, groupId: string): string[] | null {
  let group: NonNullable<Applied>['groups'][number] | undefined;
  try { group = readApplied(r.store)?.groups.find((g) => g.groupId === groupId); } catch { return null; }
  return group ? group.members.filter((m) => m.role !== 'pending').map((m) => m.aci) : null;
}
/** The acis addressed: the synced active members, less those a 409 said have no device left (`absent`); never anyone else. */
export const rosterOf = (r: Ready, progress: Progress, groupId: string) => membersOf(r, groupId)?.filter((a) => !(progress.absent[groupId] ?? []).includes(a)) ?? null;
export const devicesOf = (progress: Progress, aci: string) => progress.devices[aci] ?? [1];
/** A group this computer may send to: synced, its conversation unblocked, this account an active (not pending) member. */
export function sendableGroup(r: Ready, groupId: string | null | undefined): boolean {
  try { return activeIn(readApplied(r.store), groupId, r.ctx.aci); } catch { return false; }
}
/** The devices of `aci` whose session must be (re)installed from a bundle before sealing (1:1 seals and the group hand-off). */
export async function needInstall(peers: PeerSessions, progress: Progress, aci: string): Promise<number[]> {
  const refresh = progress.refresh[aci] ?? [], out: number[] = [];
  for (const d of progress.devices[aci] ?? [1]) if (refresh.includes(d) || !(await peers.hasSession(aci, d))) out.push(d);
  return out;
}
const sortedSet =(ids: Iterable<number>) => [...new Set(ids)].sort((a, b) => a - b);
/**
 * A group entry's 409/410 applied to `progress` (messages.ts correctGroup, split out unchanged for the size gate): the device
 * sets corrected ONLY for acis in `members` (the synced group's active membership); true when anything about a member changed.
 */
export function correctGroupDevices(progress: Progress, groupId: string, own: string, members: ReadonlySet<string>, answer: SendAnswer): boolean {
  const ours = (a: { aci: string; deviceId: number }) => device(a.deviceId) && members.has(a.aci);
  const held = new Set(progress.distributed[groupId] ?? []), absent = new Set(progress.absent[groupId] ?? []);
  let relevant = false;
  if (answer.kind === 'mismatched-devices') {
    for (const a of (answer.missingAddresses ?? []).filter(ours)) {
      // A member a 409 left with no device starts from the devices the server names, never the default device 1.
      const known = progress.devices[a.aci] ?? (absent.has(a.aci) ? [] : [1]);
      absent.delete(a.aci); relevant = true;
      progress.devices[a.aci] = sortedSet([...known, a.deviceId]).slice(0, maxBatchMessages);
    }
    const extra = new Map<string, number[]>();
    for (const a of (answer.extraAddresses ?? []).filter(ours)) extra.set(a.aci, [...(extra.get(a.aci) ?? []), a.deviceId]);
    for (const [aci, ids] of extra) {
      const kept = devicesOf(progress, aci).filter((d) => !ids.includes(d));
      relevant = true;
      if (kept.length === 0 && aci !== own) absent.add(aci);
      else progress.devices[aci] = kept;
    }
  } else if (answer.kind === 'stale-devices') {
    for (const a of (answer.staleAddresses ?? []).filter(ours)) {
      progress.refresh[a.aci] = sortedSet([...(progress.refresh[a.aci] ?? []), a.deviceId]);
      held.delete(`${a.aci}.${a.deviceId}`); relevant = true;
    }
  }
  if (!relevant) return false;
  progress.distributed[groupId] = [...held].sort();
  if (absent.size > 0) progress.absent[groupId] = [...absent].sort(); else delete progress.absent[groupId];
  return true;
}
/**
 * MSGR-11.79-DESKTOP: `work`'s result, or `late` once `ms` passed first on the injected `timer` (cancelled when `work` settles
 * first). `work` itself keeps running: a send's first bundle fetch answers the IPC and frees the lane without abandoning it.
 */
export function settledWithin<T, L>(work: Promise<T>, ms: number, timer: (fn: () => void, ms: number) => () => void, late: L): Promise<T | L> {
  let cancel = (): void => undefined;
  return Promise.race([work, new Promise<L>((resolve) => { cancel = timer(() => resolve(late), ms); })]).finally(() => cancel());
}
