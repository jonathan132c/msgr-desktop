import { groupKeyBytes, isInviteLinkId } from './groups-codec.js';
import { isLowerUuid, strictBase64 } from './sync-codec.js';
import type { SyncStore } from './sync.js';

/**
 * The three sealed records of invite links (MSGR-15.5-DESKTOP), all in the per-record `inbox` namespace so none can fight a phone
 * snapshot merge (profile/linked-state is never written with a link, a journal or a candidate key):
 *   - inbox/group-invite/<groupId> msgr-group-invite/1 {format, groupId, linkId | null}: the link id THIS computer minted (the
 *     server never returns it again); null after Disable. Only the minting computer holds it (a named gap).
 *   - inbox/group-approve msgr-group-approve/1 {format, pending: [{groupId, aci, revision}]}: an admin's approved joiner whose
 *     groupKey is still owed (written after the 200, BEFORE the hand-off, dropped once the lane took it).
 *   - inbox/group-join msgr-group-join/1 {format, pending: [{groupId, role, revision, at, candidates: [{aci, key}]}]}: a joiner's
 *     join (journalled at `at`, ms on the injected clock), and up to maxCandidates keys offered for it, at most one per offering aci,
 *     that are not yet verified (never applied until the relay record proves them).
 * Every reader fails closed: an off-schema record throws and is never overwritten. Pure over the store; nothing logs.
 */
export const inviteFormat = 'msgr-group-invite/1', approveRecordId = 'group-approve', approveFormat = 'msgr-group-approve/1';
export const joinRecordId = 'group-join', joinFormat = 'msgr-group-join/1';
export const maxJournalEntries = 64, maxCandidates = 4;
export const inviteRecordId = (groupId: string) => `group-invite/${groupId}`;
type Store = Pick<SyncStore, 'get' | 'put'>;
export type ApproveEntry = Readonly<{ groupId: string; aci: string; revision: number }>;
export type JoinRole = 'admin' | 'member' | 'pending';
export type Candidate = Readonly<{ aci: string; key: string }>;
export type JoinEntry = Readonly<{ groupId: string; role: JoinRole; revision: number; at: number; candidates: readonly Candidate[] }>;

const unreadable = () => new Error('group state unreadable');
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>, expected: readonly string[]) => Object.keys(v).length === expected.length && expected.every((k) => Object.hasOwn(v, k));
const revisionOk = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 1;
const absent = (v: unknown) => v === undefined || v === null;

/** This computer's minted link id for the group: undefined when no record, null after Disable; throws when off-schema. */
export function readInviteRecord(store: Pick<Store, 'get'>, groupId: string): string | null | undefined {
  const v = store.get('inbox', inviteRecordId(groupId));
  if (absent(v)) return undefined;
  if (object(v) && keys(v, ['format', 'groupId', 'linkId']) && v.format === inviteFormat && v.groupId === groupId && (v.linkId === null || isInviteLinkId(v.linkId))) return v.linkId as string | null;
  throw unreadable();
}
export const writeInviteRecord = (store: Store, groupId: string, linkId: string | null) =>
  store.put('inbox', inviteRecordId(groupId), { format: inviteFormat, groupId, linkId });

function readList<T>(store: Pick<Store, 'get'>, id: string, format: string, entry: (v: unknown) => T | null): T[] {
  const v = store.get('inbox', id);
  if (absent(v)) return [];
  if (!object(v) || !keys(v, ['format', 'pending']) || v.format !== format || !Array.isArray(v.pending) || v.pending.length > maxJournalEntries) throw unreadable();
  const out = v.pending.map(entry);
  if (out.some((e) => e === null)) throw unreadable();
  return out as T[];
}
/** The owed groupKey hand-offs; throws when off-schema. */
export const readApprovals = (store: Pick<Store, 'get'>): ApproveEntry[] => readList(store, approveRecordId, approveFormat, (e) =>
  object(e) && keys(e, ['groupId', 'aci', 'revision']) && isLowerUuid(e.groupId) && isLowerUuid(e.aci) && revisionOk(e.revision)
    ? Object.freeze({ groupId: e.groupId, aci: e.aci, revision: e.revision }) : null);
export const writeApprovals = (store: Store, pending: readonly ApproveEntry[]) =>
  store.put('inbox', approveRecordId, pending.length === 0 ? null : { format: approveFormat, pending });
const candidateOf = (c: unknown): Candidate | null => {
  if (!object(c) || !keys(c, ['aci', 'key']) || !isLowerUuid(c.aci) || typeof c.key !== 'string') return null;
  const key = strictBase64(c.key);
  const ok = key !== null && key.length === groupKeyBytes;
  key?.fill(0);
  return ok ? Object.freeze({ aci: c.aci, key: c.key }) : null;
};
/** The joins awaiting a verified key; throws when off-schema. */
export const readJoins = (store: Pick<Store, 'get'>): JoinEntry[] => readList(store, joinRecordId, joinFormat, (e) => {
  if (!object(e) || !keys(e, ['groupId', 'role', 'revision', 'at', 'candidates']) || !isLowerUuid(e.groupId) || !['admin', 'member', 'pending'].includes(e.role as string)
    || !revisionOk(e.revision) || !Number.isSafeInteger(e.at) || Number(e.at) < 0 || !Array.isArray(e.candidates) || e.candidates.length > maxCandidates) return null;
  const candidates = e.candidates.map(candidateOf);
  return candidates.some((c) => c === null) ? null
    : Object.freeze({ groupId: e.groupId, role: e.role as JoinRole, revision: e.revision, at: e.at as number, candidates: Object.freeze(candidates as Candidate[]) });
});
export const writeJoins = (store: Store, pending: readonly JoinEntry[]) =>
  store.put('inbox', joinRecordId, pending.length === 0 ? null : { format: joinFormat, pending });

/**
 * MSGR-33.14-DESKTOP's wipe: nothing here may name a wiped group afterwards. The group's link record is nulled and its entries
 * leave both journals (each rewritten only when it held one; an off-schema journal throws, so the wipe stays journalled).
 */
export async function dropInviteRecords(store: Store, groupId: string): Promise<void> {
  if (!absent(store.get('inbox', inviteRecordId(groupId)))) await store.put('inbox', inviteRecordId(groupId), null);
  const approvals = readApprovals(store);
  if (approvals.some((e) => e.groupId === groupId)) await writeApprovals(store, approvals.filter((e) => e.groupId !== groupId));
  const joins = readJoins(store);
  if (joins.some((e) => e.groupId === groupId)) await writeJoins(store, joins.filter((e) => e.groupId !== groupId));
}
