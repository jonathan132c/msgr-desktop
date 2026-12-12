// TEST BUILD ONLY (MSGR-15.1-DESKTOP): a fake msgr-server profile relay + object store at the node:https edge, transcribed
// from msgr-server src/profiles/routes.ts + profile-store.ts (MSGR-2.2 / 2.13 / 11.48-SERVER):
//   PUT  /v1/profile {nameCiphertext, aboutCiphertext, avatarKey?, flagsCiphertext?} (additionalProperties false; MSGR-33.2-SERVER:
//        flagsCiphertext is an opaque string of at most 4 KiB, kept when omitted, returned by GET when stored) -> 204; an avatarKey that is
//        neither the current one nor an unclaimed key upload-url issued to this account -> 400 VALIDATION_FAILED; an omitted
//        avatarKey removes the avatar; every write a fresh opaque version (updatedAt);
//   POST /v1/profile/avatar/upload-url {contentLength 1..1,048,576} -> 200 {avatarKey avatars/<aci>/<22 base64url>, uploadUrl,
//        uploadHeaders {content-length}} (the presigned PUT accepts exactly that many bytes);
//   GET  /v1/profile/<aci> -> 200 {nameCiphertext, aboutCiphertext, identityKey, updatedAt, avatarUrl?} / 404;
//   the signed avatar GET answers the stored sealed bytes.
// Every request is RECORDED whole (method, url, path, headers, raw body bytes) so the suites can assert the exact wire and scan
// it for plaintext. `fail` injects one failure per route: { slot: status, presigned: 'reject' | status, put: status }.
import { EventEmitter } from 'node:events';
import { avatarUrl } from '../profile/harness.mjs';

export const objectsOrigin = 'https://objects.example.test';
const json = (status, value) => ({ status, bytes: Buffer.from(JSON.stringify(value)) });
const empty = (status) => ({ status, bytes: Buffer.alloc(0) });

export function fakeRelay(aci) {
  const requests = [], issued = new Map(), objects = new Map(), fail = {};
  let profile = null, version = 0, slots = 0, flags = null;
  const record = (call) => {
    const body = call.body === undefined || call.body === null ? Buffer.alloc(0) : Buffer.from(call.body);
    const entry = { method: call.method, url: call.url, path: call.path, headers: { ...call.headers }, body };
    requests.push(entry);
    return entry;
  };
  function route(call) {
    const r = record(call);
    if (r.url === avatarUrl) return profile?.avatarKey && objects.has(profile.avatarKey) ? { status: 200, bytes: Buffer.from(objects.get(profile.avatarKey)) } : empty(404);
    if (r.url.startsWith(`${objectsOrigin}/upload/`)) {
      if (fail.presigned === 'reject') return Promise.reject(new Error('controlled presigned failure'));
      if (typeof fail.presigned === 'number') return empty(fail.presigned);
      const key = [...issued.entries()].find(([, slot]) => slot.url === r.url)?.[0];
      if (!key || String(r.body.length) !== issued.get(key).length || r.headers['content-length'] !== issued.get(key).length) return empty(403);
      objects.set(key, Buffer.from(r.body));
      return empty(200);
    }
    if (r.method === 'POST' && r.path === '/v1/profile/avatar/upload-url') {
      if (fail.slot) return empty(fail.slot);
      const { contentLength } = JSON.parse(r.body.toString('utf8'));
      if (!Number.isSafeInteger(contentLength) || contentLength < 1 || contentLength > 1_048_576) return json(400, { error: { code: 'VALIDATION_FAILED' } });
      const avatarKey = `avatars/${aci}/${Buffer.alloc(16, ++slots).toString('base64url')}`;
      const url = `${objectsOrigin}/upload/${slots}?X-Amz-Signature=synthetic-presign-${slots}`;
      issued.set(avatarKey, { url, length: String(contentLength), claimed: false });
      return json(200, { avatarKey, uploadUrl: url, uploadHeaders: { 'content-length': String(contentLength) } });
    }
    if (r.method === 'PUT' && r.path === '/v1/profile') {
      if (fail.put) return json(fail.put, { error: { code: 'VALIDATION_FAILED' } });
      const body = JSON.parse(r.body.toString('utf8'));
      const keys = Object.keys(body);
      // MSGR-33.2-SERVER: an optional opaque flagsCiphertext (a string of at most 4 KiB); an omitted one KEEPS the stored value.
      if (!keys.every((k) => ['nameCiphertext', 'aboutCiphertext', 'avatarKey', 'flagsCiphertext'].includes(k)) || typeof body.nameCiphertext !== 'string'
        || typeof body.aboutCiphertext !== 'string'
        || (keys.includes('flagsCiphertext') && (typeof body.flagsCiphertext !== 'string' || body.flagsCiphertext.length > 4096))) return json(400, { error: { code: 'VALIDATION_FAILED' } });
      if (keys.includes('flagsCiphertext')) flags = body.flagsCiphertext;
      const avatarKey = body.avatarKey ?? null;
      if (avatarKey !== null && avatarKey !== profile?.avatarKey) {
        const slot = issued.get(avatarKey);
        if (!slot || slot.claimed) return json(400, { error: { code: 'VALIDATION_FAILED' } });
        slot.claimed = true;
      }
      if (profile?.avatarKey && profile.avatarKey !== avatarKey) objects.delete(profile.avatarKey);
      profile = { nameCiphertext: body.nameCiphertext, aboutCiphertext: body.aboutCiphertext, avatarKey, updatedAt: `version-${++version}` };
      return empty(204);
    }
    if (r.method === 'GET' && r.path === `/v1/profile/${aci}`) {
      if (!profile) return json(404, { error: { code: 'NOT_FOUND' } });
      return json(200, { nameCiphertext: profile.nameCiphertext, aboutCiphertext: profile.aboutCiphertext, identityKey: Buffer.alloc(33, 0xb4).toString('base64'),
        updatedAt: profile.updatedAt, ...(profile.avatarKey ? { avatarUrl } : {}), ...(flags === null ? {} : { flagsCiphertext: flags }) });
    }
    return json(404, { error: { code: 'NOT_FOUND' } });
  }
  /** node:https request's shape for httpsAuthed / signedTransfer (the production request code runs unchanged above it). */
  const http = (url, { method, headers, signal }, onResponse) => {
    const request = new EventEmitter();
    let destroyed = false;
    request.destroy = (error) => { if (!destroyed) { destroyed = true; request.emit('error', error); } };
    const onAbort = () => request.destroy(new Error('controlled abort'));
    signal?.addEventListener('abort', onAbort, { once: true });
    request.end = (body) => {
      void Promise.resolve().then(() => route({ url: url.href, path: url.pathname, method, headers, body })).then((answer) => {
        if (destroyed) return;
        const response = new EventEmitter();
        response.complete = true; response.statusCode = answer.status;
        onResponse(response);
        if (answer.bytes.length) response.emit('data', answer.bytes);
        response.emit('end');
      }, () => request.destroy(new Error('controlled failure'))).finally(() => signal?.removeEventListener('abort', onAbort));
    };
    return request;
  };
  return { requests, route, http, fail, objects, issued, current: () => profile,
    /** MSGR-33.8-DESKTOP: the phone's own PUT of its sealed flag (the stored value a desktop PUT never touches), and what is stored now. */
    phoneFlags: (value) => { flags = value; }, storedFlags: () => flags,
    /** The recorded writes only (what this computer published), never the resolve path's reads. */
    writes: () => requests.filter((r) => r.method !== 'GET') };
}
