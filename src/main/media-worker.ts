import { decodeThumbnail } from './image-decode.js';
import { sanitizeImage } from './image-metadata.js';
import { mediaProtocol, type MediaReply } from './media-decoder.js';

/**
 * The isolated media decoder (MSGR-14.20-DESKTOP): the entry main.ts forks as an Electron utilityProcess (a separate OS
 * process with no device store, key, path, credential or network port; nothing of the main process's environment, only the
 * media-decoder.ts mediaWorkerEnv marker). It answers each
 * msgr-media-decode/1 request with the image SANITIZED (image-metadata.ts: Exif/GPS/XMP/comments/text chunks dropped, refused
 * whole on any structural doubt), its dimensions read from the sanitized bytes, and a thumbnail decoded ONLY from those
 * sanitized bytes (image-decode.ts); a thumbnail that cannot be made is null (the image still goes, sanitized). It is the
 * ONLY module that imports the sanitizer or the decoder (test/media-protection.test.mjs pins it; test/media-isolation.test.mjs runs
 * this file in a separate process with that environment, and the probe forks it as the real utilityProcess). A crash or hang here costs
 * one request (media-decoder.ts kills and restarts it); it can never reach the main process's memory or keys. Nothing logs.
 */
export function prepareMedia(request: unknown): MediaReply {
  const id = typeof request === 'object' && request !== null && Number.isSafeInteger((request as { id?: unknown }).id) ? (request as { id: number }).id : 0;
  const bytes = (request as { bytes?: unknown } | null)?.bytes;
  if ((request as { v?: unknown } | null)?.v !== mediaProtocol || !(bytes instanceof Uint8Array)) return { v: mediaProtocol, id, ok: false, reason: 'malformed' };
  const s = sanitizeImage(bytes);
  if (!s.ok) return { v: mediaProtocol, id, ok: false, reason: s.reason };
  let thumb: ReturnType<typeof decodeThumbnail> = null;
  try { thumb = decodeThumbnail(s.format, s.bytes); } catch { thumb = null; }
  return { v: mediaProtocol, id, ok: true, format: s.format, bytes: s.bytes, width: s.width, height: s.height, thumb };
}

// Inside the utilityProcess (Electron sets process.parentPort there; never under node or in the main process).
const parent = (process as unknown as { parentPort?: { on(event: 'message', fn: (e: { data: unknown }) => void): void; postMessage(m: unknown): void } }).parentPort;
if (parent) parent.on('message', (e) => { parent.postMessage(prepareMedia(e.data)); });
