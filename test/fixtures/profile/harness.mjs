// TEST BUILD ONLY (MSGR-15.18-DESKTOP): the profile service composed exactly as main.ts composeProfiles() composes it, over the
// message harness (fixtures/messages/harness.mjs: real encrypted store linked by the production link flow, the retained
// MSGR-7.4-IOS snapshot applied, real libsignal phone + peers, the real outbox / delivery session / initial + account sync / message
// path / chat list / search writers, the production dispatcher). PRODUCTION parts added here: profile.ts createProfiles (wired into
// messages.ts, account-sync.ts, chats.ts and quotes.ts through the harness hooks, as main.ts wires it), profile-ports.ts
// httpsProfiles over the harness's device-auth HTTPS edge, attachment-ports.ts signedTransfer over a fake node:https requester (so
// the avatar GET's header discipline is the production one), media-decoder.ts createMediaDecoder over the media worker's own
// prepareMedia (fixtures/attachments/harness.mjs inProcessMedia, the utilityProcess seam), media-protection.ts and
// profile-boundary.ts. FAKES, only at the edges: msgr-server's GET /v1/profile/<aci> (a `profiles` map: 404 when absent) and the
// object store behind the presigned avatar URL. The published ciphertexts are sealed HERE with node:crypto (sealProfileField),
// independently of profile-codec.ts (the iOS vectors pin the codec in test/profile-codec.test.mjs). Every wait is a settled() signal.
import { EventEmitter } from 'node:events';
import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { signedTransfer } from '../../../dist/main/attachment-ports.js';
import { createMediaDecoder } from '../../../dist/main/media-decoder.js';
import { createMediaProtection } from '../../../dist/main/media-protection.js';
import { createProfiles } from '../../../dist/main/profile.js';
import { profileBoundary } from '../../../dist/main/profile-boundary.js';
import { httpsProfiles } from '../../../dist/main/profile-ports.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { syncBoundary } from '../../../dist/main/sync-boundary.js';
import { authedHeaders } from '../../../dist/main/unlink-ports.js';
import { inProcessMedia } from '../attachments/harness.mjs';
import { jpegFixture } from '../attachments/exif-fixtures.mjs';
import { entrypoint, messagesFixture } from '../messages/harness.mjs';

/** profile-cipher-v1 sealed independently of the production codec: HKDF-SHA256 field key, AES-256-GCM, 0x01||nonce||ct||tag. */
export function sealProfileField(profileKey, field, plaintext, bucket = 0) {
  const key = Buffer.from(hkdfSync('sha256', profileKey, Buffer.alloc(0), Buffer.from(`msgr-profile-v1/${field}`), 32)), nonce = randomBytes(12);
  const body = bucket ? Buffer.concat([Buffer.from(plaintext), Buffer.alloc(bucket - Buffer.byteLength(plaintext))]) : Buffer.from(plaintext);
  const c = createCipheriv('aes-256-gcm', key, nonce), sealed = Buffer.concat([c.update(body), c.final()]);
  return Buffer.concat([Buffer.of(1), nonce, sealed, c.getAuthTag()]);
}
/** One published profile as msgr-server holds it: the two base64 ciphertexts, the opaque updatedAt token and the sealed avatar. */
export function publishedProfile(profileKey, { name, about = '', avatar = null, updatedAt = `v-${randomBytes(4).toString('hex')}` }) {
  return { nameCiphertext: sealProfileField(profileKey, 'name', name, 128).toString('base64'), aboutCiphertext: sealProfileField(profileKey, 'about', about, 512).toString('base64'),
    updatedAt, avatar: avatar ? sealProfileField(profileKey, 'avatar', avatar) : null };
}
/** A small JPEG the isolated worker decodes (no metadata). */
export const avatarJpeg = () => Buffer.from(jpegFixture({ metadata: false }));

/** Scan the actual request values too: JSON alone escapes strings and converts raw bodies to numeric arrays. */
export function capturedBytes(requests) {
  const chunks = [Buffer.from(JSON.stringify(requests))];
  const visit = (value) => {
    if (typeof value === 'string') chunks.push(Buffer.from(value));
    else if (value instanceof Uint8Array) chunks.push(Buffer.from(value));
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { visit(key); visit(item); }
  };
  visit(requests);
  return Buffer.concat(chunks);
}

/** The object store behind the presigned avatar URLs + a node:https-shaped requester for the production signedTransfer. */
function avatarStore(objects) {
  const calls = [];
  const requester = (url, options, callback) => {
    const req = new EventEmitter();
    req.destroy = (error) => { if (!req.destroyed) { req.destroyed = true; queueMicrotask(() => req.emit('error', error ?? new Error('destroyed'))); } };
    req.end = () => queueMicrotask(() => {
      calls.push({ method: options.method, host: url.host, path: url.pathname, headers: { ...(options.headers ?? {}) } });
      const body = url.searchParams.get('X-Amz-Signature') === 'get' ? objects.get(url.pathname.replace('/avatars/', '')) : undefined;
      const res = new EventEmitter(); res.statusCode = body ? 200 : 404; res.complete = false;
      callback(res);
      if (body) res.emit('data', Buffer.from(body));
      res.complete = true; res.emit('end');
    });
    return req;
  };
  return { calls, requester };
}

/** A started message path with the profile service composed in, plus the profile relay, object store, worker and boundary. */
export async function profileFixture(options, { avatarRequester = null } = {}) {
  const f = await messagesFixture(options), h = f.h;
  const profiles = new Map(), objects = new Map(), store = avatarStore(objects), media = inProcessMedia(), held = new Map(), releases = [], profileRequests = [];
  const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });
  const prior = h.hooks.route;
  h.hooks.route = (method, path, body) => {
    const m = /^\/v1\/profile\/([0-9a-f-]{36})$/.exec(path);
    if (method === 'GET' && m) {
      const p = profiles.get(m[1]);
      if (!p) return json(404, { error: { code: 'NOT_FOUND', message: 'no', requestId: 'r' } });
      if (p.avatar) objects.set(m[1], p.avatar); else objects.delete(m[1]);
      const response = json(200, { nameCiphertext: p.nameCiphertext, aboutCiphertext: p.aboutCiphertext, identityKey: 'BQ==', updatedAt: p.updatedAt,
        avatarUrl: p.avatar ? `https://objects.test/avatars/${m[1]}?X-Amz-Signature=get` : null });
      const gate = held.get(m[1]);
      if (!gate) return response;
      held.delete(m[1]); gate.enter();
      return gate.released.then(() => response);
    }
    return prior?.(method, path, body) ?? null;
  };
  const decoder = createMediaDecoder(media.spawn);
  const auth = () => { const c = h.context(); return c.state === 'ready-for-initial-sync' ? c.deviceAuth() : null; };
  const send = (method, path, credentials, body) => {
    profileRequests.push({ method, path, headers: authedHeaders(credentials, body === undefined ? null : Buffer.from(body)), body: body ?? null });
    return h.http(method, path, credentials, body);
  };
  const service = createProfiles({ store: () => h.store(), context: () => h.context(), client: () => httpsProfiles(send, auth), transfer: () => signedTransfer(avatarRequester ?? store.requester),
    decode: async (jpeg) => { const r = await decoder.prepare(jpeg); if (r.ok) r.bytes.fill(0); return r.ok && r.format === 'jpeg' ? r.thumb : null; } });
  h.hooks.profiles = () => service;
  h.hooks.settled.push(() => service.settled());
  // main.ts refreshProfiles(): an authenticated reconnect refreshes own + phone-synced contact profiles.
  h.hooks.connected.push(() => { void service.refreshOwn(); void service.refreshKnown(); });
  const protection = createMediaProtection({ linked: () => h.store() !== null && service.own() !== null }, { hidden: false });
  const handlers = Object.freeze({ ...f.handlers, ...syncBoundary(() => h.sync, { store: () => h.store(), profiles: () => service }),
    ...profileBoundary(() => service, () => h.chats, () => h.store(), () => protection) });
  const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  return { ...f, profiles: service, published: profiles, profileRequests, avatarCalls: store.calls, media, protection, handlers, call,
    /** Every GET /v1/profile/<aci> the desktop sent, with the device auth username it carried. */
    profileGets: () => h.requests.filter((r) => r.path.startsWith('/v1/profile')).map((r) => ({ method: r.method, path: r.path, username: r.username })),
    /** Hold the next successful profile reply so revisions can be observed AFTER the message applied but BEFORE the profile. */
    holdProfile: (aci) => {
      let enter, release;
      const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
      held.set(aci, { enter, released }); releases.push(release);
      return { entered, release };
    },
    cleanup: async () => { for (const release of releases) release(); service.stop(); decoder.stop(); await f.cleanup(); } };
}
