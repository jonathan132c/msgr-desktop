import { ownDeviceSessions, type OwnDeviceSessions, type ProtocolBacking } from './link-native.js';
import type { SyncPorts } from './sync.js';
import { decodeKeyBundle, isLowerUuid, keysBundlePath, type WireBundle } from './sync-codec.js';
import type { httpsAuthed } from './unlink-ports.js';
import type { DeviceAuth } from './unlink.js';

/**
 * Production ports of the initial sync (MSGR-12.7-DESKTOP), main process only; the renderer keeps connect-src 'none'.
 *   - GET /v1/keys/<own aci>/<deviceId> (msgr-server MSGR-1.5) over unlink-ports httpsAuthed: https only, the validated
 *     dist/server-config.json origin, this device's Basic auth, bounded body, no redirects; anything but a 200 whose body
 *     is exactly one bundle for the requested device is null (no session, nothing sent).
 *   - the own-device session layer: link-native.ts ownDeviceSessions over the encrypted store's `protocol` namespace,
 *     composed from the linked-device context (the identity pair copy is zeroed once the native handle holds it).
 */
type Authed = ReturnType<typeof httpsAuthed>;
/** A bundle carries a 1568-byte Kyber key (2092 base64 characters) plus three EC keys and two signatures. */
export const bundleResponseLimit = 16384;

export function httpsKeyBundle(send: Authed): (auth: DeviceAuth, aci: string, deviceId: number) => Promise<WireBundle | null> {
  return async (auth, aci, deviceId) => {
    if (!isLowerUuid(aci) || !Number.isInteger(deviceId) || deviceId < 1) return null;
    const answer = await send('GET', keysBundlePath(aci, deviceId), auth);
    return answer.status === 200 ? decodeKeyBundle(answer.body, deviceId) : null;
  };
}
/** The own-device sessions for the ready context over this store, or null when the identity pair does not validate natively. */
export const syncSessions: SyncPorts['sessions'] = ({ ctx, store }): OwnDeviceSessions | null => {
  const pair = ctx.identityKeyPair();
  try {
    return ownDeviceSessions({ aci: ctx.aci, deviceId: ctx.deviceId, registrationId: ctx.registrationId, identityKeyPair: pair,
      store: store as ProtocolBacking });
  } finally { pair.fill(0); }
};
