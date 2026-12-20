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
//   - GET /v1/groups/:id: the record for an active member (403 FORBIDDEN "not a member of this group", the handler's own
//     message, for anyone else; 404 unknown); MSGR-15.4-DESKTOP `mode.get`
//     'down' -> unreachable, 'any' -> the record whoever asks (a record that no longer lists this account, read back),
//     'forbidden' -> 403 whoever asks (a pre-handler refusal: device auth or the compat gate, the roster never read).
//   - PATCH /v1/groups/:id: 403 for a member's state change when editInfo is admins (or `mode.patch` 'forbidden'), 409 {error
//     REVISION_MISMATCH, revision} for a stale revision, else the state replaced and the revision bumped -> 200 {revision};
//     'down' -> unreachable (never sent), 'lost' -> a transport error after a connection, 'invalid' -> 400 VALIDATION_FAILED
//     (group-store.ts refusing the change itself). MSGR-15.4-DESKTOP: a `members` roster
//     is a full replacement (removing yourself is allowed for any role; removing or re-roling anyone else needs admin -> 403;
//     active members with no admin -> 400 VALIDATION_FAILED) and `permissions` need admin (403); the message harness's roster
//     follows the answered one.
//   - MSGR-33.5-DESKTOP DELETE /v1/groups/:id: an admin's disband (204; the group is gone, every group route then 404s), 403 for anyone
//     else, the handler's own 404 for an unknown id; `mode.delete` models the unreachable / lost / forbidden / 5xx / non-handler 404 cases.
//   - POST /v1/attachments/upload-url: a fresh attachment id (mode.attachmentId: a hostile relay repeating one) and a signed https URL for exactly the requested content-length.
// Every request reaches this edge through the harness's recorded http (h.requests); `calls` lists this relay's own.
import { randomBytes, randomUUID } from 'node:crypto';
import { unsentError } from '../../../dist/main/unlink-ports.js';

const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });
const error = (code) => ({ error: { code, message: code, requestId: 'req-1' } });
const groupPath = /^\/v1\/groups\/([0-9a-f-]{36})$/;

/** Chains the relay onto the message fixture `f` (its h.hooks.route and rosters); `own` is this account's aci. */
export function groupRelay(f, { own, accounts }) {
  const relay = { groups: new Map(), calls: [], uploads: [], mode: { create: 'ok', patch: 'ok' }, held: [], invites: new Map(), maxMembers: 1000, accounts }, waiters = [];
  const answer = (method, path, body) => {
    if (method === 'POST' && path === '/v1/groups') {
      relay.calls.push({ method, path, body: JSON.parse(body) });
      if (relay.mode.create === 'down') return Promise.reject(unsentError('request failed'));
      const b = JSON.parse(body);
      if (!b.members.every((m) => accounts.includes(m.aci))) return json(400, error('VALIDATION_FAILED'));
      const id = randomUUID();
      relay.groups.set(id, { revision: 1, members: [{ aci: own, role: 'admin' }, ...b.members], permissions: b.permissions,
        stateCiphertext: b.stateCiphertext, inviteLinkApproval: b.inviteLinkApproval ?? false, blockScreenshotters: b.blockScreenshotters ?? false });
      f.rosters.set(id, [own, ...b.members.map((m) => m.aci)]);
      if (relay.mode.create === 'lost') return Promise.reject(new Error('request failed'));
      if (relay.mode.create === 'error') return json(500, error('INTERNAL'));
      if (relay.mode.create === 'garbled') return json(200, { id: 7, revision: 1 });
      const reply = json(200, { id, revision: 1 });
      if (relay.mode.create !== 'hold') return reply;
      return new Promise((resolve) => { relay.held.push(() => resolve(reply)); for (const w of waiters.splice(0)) w(); });
    }
    // MSGR-15.5-DESKTOP: POST /v1/groups/:id/invite-link and POST /v1/groups/join/:linkId, transcribed from msgr-server src/groups/routes.ts
    // (534-609) and group-store.ts (mintInviteLink, join): minting is admins-only (403 otherwise; the handler's own 404 for an unknown
    // group) and REPLACES the group's stored link (the earlier id answers 404 "no such invite link"); a join answers 200 {id, role,
    // revision} (an account already on the roster gets its current role and revision unchanged; a new one is `pending` exactly while
    // inviteLinkApproval, else `member`, and the revision bumps), 404 for an unknown or replaced id, 409 GROUP_FULL at `relay.maxMembers`
    // (1000). `mode.invite` / `mode.join`: 'down' (never sent), 'lost' (a plain transport error, nothing changed), 'error' (500, nothing
    // changed), 'forbidden' (403 whoever asks: mint only), 'route-404' (the router's route-not-found envelope), 'gone' (410: join only).
    const mint = /^\/v1\/groups\/([0-9a-f-]{36})\/invite-link$/.exec(path), join = /^\/v1\/groups\/join\/([0-9a-f]{32})$/.exec(path);
    if (method === 'POST' && (mint || join)) {
      relay.calls.push({ method, path, body: null });
      const mode = (mint ? relay.mode.invite : relay.mode.join) ?? 'ok';
      if (mode === 'down') return Promise.reject(unsentError('request failed'));
      if (mode === 'lost') return Promise.reject(new Error('request failed'));
      if (mode === 'error') return json(500, error('INTERNAL'));
      if (mode === 'route-404') return json(404, { error: { code: 'NOT_FOUND', message: `route ${method} ${path} not found`, requestId: 'req-1' } });
      if (mint) {
        const g = relay.groups.get(mint[1]);
        if (!g) return json(404, { error: { code: 'NOT_FOUND', message: 'no such group', requestId: 'req-1' } });
        if (mode === 'forbidden' || g.members.find((x) => x.aci === own)?.role !== 'admin') {
          return json(403, { error: { code: 'FORBIDDEN', message: 'only an admin can mint an invite link', requestId: 'req-1' } });
        }
        for (const [id, gid] of relay.invites) if (gid === mint[1]) relay.invites.delete(id);
        const linkId = randomBytes(16).toString('hex');
        relay.invites.set(linkId, mint[1]);
        return json(200, { linkId });
      }
      if (mode === 'gone') return { status: 410, body: new Uint8Array() };
      const gid = relay.invites.get(join[1]), g = gid ? relay.groups.get(gid) : undefined;
      if (!gid || !g) return json(404, { error: { code: 'NOT_FOUND', message: 'no such invite link', requestId: 'req-1' } });
      const mine = g.members.find((x) => x.aci === own);
      if (mine) return json(200, { id: gid, role: mine.role, revision: g.revision });
      if (g.members.length >= relay.maxMembers) return json(409, { error: { code: 'GROUP_FULL', message: `the group already has ${relay.maxMembers} members`, requestId: 'req-1' } });
      const role = g.inviteLinkApproval ? 'pending' : 'member';
      g.members = [...g.members, { aci: own, role }]; g.revision += 1;
      f.rosters.set(gid, g.members.filter((x) => x.role !== 'pending').map((x) => x.aci));
      return json(200, { id: gid, role, revision: g.revision });
    }
    const m = groupPath.exec(path);
    // MSGR-33.5-DESKTOP: DELETE /v1/groups/:id, transcribed from msgr-server src/groups/routes.ts (405-426): an admin caller -> 204 and the
    // relay deletes the group, its roster and its invite link at once (disband()), so every group route then answers 404 for the id; any
    // other caller -> 403 FORBIDDEN "only an admin can disband the group"; an unknown id -> the handler's own 404 NOT_FOUND "no such group".
    // `mode.delete`: 'down' -> the relay unreachable (the request rejects as unlink-ports' never-sent unsentError: nothing deleted), 'lost'
    // -> a plain (connected) transport error, the answer lost and nothing deleted, 'forbidden' -> 403 whoever asks, 'error' -> 500
    // (nothing deleted), 'route-404' -> the router's route-not-found envelope and 'bare-404' -> an empty 404 (neither is a disband).
    if (m && method === 'DELETE') {
      relay.calls.push({ method, path, body: null });
      const mode = relay.mode.delete ?? 'ok', g = relay.groups.get(m[1]);
      if (mode === 'down') return Promise.reject(unsentError('request failed'));
      if (mode === 'lost') return Promise.reject(new Error('request failed'));
      if (mode === 'error') return json(500, error('INTERNAL'));
      if (mode === 'route-404') return json(404, { error: { code: 'NOT_FOUND', message: `route ${method} ${path} not found`, requestId: 'req-1' } });
      if (mode === 'bare-404') return { status: 404, body: new Uint8Array() };
      if (!g) return json(404, { error: { code: 'NOT_FOUND', message: 'no such group', requestId: 'req-1' } });
      if (mode === 'forbidden' || g.members.find((x) => x.aci === own)?.role !== 'admin') {
        return json(403, { error: { code: 'FORBIDDEN', message: 'only an admin can disband the group', requestId: 'req-1' } });
      }
      relay.disband(m[1]);
      return { status: 204, body: new Uint8Array() };
    }
    if (m && (method === 'GET' || method === 'PATCH')) {
      const g = relay.groups.get(m[1]), b = method === 'PATCH' ? JSON.parse(body) : null;
      relay.calls.push({ method, path, body: b });
      // MSGR-33.14-DESKTOP: `mode.get` / `mode.patch` 'route-404' answers the router's own route-not-found envelope (msgr-server
      // src/server/app.ts setNotFoundHandler) and 'bare-404' an empty-bodied 404 (an edge or an older server): neither is a disband.
      if ((method === 'GET' ? relay.mode.get : relay.mode.patch) === 'route-404') return json(404, { error: { code: 'NOT_FOUND', message: `route ${method} ${path} not found`, requestId: 'req-1' } });
      if ((method === 'GET' ? relay.mode.get : relay.mode.patch) === 'bare-404') return { status: 404, body: new Uint8Array() };
      // MSGR-33.14-DESKTOP: a group the relay does not hold (never created, or disbanded) is the HANDLER's own 404 NOT_FOUND "no such
      // group" (msgr-server src/groups/routes.ts get / patch / invite-link), which is what a disband leaves behind.
      if (!g) return json(404, { error: { code: 'NOT_FOUND', message: 'no such group', requestId: 'req-1' } });
      const role = g.members.find((x) => x.aci === own)?.role;
      if (method === 'GET' && relay.mode.get === 'down') return Promise.reject(unsentError('request failed'));
      if (method === 'GET' && relay.mode.get === 'forbidden') return json(403, error('FORBIDDEN'));
      if ((!role || role === 'pending') && !(method === 'GET' && relay.mode.get === 'any')) {
        return json(403, method === 'GET' ? { error: { code: 'FORBIDDEN', message: 'not a member of this group', requestId: 'req-1' } } : error('FORBIDDEN'));
      }
      if (method === 'GET') return json(200, { id: m[1], revision: g.revision, members: g.members, permissions: g.permissions, stateCiphertext: g.stateCiphertext, inviteLinkApproval: g.inviteLinkApproval,
        // MSGR-33.11-DESKTOP: msgr-server MSGR-33.18 always returns the plaintext flag (default false); `mode.get` 'no-flag' models a pre-33.18 relay (the field omitted).
        ...(relay.mode.get === 'no-flag' ? {} : { blockScreenshotters: g.blockScreenshotters === true }) });
      if (relay.mode.patch === 'down') return Promise.reject(unsentError('request failed'));
      if (relay.mode.patch === 'lost') return Promise.reject(new Error('request failed'));
      if (relay.mode.patch === 'invalid') return json(400, error('VALIDATION_FAILED'));
      if (relay.mode.patch === 'forbidden' || (b.stateCiphertext !== undefined && role !== 'admin' && g.permissions.editInfo === 'admins')) return json(403, error('FORBIDDEN'));
      // MSGR-33.11-DESKTOP: msgr-server MSGR-33.18: blockScreenshotters is settable by an ADMIN only (403 for anyone else, whatever editInfo says).
      if (b.blockScreenshotters !== undefined && role !== 'admin') return json(403, error('FORBIDDEN'));
      if (b.revision !== g.revision) return json(409, { ...error('REVISION_MISMATCH'), revision: g.revision });
      // MSGR-15.4-DESKTOP: group-store.ts patch's member / permission rules (full-replacement roster; self-removal for any role).
      if (b.members !== undefined) {
        const next = new Map(b.members.map((x) => [x.aci, x.role]));
        for (const [aci, was] of g.members.map((x) => [x.aci, x.role])) {
          if (!next.has(aci) && aci !== own && role !== 'admin') return json(403, error('FORBIDDEN'));
          if (next.has(aci) && next.get(aci) !== was && role !== 'admin') return json(403, error('FORBIDDEN'));
        }
        // MSGR-15.6-DESKTOP: group-store.ts patch: ADDING an aci needs permissions.addMembers (admins always, a member only at level `members`,
        // a pending member never -> 403) and an account the server knows (400 VALIDATION_FAILED); `relay.accounts` is mutable for a test's extra people.
        for (const aci of next.keys()) {
          if (g.members.some((x) => x.aci === aci)) continue;
          if (role !== 'admin' && !(role === 'member' && g.permissions.addMembers === 'members')) return json(403, error('FORBIDDEN'));
          if (!relay.accounts.includes(aci)) return json(400, error('VALIDATION_FAILED'));
        }
        const roles = [...next.values()];
        if (roles.some((r) => r !== 'pending') && !roles.includes('admin')) return json(400, error('VALIDATION_FAILED'));
      }
      if (b.permissions !== undefined && role !== 'admin') return json(403, error('FORBIDDEN'));
      // MSGR-15.5-DESKTOP group-store.ts patch: inviteLinkApproval needs admin; a change that changes nothing is invalid (400).
      if (b.inviteLinkApproval !== undefined && role !== 'admin' && b.inviteLinkApproval !== g.inviteLinkApproval) return json(403, error('FORBIDDEN'));
      if (b.inviteLinkApproval !== undefined && b.members === undefined && b.permissions === undefined && b.stateCiphertext === undefined && b.inviteLinkApproval === g.inviteLinkApproval) return json(400, error('VALIDATION_FAILED'));
      if (b.inviteLinkApproval !== undefined) g.inviteLinkApproval = b.inviteLinkApproval;
      if (b.stateCiphertext !== undefined) g.stateCiphertext = b.stateCiphertext;
      if (b.members !== undefined) { g.members = b.members; f.rosters.set(m[1], b.members.filter((x) => x.role !== 'pending').map((x) => x.aci)); }
      if (b.permissions !== undefined) g.permissions = b.permissions;
      if (b.blockScreenshotters !== undefined) g.blockScreenshotters = b.blockScreenshotters;
      g.revision += 1;
      return json(200, { revision: g.revision });
    }
    if (method === 'POST' && path === '/v1/attachments/upload-url') {
      const { contentLength } = JSON.parse(body), attachmentId = relay.mode.attachmentId ?? randomUUID();
      relay.calls.push({ method, path, body: { contentLength } });
      return json(200, { attachmentId, uploadUrl: `https://objects.example/attachments/${attachmentId}?X-Amz-Signature=1`, uploadHeaders: { 'content-length': String(contentLength) } });
    }
    // MSGR-6.15-DESKTOP: GET /v1/attachments/:id/download-url (msgr-server src/attachments/routes.ts): a signed https URL for a blob this relay
    // holds (relay.uploads), 404 for any other id; `mode.download` '404' models the suspected 45-day expiry (every id 404s) and counts as no blob.
    const download = /^\/v1\/attachments\/([0-9a-f-]{36})\/download-url$/.exec(path);
    if (method === 'GET' && download) {
      relay.calls.push({ method, path, body: null });
      if (relay.mode.download === '404' || !relay.uploads.some((u) => u.url.includes(`/attachments/${download[1]}?`))) return json(404, error('NOT_FOUND'));
      return json(200, { downloadUrl: `https://objects.example/attachments/${download[1]}?X-Amz-Signature=2` });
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
    // MSGR-6.15-DESKTOP: its signed GET returns a copy of the newest blob put under the URL's attachment id (`downloads` counts the calls);
    // `mode.fetch` 'throw' models a store that cannot be reached. A test tampers with a blob through relay.uploads[i].bytes.
    transfer: { put: async (url, headers, bytes) => { relay.uploads.push({ url, headers: { ...headers }, bytes: Buffer.from(bytes) }); },
      get: async (url, limit) => {
        relay.downloads += 1;
        if (relay.mode.fetch === 'throw') throw new Error('attachment transport failed');
        const id = /\/attachments\/([0-9a-f-]{36})\?/.exec(url)?.[1], blob = [...relay.uploads].reverse().find((u) => id && u.url.includes(`/attachments/${id}?`));
        if (!blob || blob.bytes.length > limit) throw new Error('attachment transport failed');
        return Buffer.from(blob.bytes);
      } },
    downloads: 0,
    /** Seeds a group the relay already holds (the phone created it). */
    seed(id, record) { relay.groups.set(id, { inviteLinkApproval: false, blockScreenshotters: false, ...record }); },
    /** MSGR-33.14-DESKTOP: the admin's DELETE /v1/groups/<id> -> 204: the group and its roster are gone, so every group route answers 404 for it. */
    disband(id) { relay.groups.delete(id); f.rosters.delete(id); for (const [link, gid] of relay.invites) if (gid === id) relay.invites.delete(link); },
    /** Resolves once a create is parked unanswered (mode.create 'hold'). */
    parked: () => (relay.held.length > 0 ? Promise.resolve() : new Promise((resolve) => { waiters.push(resolve); })),
    /** Answers every held create. */
    release() { for (const r of relay.held.splice(0)) r(); },
    /** This relay's calls of `method` (and a path prefix). */
    used: (method, prefix = '/v1/groups') => relay.calls.filter((c) => c.method === method && c.path.startsWith(prefix)),
  });
}
