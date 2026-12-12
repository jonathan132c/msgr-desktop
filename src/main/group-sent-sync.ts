import { groupWasDisbanded } from './conversation-cutoff.js';
import { decodeAttachmentValue } from './attachments-codec.js';
import { unpad } from './sync-codec.js';
import { readApplied, type SyncStore } from './sync.js';
import type { GroupSentSync, TextContent } from './account-sync-codec.js';
import type { AccountState, Change, ReducerPorts } from './account-sync-reducers.js';
import type { replayOwnReaction } from './reactions.js';

/**
 * MSGR-6.20-DESKTOP: the own-device copy of a GROUP text or attachment (msgr-ios MSGR-6.19-IOS "Group sent sync", a published
 * content-schema extension; the wire form is account-sync-codec.ts GroupSentSync). Pure policy plus the one reducer change, main
 * process only; nothing logs, and nothing here imports account-sync-reducers.ts at runtime (no import cycle).
 *   - receive: ONE outgoing sent row in the held group's chat per copy (`groupsent:<own>:<ts>`, so a replay under a new guid, a
 *     relaunch and this computer's own send add nothing). The key is deliberately NOT a `sent:` key: deleteCandidates(), receipts
 *     and accountView().sent keep their 1:1-only meaning. An attachment copy records the key ONLY (no row, pointer or download),
 *     as on iOS, which stores only the text copy. A group this computer does not hold, or one it wiped (the disband tombstone),
 *     writes nothing: account-sync.ts refuses it before any reducer runs (`unknown-group`), and the effect re-checks it.
 *   - send: groupSentText / groupSentAttachment build the event for an ACCEPTED group send (anything but unsupported or
 *     unavailable); account-sync.ts emit() applies it locally and seals it to every OTHER own device (never this one).
 */
export const groupSentKey = (own: string, timestamp: number) => `groupsent:${own}:${timestamp}`;

/** True only when the applied snapshot names the group and it was not wiped here. Throws on an unreadable applied state. */
export function heldGroup(store: Pick<SyncStore, 'get'>, groupId: string): boolean {
  const applied = readApplied(store);
  return applied !== null && applied.groups.some((g) => g.groupId === groupId) && !groupWasDisbanded(store, groupId);
}

export type GroupSentHelpers = Readonly<{ messageKey(author: string, timestamp: number): string; deleted(state: AccountState, msg: string): boolean;
  replayOwnReaction: typeof replayOwnReaction }>;

/** The reducer of one group copy: null when the message was deleted or its groupsent key is already held (the replay rule). */
export function groupSentChange(state: AccountState, e: GroupSentSync, own: string, helpers: GroupSentHelpers): Change | null {
  const key = groupSentKey(own, e.timestamp), msg = helpers.messageKey(own, e.timestamp), content = e.content;
  if (state.versions[key] || helpers.deleted(state, msg)) return null;
  const set = { [key]: [e.timestamp, e.groupId] as const };
  if (content.kind !== 'text') return { set, drop: [], effect: null };
  return { set, drop: [], effect: async (ports: ReducerPorts) => {
    if (!heldGroup(ports.store, e.groupId)) return;
    const applied = readApplied(ports.store);
    const id = applied?.conversations.find((c) => c.kind === 'group' && c.groupId === e.groupId)?.id ?? ports.drafts?.conversationFor('group', e.groupId) ?? null;
    if (id === null) return;
    const expiresAt = content.expireTimerSeconds ? e.timestamp + content.expireTimerSeconds * 1000 : null;
    await ports.history?.recordMessageHistory([{ conversationId: id, id: msg, at: e.timestamp, outgoing: true, text: content.body.slice(0, 4096), expiresAt,
      quote: content.quote ? helpers.messageKey(content.quote.authorAci, content.quote.timestamp) : null }]);
    await helpers.replayOwnReaction(state.versions, ports.history, id, msg, own);
    await ports.activity?.recordConversationActivity(id, { at: e.timestamp, unreadCount: 0, mentioned: false });
  } };
}

/** `unsupported` and `unavailable` are the lane's refusals: a group send that was not accepted sends no copy. */
const accepted = (state: string) => state !== 'unsupported' && state !== 'unavailable';

/** The copy of an accepted group text, or null (nothing to send). `content` is the exact text document the group batch carries. */
export function groupSentText(groupId: string, timestamp: number, content: TextContent, state: string): GroupSentSync | null {
  return accepted(state) ? { v: 1, kind: 'groupSentSync', groupId, timestamp, content } : null;
}

/** The copy of an accepted group attachment from its padded document (read before the caller zeroes it), or null. */
export function groupSentAttachment(groupId: string, timestamp: number, padded: Uint8Array, state: string): GroupSentSync | null {
  if (!accepted(state)) return null;
  let value: unknown;
  try { value = JSON.parse(unpad(padded).toString('utf8')); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const doc = value as Record<string, unknown>;
  if (decodeAttachmentValue(doc)?.groupId !== groupId) return null;
  return { v: 1, kind: 'groupSentSync', groupId, timestamp, content: doc as GroupSentSync['content'] & { kind: 'attachment' } };
}
