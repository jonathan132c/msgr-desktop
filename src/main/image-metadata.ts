/**
 * Image metadata sanitizer (MSGR-14.20-DESKTOP; pure, single owner). Loaded ONLY by the isolated media worker
 * (media-worker.ts, an Electron utilityProcess): the main process never parses image bytes. It rewrites a JPEG or PNG at
 * the container level, keeping only what a decoder needs to show the picture, and refuses the whole file on any structural
 * doubt, so a file it cannot fully account for is never sent:
 *   - JPEG: every APPn segment (APP0 JFIF, APP1 Exif with its GPS IFD and XMP, APP2 ICC/MPF, APP13 IPTC, ...) and every COM
 *     comment is dropped, except APP14 "Adobe" (its 12 bytes carry only the colour transform a decoder needs, no camera or
 *     location data); bytes after EOI (an appended preview or motion payload) are dropped. SOI, DQT, SOF, DHT, DRI, SOS and
 *     the entropy-coded data are kept byte for byte. Consequences, named: the Exif orientation goes with the Exif block (a
 *     camera-rotated photo shows as stored), and an embedded colour profile goes too (colours read as sRGB).
 *   - PNG: chunks are checked (length bounds, CRC-32) and only IHDR, PLTE, tRNS, gAMA, cHRM, sRGB, sBIT, bKGD, pHYs, IDAT and
 *     IEND are kept; eXIf, tEXt, zTXt, iTXt, tIME, iCCP and every other ancillary chunk are dropped; an unknown CRITICAL
 *     chunk refuses the file; bytes after IEND are dropped.
 * The pixel dimensions come from the SANITIZED bytes (SOFn / IHDR). Nothing here decodes pixels (image-decode.ts does, in the
 * same worker) or logs.
 */
export type ImageFormat = 'jpeg' | 'png';
export type Sanitized = Readonly<{ ok: true; format: ImageFormat; bytes: Uint8Array; width: number; height: number }> | Readonly<{ ok: false; reason: 'not-image' | 'unsupported' | 'malformed' }>;
const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
/** ISO-BMFF brands of HEIF / AVIF / JPEG XL (MSGR-11.83-DESKTOP: heif, mif2, avio, jxl). */
const heifBrands = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis', 'heif', 'mif2', 'avio', 'jxl '];
/**
 * MSGR-11.83-DESKTOP: an ftyp box whose major brand (byte 8) or any compatible brand (from byte 16 to the box's declared
 * size, never past the bytes given) is a HEIF / AVIF / JPEG XL brand.
 */
function heifFtyp(b: Uint8Array): boolean {
  if (b.length < 12 || ascii(b, 4, 4) !== 'ftyp') return false;
  if (heifBrands.includes(ascii(b, 8, 4))) return true;
  const size = (((b[0] as number) << 24) >>> 0) + ((b[1] as number) << 16) + ((b[2] as number) << 8) + (b[3] as number);
  for (let at = 16, end = Math.min(size, b.length); at + 4 <= end; at += 4) if (heifBrands.includes(ascii(b, at, 4))) return true;
  return false;
}
/** MSGR-11.83-DESKTOP: a bare JPEG XL codestream, and the 12-byte JPEG XL container signature box. */
const jxlCodestream = [0xff, 0x0a], jxlContainer = [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a];
/**
 * What the bytes are by their signature: a JPEG or PNG this module rewrites, `other` for an image container that can carry
 * Exif/XMP but has no sanitizer here (TIFF, WebP, HEIF/AVIF, MSGR-11.83-DESKTOP JPEG XL), else null (not an image: sent as a
 * plain file). Kept identical to media-decoder.ts imageKind (test/image-metadata.test.mjs MSGR-11.83 N3 pins the two together).
 */
export function imageFormat(b: Uint8Array): ImageFormat | 'other' | null {
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(b, png)) return 'png';
  if (startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2a])) return 'other';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'other';
  if (heifFtyp(b)) return 'other';
  if (startsWith(b, jxlCodestream) || startsWith(b, jxlContainer)) return 'other';
  return null;
}

/**
 * The kept APP14: exactly an "Adobe" segment (identifier + version, flags, transform). `at` is the segment's 2-byte length
 * field, so the identifier starts at at + 2 (MSGR-11.83-DESKTOP).
 */
const isAdobe = (b: Uint8Array, at: number, len: number) => len === 14 && ascii(b, at + 2, 5) === 'Adobe';
const sofMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const keptJpeg = new Set([0xdb, 0xc4, 0xdd, 0xcc, ...sofMarkers]);
function sanitizeJpeg(b: Uint8Array): Sanitized {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let at = 2, width = 0, height = 0, scans = 0;
  const bad = { ok: false, reason: 'malformed' } as const;
  for (;;) {
    if (at >= b.length || b[at] !== 0xff) return bad;
    while (at < b.length && b[at] === 0xff) at++; // fill bytes
    if (at >= b.length) return bad;
    const marker = b[at] as number, start = at - 1;
    at++;
    if (marker === 0xd9) { if (scans === 0 || width === 0) return bad; parts.push(Uint8Array.of(0xff, 0xd9)); break; }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) return bad;
    if (at + 2 > b.length) return bad;
    const len = ((b[at] as number) << 8) | (b[at + 1] as number);
    if (len < 2 || at + len > b.length) return bad;
    const end = at + len;
    if (sofMarkers.has(marker)) {
      if (width !== 0 || len < 8) return bad;
      height = ((b[at + 3] as number) << 8) | (b[at + 4] as number); width = ((b[at + 5] as number) << 8) | (b[at + 6] as number);
      if (width === 0 || height === 0) return bad;
    }
    if (marker === 0xda) {
      if (width === 0) return bad;
      // The scan: entropy-coded bytes up to the next marker that is not a stuffed 0x00 or a restart (RST0..7).
      let p = end;
      for (;;) {
        if (p + 1 >= b.length) return bad;
        if (b[p] === 0xff && b[p + 1] !== 0x00 && !((b[p + 1] as number) >= 0xd0 && (b[p + 1] as number) <= 0xd7) && b[p + 1] !== 0xff) break;
        p++;
      }
      parts.push(b.subarray(start, p)); scans++; at = p; continue;
    }
    const app = marker >= 0xe0 && marker <= 0xef;
    if ((keptJpeg.has(marker)) || (marker === 0xee && isAdobe(b, at, len))) parts.push(b.subarray(start, end));
    else if (!app && marker !== 0xfe) return bad; // an unknown, non-metadata marker: not accounted for
    at = end;
  }
  return { ok: true, format: 'jpeg', bytes: concat(parts), width, height };
}

const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Uint8Array): number { let c = 0xffffffff; for (const v of b) c = (crcTable[(c ^ v) & 0xff] as number) ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
const keptPng = new Set(['IHDR', 'PLTE', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD', 'pHYs', 'IDAT', 'IEND']);
const u32 = (b: Uint8Array, at: number) => (((b[at] as number) << 24) >>> 0) + ((b[at + 1] as number) << 16) + ((b[at + 2] as number) << 8) + (b[at + 3] as number);
function sanitizePng(b: Uint8Array): Sanitized {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let at = 8, width = 0, height = 0, idat = false;
  const bad = { ok: false, reason: 'malformed' } as const;
  for (;;) {
    if (at + 12 > b.length) return bad;
    const len = u32(b, at), type = ascii(b, at + 4, 4);
    if (len > 0x7fffffff || at + 12 + len > b.length || !/^[A-Za-z]{4}$/.test(type)) return bad;
    if (crc32(b.subarray(at + 4, at + 8 + len)) !== u32(b, at + 8 + len)) return bad;
    if ((at === 8) !== (type === 'IHDR')) return bad;
    if (type === 'IHDR') { if (len !== 13) return bad; width = u32(b, at + 8); height = u32(b, at + 12); if (width === 0 || height === 0) return bad; }
    if (type === 'IDAT') idat = true;
    const whole = b.subarray(at, at + 12 + len);
    if (keptPng.has(type)) parts.push(whole);
    else if (type.charCodeAt(0) < 0x61) return bad; // an unknown critical chunk
    at += 12 + len;
    if (type === 'IEND') break;
  }
  return idat ? { ok: true, format: 'png', bytes: concat(parts), width, height } : bad;
}
function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/** The sanitized copy of `bytes` (a new buffer; the input is not changed), or why it was refused. */
export function sanitizeImage(bytes: Uint8Array): Sanitized {
  const format = imageFormat(bytes);
  if (format === null) return { ok: false, reason: 'not-image' };
  if (format === 'other') return { ok: false, reason: 'unsupported' };
  return format === 'jpeg' ? sanitizeJpeg(bytes) : sanitizePng(bytes);
}
