import { timingSafeEqual } from 'node:crypto';
import { decodeFile, fitsCap, openChunks, sealedDigest, sealedLength, yieldTurn } from './attachments-codec.js';
import type { AttachmentRoutes, SignedTransfer } from './attachment-ports.js';
import type { MediaDecoder, MediaThumb } from './media-decoder.js';
import type { DeviceAuth } from './unlink.js';

export const maxStoryVideoBytes = 64 * 1_048_576;
export const storyMediaKind = (file: Record<string, unknown> | null) => file === null ? 'text'
  : typeof file.contentType === 'string' && file.contentType.startsWith('video/') ? 'video' : 'photo';
type Failure = Readonly<{ state: 'transport' | 'decrypt' | 'decode' | 'protected' }>;
type StoryMediaPorts = Readonly<{
  auth(): DeviceAuth | null;
  routes: Pick<AttachmentRoutes, 'downloadUrl'>;
  transfer: Pick<SignedTransfer, 'get'>;
  decoder: Pick<MediaDecoder, 'view'>;
  open?: typeof openChunks;
}>;

/** The main process handles the pointer and sealed transfer. The callback can hand plaintext only to an isolated decoder. */
export function storyMedia(ports: StoryMediaPorts) {
  return async <T>(pointer: Record<string, unknown>, signal: AbortSignal,
    video: (bytes: Buffer) => T): Promise<Failure | { state: 'photo'; pixels: MediaThumb } | { state: 'video'; output: T }> => {
    if (signal.aborted) return { state: 'protected' };
    const file = decodeFile(pointer);
    if (!file) return { state: 'decode' };
    let sealed: Buffer | undefined, plain: Buffer | undefined, digest: Buffer | undefined;
    let failure: Failure['state'] = 'transport';
    const clearSealed = () => {
      file.key.fill(0); file.nonce.fill(0); file.digest.fill(0);
      sealed?.fill(0); digest?.fill(0);
    };
    const erase = () => { clearSealed(); plain?.fill(0); };
    signal.addEventListener('abort', erase, { once: true });
    try {
      const auth = ports.auth(), isVideo = storyMediaKind(pointer) === 'video';
      if (!auth) return { state: 'protected' };
      if (file.viewOnce || !fitsCap(file.size) || (isVideo && (file.contentType !== 'video/mp4' || file.size > maxStoryVideoBytes))
        || (!isVideo && !['image/jpeg', 'image/png'].includes(file.contentType))) return { state: 'decode' };
      const limit = sealedLength(file.size);
      const url = await ports.routes.downloadUrl(auth, file.attachmentId);
      signal.throwIfAborted();
      sealed = await ports.transfer.get(url, limit, signal);
      signal.throwIfAborted();
      failure = 'decrypt';
      if (sealed.length !== limit) return { state: failure };
      digest = await sealedDigest(sealed, signal);
      if (!timingSafeEqual(digest, file.digest)) return { state: failure };
      plain = Buffer.alloc(file.size);
      let at = 0;
      for (const chunk of (ports.open ?? openChunks)(file.key, file.nonce, sealed)) {
        try { plain.set(chunk, at); at += chunk.length; } finally { chunk.fill(0); }
        await yieldTurn();
        signal.throwIfAborted();
      }
      if (at !== plain.length) return { state: failure };
      clearSealed();
      failure = 'decode';
      if (isVideo) {
        if (plain.length < 16 || plain.toString('ascii', 4, 8) !== 'ftyp' || plain.readUInt32BE(0) < 16
          || plain.readUInt32BE(0) > plain.length) return { state: failure };
        return { state: 'video', output: video(plain) };
      }
      const decoded = await ports.decoder.view(plain, signal);
      if (!decoded.ok || !decoded.view) return { state: signal.aborted ? 'protected' : failure };
      if (signal.aborted) { decoded.view.rgba.fill(0); return { state: 'protected' }; }
      return { state: 'photo', pixels: decoded.view };
    } catch { return { state: signal.aborted ? 'protected' : failure }; } finally {
      signal.removeEventListener('abort', erase); erase();
    }
  };
}
