import { callMessagesPath, callPlaintext, decodeBundles, decodeCallPlaintext, decodeTurnAnswer, encodeCallSendBody, keysPath, turnPath,
  type CallDocument, type TurnAnswer } from './call-codec.js';
import type { CallCipher } from './call-native.js';
import type { CallSession } from './call.js';
import { decodeSendAnswer, type DeliveredEnvelope } from './delivery-codec.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { httpsAuthed } from './unlink-ports.js';
import type { DeviceAuth } from './unlink.js';

/**
 * Production call ports (MSGR-15.9-DESKTOP), main process only; the renderer keeps connect-src 'none'. Every request goes
 * through unlink-ports httpsAuthed (https only, the validated dist/server-config.json origin, Basic device auth, bounded
 * body, timeout, no redirects) with the msgr-protocol-compatibility-v1 headers main.ts adds:
 *   - GET /v1/calling/turn, decoded strictly (call-codec decodeTurnAnswer): a 503 is `unavailable`, never a direct path;
 *   - outbound signaling: the call document sealed per peer device (call-native.ts), PUT /v1/messages/:aci as `call`
 *     envelopes (callOffer on an offer only), sessions built from GET /v1/keys/:aci/* when none exist; a 409/410 repairs
 *     the device list and retries ONCE, like msgr-android MessageSender. Signaling is never queued in the outbox:
 *     it is useless late, so a failed send is reported, not retried later;
 *   - inbound: the delivery session's call sink (delivery.ts) opens each pushed `call` envelope here and hands the
 *     document to the call session BEFORE the envelope is acknowledged.
 * No second socket is ever opened (the server keeps one per device and closes another with 4409).
 */
type Authed = ReturnType<typeof httpsAuthed>;
/** GET /v1/keys/:aci/* carries a Kyber key per device; bounded well above a full 5-device answer. */
export const bundleResponseLimit = 65536;

export function httpsTurn(send: Authed): (auth: DeviceAuth) => Promise<TurnAnswer> {
  return async (auth) => {
    const answer = await send('GET', turnPath, auth);
    return decodeTurnAnswer(answer.status, answer.body);
  };
}

export interface SignalingDeps { cipher: CallCipher; send: Authed; context(): LinkedDeviceContext; now(): number }
export function sealedSignaling(deps: SignalingDeps): (peerAci: string, doc: CallDocument) => Promise<'sent' | 'failed'> {
  const fetchBundles = async (auth: DeviceAuth, peer: string, device: number | '*') => {
    const answer = await deps.send('GET', keysPath(peer, device), auth);
    const bundles = decodeBundles(answer.status, answer.body);
    return bundles ? deps.cipher.addBundles(peer, bundles) : 0;
  };
  return async (peerAci, doc) => {
    const ctx = deps.context();
    if (ctx.state !== 'ready-for-initial-sync') return 'failed';
    const auth = ctx.deviceAuth(), peer = peerAci.toLowerCase(), plaintext = callPlaintext(doc);
    try {
      if ((await deps.cipher.devices(peer)).length === 0) await fetchBundles(auth, peer, '*');
      for (let round = 0; round < 2; round++) {
        const items = await deps.cipher.seal(peer, plaintext);
        if (items.length === 0) return 'failed';
        const answer = await deps.send('PUT', callMessagesPath(peer), auth, encodeCallSendBody(deps.now(), items, doc.type === 'offer'));
        const decoded = decodeSendAnswer(answer.status, answer.body);
        if (decoded.kind === 'sent') return 'sent';
        if (round > 0) return 'failed';
        if (decoded.kind === 'mismatched-devices') {
          await deps.cipher.forget(peer, decoded.extraDevices);
          for (const d of decoded.missingDevices) await fetchBundles(auth, peer, d);
        } else if (decoded.kind === 'stale-devices') {
          await deps.cipher.forget(peer, decoded.staleDevices);
          for (const d of decoded.staleDevices) await fetchBundles(auth, peer, d);
        } else return 'failed';
      }
    } catch { return 'failed'; }
    return 'failed';
  };
}

/** The delivery session's call sink (delivery.ts CallEnvelopeSink): open, decode, hand over; resolves once handled. */
export function callEnvelopeSink(cipher: CallCipher, session: () => CallSession) {
  return Object.freeze({
    receive: async (envelope: DeliveredEnvelope): Promise<void> => {
      if (envelope.type !== 'call' || envelope.sourceAci === null || envelope.sourceDeviceId === null) return;
      const plain = await cipher.open(envelope.sourceAci, envelope.sourceDeviceId, envelope.content);
      const doc = plain ? decodeCallPlaintext(plain) : null;
      // A call envelope that opens to another kind (or a later version) is not ours to act on; one that will not open is.
      if (plain && !doc) return;
      await session().receive(envelope.sourceAci, envelope.sourceDeviceId, doc);
    },
    connection: (online: boolean) => session().connection(online),
  });
}
