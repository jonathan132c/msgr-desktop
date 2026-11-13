// TEST ONLY: production delivery/libsignal/store, profile routes/codec/service/boundary, real isolated decoder.
// Fakes are relay/object transport, controlled clock/timers and counterpart devices. Never a second profile resolver.
import { EventEmitter } from 'node:events';
import { fork } from 'node:child_process';
import { createMediaDecoder, mediaWorkerForkOptions, utilityChannel } from '../../../dist/main/media-decoder.js';
import { createMediaProtection } from '../../../dist/main/media-protection.js';
import { profileCodec } from '../../../dist/main/profile-codec.js';
import { profileObjects, profileRoutes } from '../../../dist/main/profile-ports.js';
import { profilesBoundary } from '../../../dist/main/profile-boundary.js';
import { createProfiles } from '../../../dist/main/profiles.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { messagesFixture, entrypoint, alice } from '../messages/harness.mjs';
import { jpegFixture } from '../attachments/exif-fixtures.mjs';
import { within } from '../unlink/harness.mjs';

export const profileKey = Buffer.alloc(32, 0x11), profileName = 'Mara Lindqvist', profileAbout = 'Out walking 🙂';
export const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const bounded = (p, name) => within(p, name, 60000);
export function isolatedProfileMedia({ modes = [], timer } = {}) {
  const children = [], received = [], waiters = [];
  const decoder = createMediaDecoder(() => {
    const mode = modes.shift() ?? 'serve', cp = fork(new URL('../attachments/worker-host.mjs', import.meta.url), [mode === 'garble' ? 'serve' : mode],
      { env: mediaWorkerForkOptions().env, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    const exit = new Promise((resolve) => cp.once('exit', resolve));
    cp.stderr.on('data', () => { received.push(cp); for (const w of waiters.splice(0)) w(); });
    children.push({ cp, exit });
    return utilityChannel({ postMessage: (m) => cp.send(m),
      on: (event, fn) => cp.on(event, event === 'message' && mode === 'garble' ? (m) => fn({ ...m, bytes: new Uint8Array([1]) }) : fn),
      kill: () => cp.kill('SIGKILL') });
  }, timer ? { timer } : {});
  return { decoder, children,
    receipt: (index = 0) => bounded(new Promise((resolve) => {
      const check = () => { if (received[index]) resolve(received[index]); else waiters.push(check); }; check();
    }), 'isolated worker acknowledged request'),
    async stop() { decoder.stop(); await Promise.all(children.map((c) => bounded(c.exit, 'isolated worker exited'))); },
  };
}
/** node:https-shaped object store. A held request has an explicit receipt and release; stop observes abort separately. */
export function profileObjectStore() {
  const objects = new Map(), requests = [], faults = [], pending = [], waiters = [];
  const requester = (url, options, callback) => {
    const req = new EventEmitter(); req.destroyed = false;
    const aborted = deferred();
    req.destroy = () => { if (!req.destroyed) { req.destroyed = true; aborted.resolve(); req.emit('error', new Error('synthetic object failure')); } return req; };
    req.end = () => queueMicrotask(() => {
      const entry = { url, options, req, aborted: aborted.promise }, fault = faults.shift();
      requests.push(entry);
      const respond = () => {
        if (req.destroyed) return;
        if (fault === 'reject') { req.destroy(); return; }
        const response = new EventEmitter(); response.headers = {}; response.complete = fault !== 'interrupt'; response.statusCode = fault === 'http' ? 503 : fault === 'redirect' ? 302 : 200;
        response.destroy = () => {}; callback(response);
        if (req.destroyed) return;
        const bytes = fault === 'oversize' ? Buffer.alloc(1_048_577) : objects.get(url.pathname) ?? Buffer.alloc(0);
        response.emit('data', bytes); response.emit('end');
      };
      entry.release = respond;
      pending.push(entry); for (const w of waiters.splice(0)) w();
      if (fault !== 'hold') respond();
    });
    return req;
  };
  return { objects, requests, faults, requester,
    receipt: (index = 0) => bounded(new Promise((resolve) => {
      const check = () => { if (pending[index]) resolve(pending[index]); else waiters.push(check); }; check();
    }), 'object GET receipt'),
  };
}
export async function profilesFixture({ others = 1, mediaOptions, codec, objectOptions, worker: injectedWorker, device = null } = {}) {
  const f = await messagesFixture({ others, device }), h = f.h;
  const network = profileObjectStore(), worker = injectedWorker ?? isolatedProfileMedia(mediaOptions), records = new Map(), gets = [];
  const oldRoute = h.hooks.route;
  h.hooks.route = (method, path, body) => {
    if (path.startsWith('/v1/profile/')) {
      gets.push({ method, path, body: body ?? null });
      const value = records.get(path.slice('/v1/profile/'.length));
      if (value instanceof Error) throw value;
      return { status: value ? 200 : 404, body: Buffer.from(JSON.stringify(value ?? {})) };
    }
    return oldRoute?.(method, path, body) ?? null;
  };
  const service = createProfiles({ context: h.context, store: h.store, routes: profileRoutes(h.http), objects: profileObjects(network.requester, objectOptions), media: worker.decoder, ...(codec ? { codec } : {}) });
  h.hooks.profiles = service; h.hooks.settled.push(() => service.settled());
  const protection = createMediaProtection({ linked: () => h.context().state === 'ready-for-initial-sync' }, { hidden: false });
  const handlers = { ...f.handlers, ...profilesBoundary({ profiles: () => service, chats: () => h.chats, context: h.context, store: h.store, protection: () => protection }) };
  const responses = [];
  const call = async (channel, payload = {}, senderUrl = entrypoint) => {
    const response = await dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload }); responses.push(response); return response;
  };
  const install = (aci = alice, { key = profileKey, name = profileName, about = profileAbout, version = 'opaque-version-A', avatar = null } = {}) => {
    const location = `/avatar/${aci}`;
    const record = { nameCiphertext: profileCodec.sealName(key, name), aboutCiphertext: profileCodec.sealAbout(key, about),
      identityKey: Buffer.concat([Buffer.from([5]), Buffer.alloc(32, 7)]).toString('base64'), updatedAt: version,
      ...(avatar ? { avatarUrl: `https://objects.example${location}?signature=fixture-only` } : {}) };
    if (avatar) network.objects.set(location, profileCodec.sealAvatar(key, avatar));
    records.set(aci, record); return record;
  };
  return { f, h, service, protection, network, worker, records, gets, call, handlers, responses, install,
    jpeg: () => jpegFixture({ metadata: false }),
    async incoming(extra = {}, options = {}) {
      const device = f.device(alice);
      if (!device.hasSession(f.me())) await f.pairWith(device);
      const doc = { v: 1, kind: 'text', timestamp: h.clock.now++, body: 'Controlled profile message', profileKey: profileKey.toString('base64'), ...extra };
      if (doc.profileKey === undefined) delete doc.profileKey;
      await f.deliver([await f.frame(device, doc, options)]);
      await bounded(service.settled(), 'contact profile refresh settled');
    },
    async cleanup() { service.stop(); await worker.stop(); await bounded(service.settled(), 'profile work stopped'); h.hooks.profiles = null; await f.cleanup(); },
  };
}
