import { decodeRendition, decodeThumbnail, thumbEdge, viewEdge } from './image-decode.js';
import { encodeJpeg } from './image-jpeg-encode.js';
import { animBudget, animEdge, gifFrames, gifRendition, isGif, sanitizeGif } from './image-gif.js';
import { sanitizeImage } from './image-metadata.js';
import { parsePreviewHtml } from './link-preview-html.js';
import { mediaProtocol, type MediaFramesReply, type MediaPreviewReply, type MediaReply, type MediaViewReply } from './media-decoder.js';

/**
 * The isolated media decoder (MSGR-14.20-DESKTOP): the entry main.ts forks as an Electron utilityProcess (a separate OS
 * process with no device store, key, path, credential or network port; nothing of the main process's environment, only the
 * media-decoder.ts mediaWorkerEnv marker). It answers each
 * msgr-media-decode/1 request with the image SANITIZED (image-metadata.ts: Exif/GPS/XMP/comments/text chunks dropped, refused
 * whole on any structural doubt), its dimensions read from the sanitized bytes, and a thumbnail decoded ONLY from those
 * sanitized bytes (image-decode.ts); a thumbnail that cannot be made is null (the image still goes, sanitized). It is the
 * ONLY module that imports the sanitizers or the decoders (test/media-protection.test.mjs pins it; test/media-isolation.test.mjs runs
 * this file in a separate process with that environment, and the probe forks it as the real utilityProcess). A crash or hang here costs
 * one request (media-decoder.ts kills and restarts it); it can never reach the main process's memory or keys. Nothing logs.
 * MSGR-14.11-DESKTOP: a request with purpose 'view' (the image viewer) is sanitized the same way and answered with ONLY the
 * rendition decoded from the sanitized bytes, box-filtered to a long edge of at most viewEdge ({view}, null when this build
 * does not decode that kind); the sanitized bytes are never returned.
 * MSGR-14.12-DESKTOP: a GIF is sanitized by image-gif.ts (comments, plain text, XMP and every other application block dropped,
 * NETSCAPE looping kept; malformed or past its bounds refused whole), its thumbnail and viewer rendition its FIRST frame; a
 * request with purpose 'frames' (the inline player) is answered with ONLY every frame of the sanitized GIF, composited and
 * box-filtered within animEdge / animBudget ({frames}; null for any other kind of image).
 * MSGR-14.16-DESKTOP: a request with purpose 'preview' carries a fetched web page (not an image): it is read as TEXT by
 * link-preview-html.ts (no script, no DOM, at most 1 MiB) and answered with ONLY its title and description ({preview}); the
 * page bytes are never returned. A hostile page costs this process, never the main one.
 * MSGR-6.15-DESKTOP: a request with purpose 'jpeg' (a group photo) answers like a plain prepare with `format` always jpeg: a JPEG is
 * sanitized and returned; a PNG is sanitized, decoded at most viewEdge, composited over white (image-jpeg-encode.ts), encoded and
 * sanitized AGAIN, so the bytes that leave are this worker's own sanitized JPEG; a GIF, a PNG this build cannot decode (interlaced,
 * over maxDecodePixels), a JPEG it cannot thumbnail (progressive / arithmetic-coded, over
 * maxDecodePixels) and every other kind answer `unsupported`.
 */
export function prepareMedia(request: unknown): MediaReply | MediaViewReply | MediaFramesReply | MediaPreviewReply {
  const id = typeof request === 'object' && request !== null && Number.isSafeInteger((request as { id?: unknown }).id) ? (request as { id: number }).id : 0;
  const bytes = (request as { bytes?: unknown } | null)?.bytes, purpose = (request as { purpose?: unknown } | null)?.purpose;
  if ((request as { v?: unknown } | null)?.v !== mediaProtocol || !(bytes instanceof Uint8Array)
    || (purpose !== undefined && purpose !== 'view' && purpose !== 'frames' && purpose !== 'preview' && purpose !== 'jpeg')) {
    return { v: mediaProtocol, id, ok: false, reason: 'malformed' };
  }
  if (purpose === 'preview') return { v: mediaProtocol, id, ok: true, preview: parsePreviewHtml(bytes) };
  if (purpose === 'jpeg') return avatarJpeg(id, bytes);
  if (isGif(bytes)) {
    const g = sanitizeGif(bytes);
    if (!g.ok) return { v: mediaProtocol, id, ok: false, reason: g.reason };
    // The sanitized bytes parsed once already; a decode that throws here still answers no picture, never the original.
    const safely = <T>(fn: () => T): T | null => { try { return fn(); } catch { return null; } };
    if (purpose === 'frames') return { v: mediaProtocol, id, ok: true, frames: safely(() => gifFrames(g.bytes, animEdge, animBudget)) };
    if (purpose === 'view') return { v: mediaProtocol, id, ok: true, view: safely(() => gifRendition(g.bytes, viewEdge)) };
    return { v: mediaProtocol, id, ok: true, format: 'gif', bytes: g.bytes, width: g.width, height: g.height, thumb: safely(() => gifRendition(g.bytes, thumbEdge)) };
  }
  const s = sanitizeImage(bytes);
  if (!s.ok) return { v: mediaProtocol, id, ok: false, reason: s.reason };
  if (purpose === 'frames') return { v: mediaProtocol, id, ok: true, frames: null };
  if (purpose === 'view') {
    let view: ReturnType<typeof decodeRendition> = null;
    try { view = decodeRendition(s.format, s.bytes, viewEdge); } catch { view = null; }
    return { v: mediaProtocol, id, ok: true, view };
  }
  let thumb: ReturnType<typeof decodeThumbnail> = null;
  try { thumb = decodeThumbnail(s.format, s.bytes); } catch { thumb = null; }
  return { v: mediaProtocol, id, ok: true, format: s.format, bytes: s.bytes, width: s.width, height: s.height, thumb };
}

/** MSGR-6.15-DESKTOP: purpose 'jpeg' (see the header). */
function avatarJpeg(id: number, bytes: Uint8Array): MediaReply {
  if (isGif(bytes)) return { v: mediaProtocol, id, ok: false, reason: 'unsupported' };
  let s = sanitizeImage(bytes);
  if (!s.ok) return { v: mediaProtocol, id, ok: false, reason: s.reason };
  if (s.format === 'png') {
    let picture: ReturnType<typeof decodeRendition> = null, jpeg: Uint8Array | null = null;
    try { picture = decodeRendition('png', s.bytes, viewEdge); jpeg = picture ? encodeJpeg(picture.width, picture.height, picture.rgba) : null; } catch { jpeg = null; }
    picture?.rgba.fill(0);
    if (!jpeg) return { v: mediaProtocol, id, ok: false, reason: 'unsupported' };
    s = sanitizeImage(jpeg);
    if (!s.ok) return { v: mediaProtocol, id, ok: false, reason: 'malformed' };
  }
  let thumb: ReturnType<typeof decodeThumbnail> = null;
  try { thumb = decodeThumbnail('jpeg', s.bytes); } catch { thumb = null; }
  // A JPEG no desktop could show (progressive / arithmetic-coded, over maxDecodePixels: no thumbnail) is refused, never published unseen.
  if (!thumb) { s.bytes.fill(0); return { v: mediaProtocol, id, ok: false, reason: 'unsupported' }; }
  return { v: mediaProtocol, id, ok: true, format: 'jpeg', bytes: s.bytes, width: s.width, height: s.height, thumb };
}

// Inside the utilityProcess (Electron sets process.parentPort there; never under node or in the main process).
const parent = (process as unknown as { parentPort?: { on(event: 'message', fn: (e: { data: unknown }) => void): void; postMessage(m: unknown): void } }).parentPort;
if (parent) parent.on('message', (e) => { parent.postMessage(prepareMedia(e.data)); });
