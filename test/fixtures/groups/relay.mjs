// TEST BUILD ONLY (MSGR-15.3-DESKTOP): msgr-server's MSGR-6.1 group routes and MSGR-5.1's upload-url route, transcribed from
// msgr-server src/groups/routes.ts + group-store.ts and src/attachments/routes.ts, at the harness's ONE network edge (chained before
// whatever route it already answers, as fixtures/block/state.mjs blockServer does), plus the object store's signed PUT:
//   - POST /v1/groups: the roster = the body's members + the caller as admin, revision 1, a random id -> 200 {id, revision};
//     a member with no account (not in `accounts`) -> 400 VALIDATION_FAILED; `mode.create` 'down' -> the relay unreachable (the
//     request rejects as unlink-ports' never-sent unsentError: nothing created); 'hold' parks the answer until release() (an
//     unanswered request). The committed-then-unclear modes CREATE the group and then answer unclearly, as a lost response, a
//     5xx after commit or a malformed 200 would: 'lost' rejects with a plain (connected) transport error, 'error' -> 500,
//     'garbled' -> 200 with an off-shape body. Each created group also joins the message harness's group rosters, so the
//     production group send (PUT /v1/groups/<id>/messages) addresses it as msgr-server storeGroupBatch would.
//   - GET /v1/groups/:id: the record for an active member (403 for anyone else, 404 unknown).
//   - PATCH /v1/groups/:id: 403 for a member when editInfo is admins (or `mode.patch` 'forbidden'), 409 {error REVISION_MISMATCH,
//     revision} for a stale revision, else the state replaced and the revision bumped -> 200 {revision}; 'down' -> unreachable.
//     MSGR-15.4-DESKTOP: the full-replacement `members` and `permissions` by group-store.ts patch()'s rules (a pending caller only
//     removes itself; adding needs addMembers and admin for an admin; a role change, removing another or permissions need admin;
//     a headless roster -> 400 VALIDATION_FAILED; no active member left deletes the group, recorded in `deleted`); the harness's
//     group roster (msgr-server storeGroupBatch fan-out) follows the new active members.
//   - POST /v1/attachments/upload-url: a fresh attachment id (mode.attachmentId: a hostile relay repeating one) and a signed https URL for exactly the requested content-length.
// Every request reaches this edge through the harness's recorded http (h.requests); `calls` lists this relay's own.
import { randomUUID } from 'node:crypto';
import { unsentError } from '../../../dist/main/unlink-ports.js';

const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });
const error = (code) => ({ error: { code, message: code, requestId: 'req-1' } });
const groupPath = /^\/v1\/groups\/([0-9a-f-]{36})$/;

/** Chains the relay onto the message fixture `f` (its h.hooks.route and rosters); `own` is this account's aci. */
export function groupRelay(f, { own, accounts }) {
  const relay = { groups: new Map(), calls: [], uploads: [], mode: { create: 'ok', patch: 'ok' }, held: [], deleted: [] }, waiters = [];
  const answer = (method, path, body) => {
    if (method === 'POST' && path === '/v1/groups') {
      relay.calls.push({ method, path, body: JSON.parse(body) });
      if (relay.mode.create === 'down') return Promise.reject(unsentError('request failed'));
      const b = JSON.parse(body);
      if (!b.members.every((m) => accounts.includes(m.aci))) return json(400, error('VALIDATION_FAILED'));
      const id = randomUUID();
      relay.groups.set(id, { revision: 1, members: [{ aci: own, role: 'admin' }, ...b.members], permissions: b.permissions,
        stateCiphertext: b.stateCiphertext, inviteLinkApproval: b.inviteLinkApproval ?? false });
      f.rosters.set(id, [own, ...b.members.map((m) => m.aci)]);
      if (relay.mode.create === 'lost') return Promise.reject(new Error('request failed'));
      if (relay.mode.create === 'error') return json(500, error('INTERNAL'));
      if (relay.mode.create === 'garbled') return json(200, { id: 7, revision: 1 });
      const reply = json(200, { id, revision: 1 });
      if (relay.mode.create !== 'hold') return reply;
      return new Promise((resolve) => { relay.held.push(() => resolve(reply)); for (const w of waiters.splice(0)) w(); });
    }
    const m = groupPath.exec(path);
    if (m && (method === 'GET' || method === 'PATCH')) {
      const g = relay.groups.get(m[1]), b = method === 'PATCH' ? JSON.parse(body) : null;
      relay.calls.push({ method, path, body: b });
      if (!g) return json(404, error('NOT_FOUND'));
      const role = g.members.find((x) => x.aci === own)?.role;
      if (!role || (role === 'pending' && method === 'GET')) return json(403, error('FORBIDDEN'));
      if (method === 'GET') return json(200, { id: m[1], revision: g.revision, members: g.members, permissions: g.permissions, stateCiphertext: g.stateCiphertext, inviteLinkApproval: g.inviteLinkApproval });
      if (relay.mode.patch === 'down') return Promise.reject(unsentError('request failed'));
      if (relay.mode.patch === 'forbidden') return json(403, error('FORBIDDEN'));
      // MSGR-15.4-DESKTOP: group-store.ts patch(), in its order: a pending caller may only remove itself; a stale revision; then
      // each field's authority; an unchanged or headless roster is invalid (400); no active member left deletes the group.
      const others = (b.members ?? []).filter((x) => x.aci !== own), removesOnlySelf = b.members !== undefined && b.permissions === undefined && b.stateCiphertext === undefined
        && !b.members.some((x) => x.aci === own) && others.length === g.members.length - 1 && others.every((x) => g.members.some((y) => y.aci === x.aci && y.role === x.role));
      if (role === 'pending' && !removesOnlySelf) return json(403, error('FORBIDDEN'));
      if (b.revision !== g.revision) return json(409, { ...error('REVISION_MISMATCH'), revision: g.revision });
      const admin = role === 'admin', satisfies = (level) => admin || (level === 'members' && role === 'member');
      if (b.members !== undefined) {
        const before = new Map(g.members.map((x) => [x.aci, x.role])), after = new Map(b.members.map((x) => [x.aci, x.role]));
        for (const [aci, r] of after) {
          if (!before.has(aci)) {
            if (r === 'pending') return json(400, error('VALIDATION_FAILED'));
            if (!satisfies(g.permissions.addMembers) || (r === 'admin' && !admin)) return json(403, error('FORBIDDEN'));
          } else if (before.get(aci) !== r) {
            if (r === 'pending') return json(400, error('VALIDATION_FAILED'));
            if (!admin) return json(403, error('FORBIDDEN'));
          }
        }
        for (const aci of before.keys()) if (!after.has(aci) && aci !== own && !admin) return json(403, error('FORBIDDEN'));
      }
      if (b.permissions !== undefined && !admin) return json(403, error('FORBIDDEN'));
      if (b.stateCiphertext !== undefined && !satisfies(g.permissions.editInfo)) return json(403, error('FORBIDDEN'));
      const roster = b.members ?? g.members, same = (p, q) => JSON.stringify(p) === JSON.stringify(q);
      const changes = (b.members !== undefined && !same(b.members, g.members)) || (b.permissions !== undefined && !same(b.permissions, g.permissions))
        || (b.stateCiphertext !== undefined && b.stateCiphertext !== g.stateCiphertext);
      if (!changes) return json(400, error('VALIDATION_FAILED'));
      if (roster.some((x) => x.role !== 'pending') && !roster.some((x) => x.role === 'admin')) return json(400, error('VALIDATION_FAILED'));
      if (b.stateCiphertext !== undefined) g.stateCiphertext = b.stateCiphertext;
      if (b.members !== undefined) { g.members = b.members; f.rosters.set(m[1], b.members.filter((x) => x.role !== 'pending').map((x) => x.aci)); }
      if (b.permissions !== undefined) g.permissions = b.permissions;
      g.revision += 1;
      if (!roster.some((x) => x.role !== 'pending')) { relay.groups.delete(m[1]); relay.deleted.push(m[1]); }
      return json(200, { revision: g.revision });
    }
    if (method === 'POST' && path === '/v1/attachments/upload-url') {
      const { contentLength } = JSON.parse(body), attachmentId = relay.mode.attachmentId ?? randomUUID();
      relay.calls.push({ method, path, body: { contentLength } });
      return json(200, { attachmentId, uploadUrl: `https://objects.example/attachments/${attachmentId}?X-Amz-Signature=1`, uploadHeaders: { 'content-length': String(contentLength) } });
    }
    return undefined;
  };
  const chain = (h) => {
    const previous = h.hooks.route;
    h.hooks.route = (method, path, body) => answer(method, path, body) ?? previous?.(method, path, body) ?? null;
  };
  chain(f.h);
  return Object.assign(relay, {
    chain,
    /** The object store's signed PUT (the attachment-ports signedTransfer seam): records exactly what was put. */
    transfer: { put: async (url, headers, bytes) => { relay.uploads.push({ url, headers: { ...headers }, bytes: Buffer.from(bytes) }); } },
    /** Seeds a group the relay already holds (the phone created it). */
    seed(id, record) { relay.groups.set(id, { inviteLinkApproval: false, ...record }); },
    /** Resolves once a create is parked unanswered (mode.create 'hold'). */
    parked: () => (relay.held.length > 0 ? Promise.resolve() : new Promise((resolve) => { waiters.push(resolve); })),
    /** Answers every held create. */
    release() { for (const r of relay.held.splice(0)) r(); },
    /** This relay's calls of `method` (and a path prefix). */
    used: (method, prefix = '/v1/groups') => relay.calls.filter((c) => c.method === method && c.path.startsWith(prefix)),
  });
}
