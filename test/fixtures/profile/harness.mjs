import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createMediaDecoder, mediaWorkerEnv, utilityChannel } from '../../../dist/main/media-decoder.js';
import { createMediaProtection } from '../../../dist/main/media-protection.js';
import { createProfiles, httpsProfile } from '../../../dist/main/profile.js';
import { profileCodec } from '../../../dist/main/profile-codec.js';
import { profileBoundary } from '../../../dist/main/profile-boundary.js';
import { httpsAuthed } from '../../../dist/main/unlink-ports.js';
import { signedTransfer } from '../../../dist/main/attachment-ports.js';
import { createChats } from '../../../dist/main/chats.js';
import { chatsBoundary } from '../../../dist/main/chats-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { jpegFixture } from '../attachments/exif-fixtures.mjs';

export const peerKey = Buffer.alloc(32, 0x11), avatarUrl = 'https://objects.example.test/avatar?signature=synthetic-private-signature';
export const relayOrigin = 'https://relay.example.test';
export const jpeg = jpegFixture({ metadata: true });
const entrypoint = 'file:///app/index.html';
export const profilePath = (aci) => `/v1/profile/${aci}`;
export const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
export async function within(promise, name) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), 20_000);
    })]);
  } finally { clearTimeout(timer); }
}

/** A relay GET /v1/profile/:aci answer; `flags` (MSGR-33.2-SERVER) is the optional opaque flagsCiphertext, omitted when undefined. */
export function wire(name, { key = peerKey, about = 'Synthetic about', version = 'v1', avatar = true, flags } = {}) {
  return { nameCiphertext: profileCodec.sealText(key, 'name', name), aboutCiphertext: profileCodec.sealText(key, 'about', about),
    identityKey: Buffer.alloc(33, 0xb4).toString('base64'), updatedAt: version, ...(avatar ? { avatarUrl } : {}),
    ...(flags === undefined ? {} : { flagsCiphertext: flags }) };
}

/** Controlled node:https exchange beneath the production authenticated and signed request ports. */
function transport(route, requests) {
  return (url, { method, headers, signal }, onResponse) => {
    const request = new EventEmitter();
    let destroyed = false;
    request.destroy = (error) => { if (!destroyed) { destroyed = true; request.emit('error', error); } };
    const onAbort = () => request.destroy(new Error('controlled abort'));
    signal?.addEventListener('abort', onAbort, { once: true });
    request.end = (body) => {
      const call = { url: url.href, path: url.pathname, method, headers, body };
      requests.push(call);
      void Promise.resolve().then(() => route(call)).then((answer) => {
        if (destroyed) return;
        if (answer.timeout) { request.emit('timeout'); return; }
        const response = new EventEmitter();
        response.complete = !answer.disconnect;
        response.statusCode = answer.status ?? 200;
        onResponse(response);
        response.emit('data', answer.bytes);
        if (answer.disconnect) response.emit('error', new Error('controlled disconnect'));
        else response.emit('end');
      }, () => request.destroy(new Error('controlled failure'))).finally(() => signal?.removeEventListener('abort', onAbort));
    };
    return request;
  };
}

export function profileFixture(h, { worker = 'serve', spawn = null, prepare } = {}) {
  const responses = new Map(), requests = [], forks = [], exits = [], commits = [];
  const clock = { now: 0 }, relay = { avatar: () => ({ bytes: profileCodec.sealAvatar(peerKey, jpeg) }) };
  const http = transport((call) => {
    if (call.url === avatarUrl) return relay.avatar(call);
    const value = responses.get(call.path);
    return typeof value === 'function' ? value(call) : { status: value ? 200 : 404, bytes: Buffer.from(JSON.stringify(value ?? {})) };
  }, requests);
  const media = createMediaDecoder(() => {
    if (spawn) return spawn();
    const host = new URL('../attachments/worker-host.mjs', import.meta.url);
    const cp = fork(host, [worker], { env: mediaWorkerEnv, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    forks.push(cp); exits.push(once(cp, 'exit'));
    return utilityChannel({ postMessage: (m) => cp.send(m), on: (name, listener) => cp.on(name, listener), kill: () => cp.kill() });
  });
  let decodeCalls = 0, nextCommit = deferred();
  const storeViews = new WeakMap();
  const store = () => {
    const real = h.store();
    if (!real) return null;
    if (!storeViews.has(real)) storeViews.set(real, Object.create(real, { put: { value: async (namespace, id, value) => {
      const previous = namespace === 'inbox' && id.startsWith('profile/') ? real.get(namespace, id) : null;
      await real.put(namespace, id, value);
      if (namespace === 'inbox' && id.startsWith('profile/') && value.updatedAt
        && (value.updatedAt !== previous?.updatedAt || value.displayKey !== previous?.displayKey)) {
        commits.push(id); nextCommit.resolve(id); nextCommit = deferred();
      }
    } } }));
    return storeViews.get(real);
  };
  const profiles = createProfiles({ store, context: h.context, monotonic: () => clock.now, get: httpsProfile(httpsAuthed(relayOrigin, 20_000, 16_384, {}, http)),
    media: { prepare(bytes) { decodeCalls++; return prepare ? prepare(bytes) : media.prepare(bytes); } }, transfer: signedTransfer(http) });
  const own = () => h.context().aci ?? null;
  const chats = createChats({ store, linked: () => Boolean(own()), drafts: () => [], now: () => h.clock.now, profileName: profiles.name });
  const protection = createMediaProtection({ linked: () => Boolean(own() && store()) }, { hidden: false });
  const handlers = { ...chatsBoundary(() => chats, () => h.clock.now, profiles.revision, () => null, () => null, () => profiles), ...profileBoundary({ store, profiles: () => profiles, chats: () => chats, own, protection }) };
  const call = (channel, payload = {}, senderUrl = entrypoint) => dispatchCapability(handlers, { entrypoint, senderUrl, channel, payload });
  const sweeps = [], ownRefreshes = [];
  h.hooks.learnedProfile = profiles.learned;
  // As main.ts wires it (MSGR-11.204-DESKTOP nit 1): an own-device text asks for the throttled own refresh.
  h.hooks.refreshOwnProfile = () => ownRefreshes.push(profiles.refreshOwn('sentSync'));
  h.hooks.snapshotApplied = () => sweeps.push(profiles.refreshKnown('snapshot'));
  h.hooks.connected.push(() => sweeps.push(profiles.refreshKnown('reconnect')));
  return { profiles, requests, responses, relay, protection, chats, handlers, call, clock, forks, ownRefreshes, sweeps, commits,
    nextCommit: () => nextCommit.promise, decodeCalls: () => decodeCalls,
    async cleanup() { await profiles.stop(); media.stop(); await within(Promise.all(exits), 'isolated worker exits'); } };
}
