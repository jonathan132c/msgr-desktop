// TEST BUILD ONLY (MSGR-16.4-DESKTOP): the network edge of Settings > Username, played as msgr-server's MSGR-2.1 username routes
// (src/accounts/username-routes.ts) and MSGR-2.4 username-link routes (src/accounts/username-link-routes.ts) answer, behind the
// `send(method, path, auth, body)` shape of unlink-ports httpsAuthed, so the PRODUCTION clients (username-ports.ts) map every
// answer. Semantics kept: the server picks a free two-digit discriminator (here: the lowest free one from 42), a reservation
// is confirmed by its token only (410 once it expired), a confirmed change revokes the account's link, POST link REPLACES the
// account's link id (the old id resolves 404, exactly as a never-minted one), 409 USERNAME_NOT_SET without a username, and the
// unauthenticated resolve answers {usernameCiphertext} or 404. FAKES: the whole server; `down` makes every request throw (as
// a refused connection does). Every request is recorded (method, path, the auth user, the body) for egress assertions.
import { nicknamePattern } from '../../../dist/main/onboarding.js';
import { confirmPath, reservePath } from '../../../dist/main/onboarding-ports.js';
import { linkPath } from '../../../dist/main/username-ports.js';

const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(value === undefined ? '' : JSON.stringify(value), 'utf8')) });
const error = (status, code) => json(status, { error: { code, message: 'x', requestId: 'r' } });

/** The relay. `username`: the account's username on the server; `taken`: nicknames whose 99 numbers are all used (409);
 *  `reserved`: nicknames the reserved list refuses (422 NICKNAME_RESERVED). */
export function usernameRelay({ username = 'phone.42', taken = [], reserved = [] } = {}) {
  const requests = [], reservations = new Map(), links = new Map(), held = new Set([username]);
  let tokens = 0, ids = 0, current = username, linkId = null;
  const relay = {
    /** `offShapeTokens`: how many next reserves answer a token off the server's shape (a misbehaving relay). */
    requests, down: false, expireConfirms: 0, offShapeTokens: 0, current: () => current, linkId: () => linkId,
    /** The unauthenticated GET /v1/accounts/username/link/:linkId, as a resolver (a phone or browser holding the link) calls it. */
    resolve(id) { const ct = links.get(id); return ct === undefined ? json(404, { error: { code: 'NOT_FOUND', message: 'no username link with that id' } }) : json(200, { usernameCiphertext: ct }); },
    async send(method, path, auth, body) {
      requests.push({ method, path, user: auth.username, body: body ?? null });
      if (relay.down) throw new Error('request failed');
      const v = body === undefined ? null : JSON.parse(body);
      if (method === 'PUT' && path === reservePath) {
        const nickname = String(v.nickname);
        if (!nicknamePattern.test(nickname)) return error(422, 'INVALID_NICKNAME');
        if (reserved.includes(nickname)) return error(422, 'NICKNAME_RESERVED');
        if (taken.includes(nickname)) return error(409, 'DISCRIMINATORS_EXHAUSTED');
        const nameOf = (n) => `${nickname}.${String(n).padStart(2, '0')}`;
        let n = 42;
        while (held.has(nameOf(n)) || [...reservations.values()].some((r) => r.username === nameOf(n))) n = n === 99 ? 1 : n + 1;
        const offShape = relay.offShapeTokens > 0;
        if (offShape) relay.offShapeTokens--;
        const token = offShape ? `tok ${++tokens}/x` : `tok${++tokens}`, name = nameOf(n);
        reservations.set(token, { username: name });
        return json(200, { username: name, reservationToken: token });
      }
      if (method === 'PUT' && path === confirmPath) {
        const r = reservations.get(v.reservationToken);
        if (!r || relay.expireConfirms > 0) { if (relay.expireConfirms > 0) relay.expireConfirms--; reservations.delete(v.reservationToken); return error(410, 'RESERVATION_EXPIRED'); }
        reservations.delete(v.reservationToken);
        held.delete(current); held.add(r.username); current = r.username;
        // A username change revokes the account's link (username-link-store: revoked by username change/delete).
        if (linkId !== null) { links.delete(linkId); linkId = null; }
        return json(204);
      }
      if (method === 'POST' && path === linkPath) {
        const ct = String(v.usernameCiphertext);
        const bytes = Buffer.from(ct, 'base64url');
        if (bytes.length === 0 || bytes.length > 128 || bytes.toString('base64url') !== ct) return error(400, 'VALIDATION_FAILED');
        if (current === null) return error(409, 'USERNAME_NOT_SET');
        if (linkId !== null) links.delete(linkId);
        linkId = (++ids).toString(16).padStart(32, '0');
        links.set(linkId, ct);
        return json(200, { linkId });
      }
      return error(404, 'NOT_FOUND');
    },
  };
  return relay;
}

/** A clipboard port that records every write; `readText` answers the last write; `cleared` resolves on the first '' write. */
export function fakeClipboard() {
  const writes = [];
  let onClear = null;
  const cleared = new Promise((resolve) => { onClear = resolve; });
  return { writes, cleared, writeText: (text) => { writes.push(text); if (text === '') onClear(); }, readText: () => writes.at(-1) ?? '' };
}

/** A timer port that runs only on fire(): every armed timer is listed with its delay. */
export function fakeTimers() {
  const armed = [];
  return { armed, timer: (fn, ms) => { const t = { fn, ms, done: false }; armed.push(t); return () => { t.done = true; }; },
    fire: () => { for (const t of armed.filter((x) => !x.done)) { t.done = true; t.fn(); } } };
}
