import { maxAppendBytes, type Attachments } from './attachments.js';
import { base64Bytes } from './attachments-codec.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The attachment capabilities (MSGR-14.10-DESKTOP), reached only through dispatchCapability(). The renderer has no file or
 * network authority: it relays the bytes of a dropped or pasted file (read by FileReader) in bounded base64 chunks, or
 * asks the main process to show the OS picker (the path never crosses). Every chat and message is an opaque 32-hex ref
 * re-derived in the main process; a malformed, unknown or oversized request refuses the whole call.
 *   - attachments.begin {name, type, size} -> {state open | too-large | unavailable, ref}: `too-large` (sealed size over
 *     100 MiB) is decided before anything is stored or sent; `ref` is an opaque per-launch staging ref ('' unless open);
 *   - attachments.append {ref, bytes} -> {ok}: the next <= 3 MiB of the file as standard base64 (sealed at once, in memory);
 *   - attachments.send {ref, chatRef, caption} -> {sent, state, messageRef}: uploads the ciphertext, then sends the pointer
 *     document 1:1 (queued | waiting | unsupported | unavailable | too-large | failed | incomplete); `failed` keeps the ref
 *     staged so the same call retries a fresh upload;
 *   - attachments.pick {chatRef, caption} -> the same answer (`cancelled` when the picker was dismissed);
 *   - attachments.save {messageRef} -> {saved}: the OS save dialog, then the decrypted file ONLY at the chosen path;
 *   - attachments.retry {messageRef} -> {found, state}: a failed download fetched again over the network.
 * None returns or accepts a path, URL, attachment id, aci, conversation id, message id or key.
 */
export const maxAppendChars = Math.ceil(maxAppendBytes / 3) * 4;
const refused = () => new Error('attachment refused');
const answer = (state: string, messageRef: string) => ({ schemaVersion: 1, sent: state === 'queued' || state === 'waiting', state, messageRef });

export function attachmentsBoundary(attachments: () => Attachments)
  : CapabilityHandlersFor<'attachments.begin' | 'attachments.append' | 'attachments.send' | 'attachments.pick' | 'attachments.save' | 'attachments.retry'> {
  return Object.freeze({
    'attachments.begin': ({ name, type, size }: { name: string; type: string; size: number }) => {
      const r = attachments().begin({ name, type, size });
      return { schemaVersion: 1, state: r.state, ref: r.ref };
    },
    'attachments.append': ({ ref, bytes }: { ref: string; bytes: string }) => {
      const decoded = bytes.length <= maxAppendChars ? base64Bytes(bytes) : null;
      if (!decoded) throw refused();
      try { attachments().append(ref, decoded); } finally { decoded.fill(0); }
      return { schemaVersion: 1, ok: true };
    },
    'attachments.send': async ({ ref, chatRef, caption }: { ref: string; chatRef: string; caption: string }) => {
      const r = await attachments().send(ref, chatRef, caption);
      return answer(r.state, r.messageRef);
    },
    'attachments.pick': async ({ chatRef, caption }: { chatRef: string; caption: string }) => {
      const r = await attachments().pick(chatRef, caption);
      return answer(r.state, r.messageRef);
    },
    'attachments.save': async ({ messageRef }: { messageRef: string }) => ({ schemaVersion: 1, saved: await attachments().save(messageRef) }),
    'attachments.retry': async ({ messageRef }: { messageRef: string }) => {
      const state = await attachments().retry(messageRef);
      return { schemaVersion: 1, found: state !== null, state: state ?? '' };
    },
  });
}
