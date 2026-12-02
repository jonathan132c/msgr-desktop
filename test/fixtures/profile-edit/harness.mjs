// TEST BUILD ONLY (MSGR-15.1-DESKTOP): the own-profile editor over its PRODUCTION composition: dist/main/profile-edit.js
// (createProfileEdit) with the shared profile codec, the production relay client (profile-edit-ports.js httpsProfileEdit over
// unlink-ports httpsAuthed), the production presigned PUT (attachment-ports.js signedTransfer), the production picked-file
// reader (attachment-ports.js readPicked over a real temporary file), the ISOLATED media worker (the compiled
// dist/main/media-worker.js in a separate process, as fixtures/profile/harness.mjs forks it) and the production resolve path
// (fixtures/profile/harness.mjs profileFixture: createProfiles over the same fake relay). The boundary is reached only through
// security.ts dispatchCapability. FAKES, all at the network / dialog edge: the OS open dialog (the path the test names) and the
// node:https exchange (fixtures/profile-edit/relay.mjs, msgr-server's three profile routes + an object store). Every wait is
// bounded and named.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPicked, signedTransfer } from '../../../dist/main/attachment-ports.js';
import { createMediaDecoder, mediaWorkerEnv, utilityChannel } from '../../../dist/main/media-decoder.js';
import { profileCodec } from '../../../dist/main/profile-codec.js';
import { createProfileEdit } from '../../../dist/main/profile-edit.js';
import { profileEditBoundary } from '../../../dist/main/profile-edit-boundary.js';
import { httpsProfileEdit, profileEditResponseLimit } from '../../../dist/main/profile-edit-ports.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { httpsAuthed } from '../../../dist/main/unlink-ports.js';
import { pairedHarness } from '../account-sync/harness.mjs';
import { profileFixture, profilePath, relayOrigin, within } from '../profile/harness.mjs';
import { fakeRelay } from './relay.mjs';

const entrypoint = 'file:///app/index.html';
export { within };

/**
 * Broken candidates for the pre-fix red runs, each the editor WITHOUT one guarantee: `refresh` (no own-profile refresh after a
 * publish), `strip` (the picked file handed on as-is, no isolated check / metadata strip) and `truncate` (text cut to its bucket
 * instead of refused by the codec). Unset = the production ports, unchanged.
 */
export function broken(name, ports) {
  if (!name) return {};
  if (name === 'refresh') return { refreshOwn: async () => 'stopped' };
  if (name === 'strip') return { media: { prepare: async (bytes) => ({ ok: true, format: 'jpeg', bytes: Buffer.from(bytes), width: 1, height: 1, thumb: null }) } };
  const real = ports.codec;
  if (name === 'truncate') return { codec: { sealAvatar: real.sealAvatar,
    sealText: (key, field, value) => real.sealText(key, field, Buffer.from(value.replaceAll('\0', '')).subarray(0, field === 'name' ? 128 : 512).toString() || '?') } };
  throw new Error(`unknown broken candidate ${name}`);
}

/**
 * One linked account (pairedHarness) with the production resolve piece and the editor composed over one fake relay.
 * `edit` overrides single production ports (the pre-fix red runs disable one hook at a time, never the rest).
 */
export async function profileEditFixture({ edit: override = {} } = {}) {
  const h = await pairedHarness();
  const f = profileFixture(h);
  const aci = h.ctx.aci, relay = fakeRelay(aci);
  // The resolve piece reads the same relay: GET /v1/profile/<own aci> and the signed avatar GET it answers.
  f.responses.set(profilePath(aci), (call) => relay.route(call));
  f.relay.avatar = (call) => relay.route(call);
  const files = await mkdtemp(join(tmpdir(), 'msgr-profile-edit-'));
  const forks = [], exits = [];
  const media = createMediaDecoder(() => {
    const host = new URL('../attachments/worker-host.mjs', import.meta.url);
    const cp = fork(host, ['serve'], { env: mediaWorkerEnv, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    forks.push(cp); exits.push(once(cp, 'exit'));
    return utilityChannel({ postMessage: (m) => cp.send(m), on: (name, listener) => cp.on(name, listener), kill: () => cp.kill() });
  });
  const dialog = { next: null, opened: 0 };
  const send = httpsAuthed(relayOrigin, 20_000, profileEditResponseLimit, {}, relay.http);
  const refreshes = [];
  const ports = {
    store: h.store, context: h.context, codec: profileCodec, media, read: readPicked, transfer: signedTransfer(relay.http), now: () => h.clock.now,
    pick: async () => { dialog.opened++; return dialog.next; },
    relay: () => httpsProfileEdit(send, () => { const c = h.context(); return c.state === 'ready-for-initial-sync' ? { aci: c.aci, auth: c.deviceAuth() } : null; }),
    refreshOwn: () => { const done = f.profiles.refreshOwn(); refreshes.push(done); return done; },
    display: (target) => f.profiles.display(target),
    ...override,
  };
  // The retained pre-fix red runs only (fixtures/profile-edit/prefix-red.mjs): ONE production hook disabled per run.
  Object.assign(ports, broken(process.env.MSGR_PROFILE_EDIT_BREAK, ports));
  const edit = createProfileEdit(ports);
  const handlers = { ...f.handlers, ...profileEditBoundary(() => edit) };
  const call = (channel, payload = {}) => dispatchCapability(handlers, { entrypoint, senderUrl: entrypoint, channel, payload });
  /** Puts `bytes` in a real file and makes it the OS dialog's next pick. */
  const choose = async (name, bytes) => { const path = join(files, name); await writeFile(path, bytes); dialog.next = path; return path; };
  return { h, f, aci, relay, edit, ports, handlers, call, choose, dialog, refreshes, media, forks,
    async cleanup() {
      await edit.stop(); await f.cleanup(); media.stop();
      await within(Promise.all(exits), 'editor media worker exits');
      await rm(files, { recursive: true, force: true }); await h.cleanup();
    } };
}
