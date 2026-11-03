// TEST BUILD ONLY (MSGR-12.6-DESKTOP): drives the PRODUCTION link flow (dist/main/provisioning.js) with the real
// native libsignal adapter and the real encrypted device store (over the controlled secret-store fake), with the
// network, clock and phone replaced by controlled fakes. Every wait is on the flow's own settled() signal.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDeviceStore } from '../../../dist/main/device-store.js';
import { linkNative } from '../../../dist/main/link-native.js';
import { parseLinkUri } from '../../../dist/main/link-codec.js';
import { createLinkFlow } from '../../../dist/main/provisioning.js';
import { fakeSecretStore } from '../fake-secret-store.mjs';
import { aci, controlledPorts, linkCode, newIdentity, plaintextJson, respondWith, seal, serverResponses } from './phone.mjs';

/** A real encrypted device store in a fresh temporary directory. */
export async function freshStore() {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-link-store-'));
  const secret = fakeSecretStore();
  const opened = await openDeviceStore(dir, secret.store);
  if (!opened.ok) throw new Error(`store did not open: ${opened.reason}`);
  return { dir, secret, store: opened.store, reopen: () => openDeviceStore(dir, secret.store),
    // close() refuses every write not yet started, but one already inside its atomic write still lands its temp file; rm's own
    // ENOTEMPTY retry re-lists the directory, so such a late file cannot fail the cleanup (seen under load in npm run check).
    cleanup: async () => { opened.store.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); } };
}
/** The production native adapter with a spy on every ephemeral key it hands out. */
export function spyNative(base = linkNative) {
  const keys = [];
  return { keys, native: Object.freeze({ ...base, ephemeral: () => { const k = base.ephemeral(); keys.push(k); return k; } }) };
}
/** A flow over controlled ports; `respond` answers PUT /v1/devices/link. */
export function linkHarness({ store, respond = respondWith(serverResponses.linked), native = spyNative() }) {
  const controlled = controlledPorts({ native: native.native, store, respond });
  return { ...controlled, keys: native.keys, flow: createLinkFlow(controlled.ports) };
}
/** The phone's side: what it would seal for the QR the flow currently shows. */
export function phoneEnvelope(status, { identity = newIdentity(), code = linkCode('B'), profileKey = Buffer.alloc(32, 7), account = aci, extra = null } = {}) {
  const scanned = parseLinkUri(status.uri);
  if (!scanned) throw new Error('the flow shows no scannable code');
  const plaintext = plaintextJson({ aci: account, identityKeyPair: identity, linkCode: code, profileKey, extra });
  return { frame: seal(plaintext, scanned.key), identity, code, profileKey, scanned };
}
