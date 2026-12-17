import { decodeCreateAnswer, decodeGroupRecord, decodeInviteLinkAnswer, decodeJoinAnswer, decodeNoSuchGroup, decodeNoSuchLink, decodeNotMember, decodeRevision, groupPath,
  groupsPath, inviteLinkPath, isInviteLinkId, joinPath, type GroupRecord, type JoinedGroup } from './groups-codec.js';
import type { DeviceAuth } from './unlink.js';
import { wasUnsent } from './unlink-ports.js';

/**
 * The production group relay client (MSGR-15.3-DESKTOP), main process only; the renderer keeps connect-src 'none'. It speaks
 * msgr-server's MSGR-6.1 group routes (transcribed in groups-codec.ts) over unlink-ports httpsAuthed: https only, the validated
 * server origin, this device's Basic auth, a bounded body, no redirects. Answers are mapped to closed state words:
 *   - create: POST /v1/groups takes no idempotency key, so the answer says whether the server MAY have created a group:
 *     200 {id, revision} re-derived whole -> created; 400 (a listed member has no account, too many members) -> refused;
 *     offline ONLY when nothing can have been created: no credentials, a request that provably never left (unlink-ports
 *     unsentError: no connection existed), or a status the relay answers before its create handler runs (401, 403, 413, 426,
 *     429); everything else -> unconfirmed: a transport error after a connection existed (a lost or timed-out answer), a 5xx or
 *     any other status, an off-shape 200. The caller re-POSTs only after offline, never after unconfirmed;
 *   - get: 200 record re-derived whole -> found; 403 -> forbidden (MSGR-15.4-DESKTOP: notMember only for the handler's own
 *     FORBIDDEN "not a member of this group" envelope, groups-codec decodeNotMember); 404 -> missing; else offline;
 *   - patch: 200 {revision} -> saved; 409 {error REVISION_MISMATCH, revision} -> stale (the current revision); 403 -> forbidden;
 *     400 -> invalid (MSGR-15.4-DESKTOP: group-store.ts refused the change itself, e.g. no admin left; nothing written); else offline.
 *   - delete (MSGR-33.5-DESKTOP, an admin's disband; msgr-server src/groups/routes.ts): 204 -> deleted; 403 -> forbidden (only an
 *     admin may); the handler's own 404 "no such group" -> missing (already disbanded; reported to the wipe observer below like any
 *     group route's); EVERY other outcome (a bare or router 404, 5xx, 401 / 426 / 429, a lost answer, no credentials) -> offline: only
 *     a 204 proves the group is gone, so nothing a caller does afterwards (no document sent, no wipe) rests on anything less.
 * A group id that is not a lowercase uuid never reaches the network (offline / missing). Nothing here logs: the group id is a
 * path segment only, the bodies are ciphertext and roster acis the service built.
 */
type Authed = (method: 'GET' | 'DELETE' | 'PUT' | 'POST' | 'PATCH', path: string, auth: DeviceAuth, body?: string) => Promise<{ status: number; body: Uint8Array }>;
/** A record carries at most 1,000 roster rows and a 64 KiB state (base64): a bound on any answer of these routes. */
export const groupsResponseLimit = 262_144;
export type CreateAnswer = Readonly<{ state: 'created'; id: string; revision: number } | { state: 'refused' } | { state: 'offline' } | { state: 'unconfirmed' }>;
/** Statuses msgr-server answers before the create handler runs (device auth, the compat gate, body limit, rate limit). */
export const createNeverRan: readonly number[] = Object.freeze([401, 403, 413, 426, 429]);
/** `notMember` only when the 403 is the GET handler's own "not a member" answer (groups-codec decodeNotMember), never inferred. */
export type GetAnswer = Readonly<{ state: 'found'; record: GroupRecord } | { state: 'forbidden'; notMember?: true } | { state: 'missing'; noSuchGroup?: true } | { state: 'offline' }>;
export type PatchAnswer = Readonly<{ state: 'saved'; revision: number } | { state: 'stale'; revision: number } | { state: 'forbidden' } | { state: 'invalid' } | { state: 'offline' }>;
/** MSGR-33.5-DESKTOP: DELETE /v1/groups/:id (an admin's disband): 204 `deleted`, 403 `forbidden`, the handler's own 404 `missing`, anything else `offline`. */
export type DeleteAnswer = Readonly<{ state: 'deleted' } | { state: 'forbidden' } | { state: 'missing' } | { state: 'offline' }>;
/**
 * MSGR-15.5-DESKTOP: POST /v1/groups/:id/invite-link (no body, admins only): 200 {linkId} -> minted; 403 -> forbidden; the handler's
 * own 404 "no such group" -> missing (reported to the wipe observer); everything else -> offline (nothing is known to have changed).
 */
export type MintAnswer = Readonly<{ state: 'minted'; linkId: string } | { state: 'forbidden' } | { state: 'missing' } | { state: 'offline' }>;
/**
 * MSGR-15.5-DESKTOP: POST /v1/groups/join/:linkId: 200 {id, role, revision} -> joined; the handler's own 404 "no such invite link" or
 * a 410 (msgr-ios GroupInvitePreview) -> expired; 409 GROUP_FULL -> full; EVERYTHING else (no credentials, a lost answer, 5xx, a
 * router or bare 404, an off-shape 200) -> offline, so no caller treats an unproven answer as a join or an expiry.
 */
export type JoinAnswer = Readonly<{ state: 'joined' } & JoinedGroup | { state: 'expired' } | { state: 'full' } | { state: 'offline' }>;
export interface GroupsClient {
  create(body: string): Promise<CreateAnswer>;
  get(groupId: string): Promise<GetAnswer>;
  patch(groupId: string, body: string): Promise<PatchAnswer>;
  delete(groupId: string): Promise<DeleteAnswer>;
  mintInvite(groupId: string): Promise<MintAnswer>;
  join(linkId: string): Promise<JoinAnswer>;
}
const lowerUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const offline = Object.freeze({ state: 'offline' as const }), unconfirmed = Object.freeze({ state: 'unconfirmed' as const });

/**
 * MSGR-33.14-DESKTOP: `gone` observes every GET / PATCH the relay's own handler answered 404 NOT_FOUND "no such group" (what a
 * disband leaves behind; groups-codec decodeNoSuchGroup) for a lowercase group id, BEFORE the answer returns; main.ts binds it to
 * the wipe (group-disband.ts gone()). A bare 404 or the router's route-not-found 404 is never reported (an edge or version-skew
 * 404 is not a disband). GET then answers `missing` with `noSuchGroup`; a PATCH keeps answering `offline`, so no caller applies a
 * change. An observer that throws or rejects never changes the answer; it is tolerated absent at runtime (older .mjs fixtures).
 */
/**
 * MSGR-33.11-DESKTOP: `seen` (optional) observes EVERY decoded GET record (screenshot-policy.ts observed(): the group's plaintext
 * blockScreenshotters), called before the answer returns and never awaited; a throw or rejection never changes the answer.
 */
export function httpsGroups(send: Authed, auth: () => DeviceAuth | null, gone: (groupId: string) => void | Promise<void>,
  seen?: (groupId: string, record: GroupRecord) => void | Promise<void>): GroupsClient {
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: string) => {
    const a = auth();
    if (!a) return null;
    try { return await send(method, path, a, body); } catch { return null; }
  };
  const noSuchGroup = (groupId: string, answer: { status: number; body: Uint8Array }): boolean => {
    if (answer.status !== 404 || !decodeNoSuchGroup(answer.body)) return false;
    try { if (typeof gone === 'function') void Promise.resolve(gone(groupId)).catch(() => undefined); } catch { /* an observer failure never changes the answer */ }
    return true;
  };
  return Object.freeze({
    create: async (body: string): Promise<CreateAnswer> => {
      const a = auth();
      if (!a) return offline;
      let answer: { status: number; body: Uint8Array };
      try { answer = await send('POST', groupsPath, a, body); } catch (error) { return wasUnsent(error) ? offline : unconfirmed; }
      if (answer.status === 400) return Object.freeze({ state: 'refused' });
      if (createNeverRan.includes(answer.status)) return offline;
      const created = answer.status === 200 ? decodeCreateAnswer(answer.body) : null;
      return created ? Object.freeze({ state: 'created', ...created }) : unconfirmed;
    },
    get: async (groupId: string): Promise<GetAnswer> => {
      if (!lowerUuid.test(groupId)) return Object.freeze({ state: 'missing' });
      const answer = await call('GET', groupPath(groupId));
      if (!answer) return offline;
      if (answer.status === 403) return Object.freeze(decodeNotMember(answer.body) ? { state: 'forbidden', notMember: true } : { state: 'forbidden' });
      if (answer.status === 404) return Object.freeze(noSuchGroup(groupId, answer) ? { state: 'missing', noSuchGroup: true } : { state: 'missing' });
      const record = answer.status === 200 ? decodeGroupRecord(answer.body, groupId) : null;
      if (record) { try { if (typeof seen === 'function') void Promise.resolve(seen(groupId, record)).catch(() => undefined); } catch { /* an observer failure never changes the answer */ } }
      return record ? Object.freeze({ state: 'found', record }) : offline;
    },
    patch: async (groupId: string, body: string): Promise<PatchAnswer> => {
      if (!lowerUuid.test(groupId)) return offline;
      const answer = await call('PATCH', groupPath(groupId), body);
      if (!answer) return offline;
      if (noSuchGroup(groupId, answer)) return offline; // the wipe runs; no caller applies a change
      if (answer.status === 403) return Object.freeze({ state: 'forbidden' });
      if (answer.status === 400) return Object.freeze({ state: 'invalid' });
      const revision = answer.status === 200 || answer.status === 409 ? decodeRevision(answer.body, answer.status === 409) : null;
      if (revision === null) return offline;
      return Object.freeze({ state: answer.status === 200 ? 'saved' : 'stale', revision });
    },
    delete: async (groupId: string): Promise<DeleteAnswer> => {
      if (!lowerUuid.test(groupId)) return offline;
      const answer = await call('DELETE', groupPath(groupId));
      if (!answer) return offline;
      if (answer.status === 204) return Object.freeze({ state: 'deleted' });
      if (answer.status === 403) return Object.freeze({ state: 'forbidden' });
      // Only the handler's own 404 "no such group" is a disband already done (reported to the wipe like any group route's); a bare or router 404 is not.
      return noSuchGroup(groupId, answer) ? Object.freeze({ state: 'missing' }) : offline;
    },
    mintInvite: async (groupId: string): Promise<MintAnswer> => {
      if (!lowerUuid.test(groupId)) return offline;
      const answer = await call('POST', inviteLinkPath(groupId));
      if (!answer) return offline;
      if (answer.status === 403) return Object.freeze({ state: 'forbidden' });
      if (answer.status === 404) return noSuchGroup(groupId, answer) ? Object.freeze({ state: 'missing' }) : offline;
      const linkId = answer.status === 200 ? decodeInviteLinkAnswer(answer.body) : null;
      return linkId ? Object.freeze({ state: 'minted', linkId }) : offline;
    },
    join: async (linkId: string): Promise<JoinAnswer> => {
      if (!isInviteLinkId(linkId)) return offline;
      const answer = await call('POST', joinPath(linkId));
      if (!answer) return offline;
      if (answer.status === 410 || (answer.status === 404 && decodeNoSuchLink(answer.body))) return Object.freeze({ state: 'expired' });
      if (answer.status === 409) return Object.freeze({ state: 'full' });
      const joined = answer.status === 200 ? decodeJoinAnswer(answer.body) : null;
      return joined ? Object.freeze({ state: 'joined', ...joined }) : offline;
    },
  });
}
