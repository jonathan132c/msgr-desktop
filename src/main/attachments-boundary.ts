import { maxAppendBytes, type Attachments } from './attachments.js';
import { base64Bytes } from './attachments-codec.js';
import { animBudget, animEdge, gifMaxFrames, viewEdge } from './media-decoder.js';
import type { MediaProtection } from './media-protection.js';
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
 *     document 1:1 or (MSGR-6.13-DESKTOP) once to a group (queued | waiting | unsupported | unavailable | too-large | failed |
 *     incomplete); `failed` keeps the ref staged so the same call retries a fresh upload;
 *   - attachments.pick {chatRef, caption} -> the same answer (`cancelled` when the picker was dismissed);
 *   - attachments.save {messageRef} -> {saved}: the OS save dialog, then the decrypted file ONLY at the chosen path;
 *   - attachments.retry {messageRef} -> {found, state}: a failed download fetched again over the network.
 *   - MSGR-14.20-DESKTOP attachments.thumbnail {messageRef} -> {state ready | none | protected, width, height, rgba}: the
 *     window media protection (media-protection.ts, the ONE implementation) is consulted FIRST, after only the ref's shape:
 *     while the window is hidden, the screen locked or the computer unlinked the answer is `protected` with width 0, height 0
 *     and rgba '' (no pixel ever crosses). Otherwise a live message's stored thumbnail (decoded from the sanitized image in
 *     the isolated worker) as its size and raw RGBA (standard base64; the renderer paints it with putImageData, so no image
 *     URL exists and the CSP is unchanged), or `none`. messageRef '' is the protection-only form (protected | none). A ref
 *     that is not a live message of a listed chat is refused whole. send/pick also answer image-too-large | image-unsupported
 *     | image-malformed for an image the worker would not sanitize (never sent).
 *   - MSGR-14.11-DESKTOP attachments.image {messageRef} -> {state ready | none | protected | transport | decrypt | failed, width,
 *     height, rgba}: the image viewer's picture, under the SAME protection, unchanged (media-protection.ts is consulted FIRST,
 *     after only the ref's shape, and AGAIN once the decode returned, so a window hidden, a screen locked or an unlink while
 *     it ran still crosses no pixel; MSGR-11.269 nit 1: the chat lock below is consulted before AND after the decode too, ahead
 *     of the transport / decrypt mapping). `ready` carries the viewer rendition (long edge <= viewEdge, so one answer is bounded:
 *     at most 1600 x 1600 x 4 bytes of RGBA) decoded in the isolated worker from the sanitized image; every other state
 *     carries width 0, height 0 and rgba ''. messageRef '' is the protection-only form (protected | none). Nothing is stored.
 *   - MSGR-14.12-DESKTOP / MSGR-11.130 attachments.animation {messageRef, requestRef, cancel} ->
 *     {state ready | none | protected | transport | decrypt | failed | busy | cancelled,
 *     width, height, frames, plays, delays, rgba}: a GIF message's inline player frames under the SAME protection, unchanged
 *     (consulted FIRST, after only the ref's shape, and AGAIN once the decode returned). `ready` carries every frame at one
 *     size (long edge <= animEdge), concatenated in rgba, their space-joined delays in ms and the play count (0 = forever),
 *     re-checked here against animEdge / gifMaxFrames / animBudget (at most 16 MiB of RGBA per answer); every other state
 *     carries zeros and empty strings. Both refs empty with cancel=false is the protection-only form (protected | none).
 *     Cancellation names only requestRef (messageRef='', cancel=true), before the protection guard. Nothing is stored.
 * None returns or accepts a path, URL, attachment id, aci, conversation id, message id or key.
 */
export const maxAppendChars = Math.ceil(maxAppendBytes / 3) * 4;
const refused = () => new Error('attachment refused');
// MSGR-15.2-DESKTOP `held`: the pointer is written and kept, sealed once the changed safety number is accepted.
const answer = (state: string, messageRef: string) => ({ schemaVersion: 1, sent: state === 'queued' || state === 'waiting' || state === 'held', state, messageRef });
const noPixels = (state: string) => ({ schemaVersion: 1, state, width: 0, height: 0, rgba: '' });
const pixels = (rgba: Uint8Array) => Buffer.from(rgba.buffer, rgba.byteOffset, rgba.length).toString('base64');
const noFrames = (state: string) => ({ schemaVersion: 1, state, width: 0, height: 0, frames: 0, plays: 0, delays: '', rgba: '' });

/**
 * MSGR-33.11-DESKTOP `locked(messageRef)`: the message belongs to a chat that is LOCKED now (screenshot-compose.ts: each locked chat's
 * live history asked through search.ts holds(), view-once messages included; no messageRef index exists). Its thumbnail, viewer picture, animation frames and video answer `protected` with no pixel or byte,
 * and Save does nothing (saved false): the same refusal forms the window media protection already uses. Absent = nothing locked.
 * MSGR-11.269 nit 1: image and animation ask it again after their decode returned (a lock that lands meanwhile wins over every
 * state, cancellation excepted); video and thumbnail are unchanged.
 */
export function attachmentsBoundary(attachments: () => Attachments, protection: () => Pick<MediaProtection, 'revealAllowed'>,
  locked: (messageRef: string) => boolean = () => false): CapabilityHandlersFor<'attachments.begin' | 'attachments.append' | 'attachments.send' | 'attachments.pick' | 'attachments.save' | 'attachments.retry'
    | 'attachments.thumbnail' | 'attachments.image' | 'attachments.animation' | 'attachments.pickVideo' | 'attachments.video'> {
  let openingVideo = false;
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
    'attachments.pickVideo': async ({ chatRef }: { chatRef: string }) => {
      const r = await attachments().pick(chatRef, '', true);
      return answer(r.state, r.messageRef);
    },
    'attachments.video': async ({ messageRef }: { messageRef: string }) => {
      const unavailable = (state: string) => ({ schemaVersion: 1, state, mime: '', bytes: new Uint8Array() });
      if (!/^[0-9a-f]{32}$/.test(messageRef)) throw refused();
      const reveal = () => protection().revealAllowed();
      if (!reveal() || locked(messageRef)) return unavailable('protected');
      if (openingVideo) return unavailable('busy');
      openingVideo = true;
      try {
        const result = await attachments().video(messageRef, reveal);
        if (!result) return unavailable(reveal() ? 'none' : 'protected');
        try {
          return reveal() ? { schemaVersion: 1, state: 'ready', mime: result.mime, bytes: Uint8Array.from(result.bytes) }
            : unavailable('protected');
        } finally { result.bytes.fill(0); }
      } finally { openingVideo = false; }
    },
    'attachments.save': async ({ messageRef }: { messageRef: string }) => ({ schemaVersion: 1, saved: !locked(messageRef) && await attachments().save(messageRef) }),
    'attachments.retry': async ({ messageRef }: { messageRef: string }) => {
      const state = await attachments().retry(messageRef);
      return { schemaVersion: 1, found: state !== null, state: state ?? '' };
    },
    'attachments.thumbnail': ({ messageRef }: { messageRef: string }) => {
      if (messageRef !== '' && !/^[0-9a-f]{32}$/.test(messageRef)) throw refused();
      if (!protection().revealAllowed()) return noPixels('protected');
      if (messageRef === '') return noPixels('none');
      if (locked(messageRef)) return noPixels('protected');
      const t = attachments().thumbnail(messageRef);
      if (!t) return noPixels('none');
      return { schemaVersion: 1, state: 'ready', width: t.thumb.width, height: t.thumb.height, rgba: pixels(t.thumb.rgba) };
    },
    'attachments.image': async ({ messageRef }: { messageRef: string }) => {
      if (messageRef !== '' && !/^[0-9a-f]{32}$/.test(messageRef)) throw refused();
      if (!protection().revealAllowed()) return noPixels('protected');
      if (messageRef === '') return noPixels('none');
      if (locked(messageRef)) return noPixels('protected');
      const v = await attachments().image(messageRef);
      if (!protection().revealAllowed()) return noPixels('protected');
      if (locked(messageRef)) return noPixels('protected');
      if (v.state !== 'ready' || !v.view) return noPixels(v.state === 'ready' ? 'none' : v.state);
      if (v.view.width > viewEdge || v.view.height > viewEdge || v.view.rgba.length !== v.view.width * v.view.height * 4) throw refused();
      return { schemaVersion: 1, state: 'ready', width: v.view.width, height: v.view.height, rgba: pixels(v.view.rgba) };
    },
    'attachments.animation': async ({ messageRef, requestRef, cancel }: { messageRef: string; requestRef: string; cancel: boolean }) => {
      const ref = (s: string) => /^[0-9a-f]{32}$/.test(s);
      if (cancel === true) {
        if (messageRef !== '' || !ref(requestRef)) throw refused();
        attachments().cancelAnimation(requestRef);
        return noFrames('cancelled');
      }
      if (cancel !== false || !(messageRef === '' && requestRef === '' || ref(messageRef) && ref(requestRef))) throw refused();
      if (!protection().revealAllowed()) return noFrames('protected');
      if (messageRef === '') return noFrames('none');
      if (locked(messageRef)) return noFrames('protected');
      const a = await attachments().animation(messageRef, requestRef);
      try {
        if (a.state === 'cancelled') return noFrames('cancelled');
        if (!protection().revealAllowed()) return noFrames('protected');
        if (locked(messageRef)) return noFrames('protected');
        if (a.state !== 'ready' || !a.frames) return noFrames(a.state === 'ready' ? 'none' : a.state);
        const f = a.frames, n = f.delays.length;
        if (f.width > animEdge || f.height > animEdge || n < 1 || n > gifMaxFrames || f.rgba.length !== f.width * f.height * 4 * n || f.rgba.length > animBudget) throw refused();
        return { schemaVersion: 1, state: 'ready', width: f.width, height: f.height, frames: n, plays: f.plays, delays: f.delays.join(' '), rgba: pixels(f.rgba) };
      } finally { a.frames?.rgba.fill(0); }
    },
  });
}
