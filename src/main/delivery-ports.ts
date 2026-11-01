import { decodeCompatRefusal, decodeGroupSendAnswer, decodeSendAnswer, encodeGroupSendBody, encodeSendBody, groupsPath, isGuid, messagesPath,
  type CompatAdvice, type SendAnswer } from './delivery-codec.js';
import type { OutboxEntry } from './outbox.js';
import type { httpsAuthed } from './unlink-ports.js';
import type { DeviceAuth } from './unlink.js';

/**
 * Production delivery ports (MSGR-12.12-DESKTOP), main process only; the renderer keeps connect-src 'none'. Requests go
 * through unlink-ports httpsAuthed (https only, the validated dist/server-config.json origin, Basic device auth in a
 * header, bounded body, timeout, no redirects), so there is no plaintext or http fallback: a non-https origin sends
 * nothing. The socket is the revocation watcher's (unlink-ports watchSocket with a SocketLink), not a second one.
 */
type Authed = ReturnType<typeof httpsAuthed>;
/** The bounded response size for delivery requests: a 409/410 device list, never a mailbox page. */
export const deliveryResponseLimit = 16384;

/**
 * Wraps an authenticated sender so every answer that is exactly the server's 426 PROTOCOL_INCOMPATIBLE result reports
 * its advice once to `onIncompatible` (the revocation probe and PUT /v1/messages share it). The answer itself is
 * passed through unchanged, so the probe still reads it as `network`, never as a revocation.
 */
export function observingCompat(send: Authed, onIncompatible: (advice: CompatAdvice) => void): Authed {
  return async (method, path, auth, body) => {
    const answer = await send(method, path, auth, body);
    const advice = decodeCompatRefusal(answer.status, answer.body);
    if (advice) { try { onIncompatible(advice); } catch { /* the session's failure never changes the answer */ } }
    return answer;
  };
}
/**
 * PUT /v1/messages/<destinationAci> with one queued entry's ciphertext batch; resolves with the decoded answer. A group
 * entry (MSGR-14.1-DESKTOP) goes to PUT /v1/groups/<group id>/messages instead, its answer decoded by the group rules.
 */
export function httpsSendMessages(send: Authed): (auth: DeviceAuth, entry: OutboxEntry) => Promise<SendAnswer> {
  return async (auth, entry) => {
    if (!isGuid(entry.destinationAci)) throw new Error('request refused');
    if (entry.group === true) {
      const body = encodeGroupSendBody(entry.timestamp, entry.messages);
      const answer = await send('PUT', `${groupsPath}/${entry.destinationAci.toLowerCase()}/messages`, auth, body);
      return decodeGroupSendAnswer(answer.status, answer.body);
    }
    const body = encodeSendBody(entry.timestamp, entry.messages);
    const answer = await send('PUT', `${messagesPath}/${entry.destinationAci.toLowerCase()}`, auth, body);
    return decodeSendAnswer(answer.status, answer.body);
  };
}
