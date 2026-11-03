// TEST BUILD ONLY (MSGR-14.20-DESKTOP): controlled image fixtures, built byte by byte here (no encoder library, no binary
// blob), so every byte they carry is named. Each GOOD fixture is a real, decodable image that ALSO carries location and
// camera metadata in every container its format has:
//   - JPEG (baseline, 16 x 16, YCbCr 4:2:0, the Annex K luminance DC table): APP0 JFIF, APP1 Exif (IFD0 Make + a GPS IFD with
//     latitude/longitude rationals), APP1 XMP (exif:GPSLatitude), APP2 ICC-shaped bytes, APP13 Photoshop-shaped bytes and a COM
//     comment, then the DQT/SOF0/DHT/SOS scan and EOI, then trailing bytes after EOI (as a "motion photo" appends a payload);
//   - PNG (8 x 4 RGBA): eXIf (the same Exif payload), tEXt / zTXt / iTXt (XMP) and tIME around a kept pHYs, then the IDAT.
// `canaries` are byte strings that occur ONLY inside that metadata (the scan goes red on each fixture's input, which the
// suites assert before they assert the canaries are gone). The BAD fixtures are the failure boundary: a truncated JPEG and a
// PNG with a corrupted chunk CRC (both refused whole), plus an unsanitizable image type (TIFF) refused too.
import { deflateSync } from 'node:zlib';

const u16be = (n) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);
const u32be = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
/** The camera/location values: each one occurs only inside metadata. */
export const gps = Object.freeze({ make: 'GarnetFixtureCam', latitude: 0x13572468, longitude: 0x24681357, comment: 'gps-canary 51.5007N 0.1246W',
  xmp: 'exif:GPSLatitude="51,30.042N"' });
/** A little-endian TIFF/Exif payload: IFD0 { Make, GPSInfo -> GPS IFD { LatitudeRef N, Latitude, LongitudeRef W, Longitude } }. */
export function exifPayload() {
  const make = Buffer.from(`${gps.make}\0`, 'latin1');
  const entries0 = 2, ifd0 = 8, ifd0Size = 2 + entries0 * 12 + 4, makeAt = ifd0 + ifd0Size, gpsAt = makeAt + make.length + (make.length % 2);
  const gpsEntries = 4, gpsSize = 2 + gpsEntries * 12 + 4, latAt = gpsAt + gpsSize, lonAt = latAt + 24;
  const b = Buffer.alloc(lonAt + 24);
  b.write('II', 0, 'latin1'); b.writeUInt16LE(42, 2); b.writeUInt32LE(ifd0, 4);
  const entry = (at, tag, type, count, value) => { b.writeUInt16LE(tag, at); b.writeUInt16LE(type, at + 2); b.writeUInt32LE(count, at + 4); b.writeUInt32LE(value, at + 8); };
  b.writeUInt16LE(entries0, ifd0);
  entry(ifd0 + 2, 0x010f, 2, make.length, makeAt);
  entry(ifd0 + 14, 0x8825, 4, 1, gpsAt);
  make.copy(b, makeAt);
  b.writeUInt16LE(gpsEntries, gpsAt);
  entry(gpsAt + 2, 0x0001, 2, 2, 0x4e); // 'N'
  entry(gpsAt + 14, 0x0002, 5, 3, latAt);
  entry(gpsAt + 26, 0x0003, 2, 2, 0x57); // 'W'
  entry(gpsAt + 38, 0x0004, 5, 3, lonAt);
  for (const [at, first] of [[latAt, gps.latitude], [lonAt, gps.longitude]]) {
    b.writeUInt32LE(first, at); b.writeUInt32LE(1, at + 4); b.writeUInt32LE(30, at + 8); b.writeUInt32LE(1, at + 12); b.writeUInt32LE(4204, at + 16); b.writeUInt32LE(100, at + 20);
  }
  return b;
}
/** Every metadata byte string the scans look for (as Buffers). */
export const canaries = Object.freeze([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(gps.make, 'latin1'), u32le(gps.latitude), u32le(gps.longitude),
  Buffer.from(gps.comment, 'latin1'), Buffer.from(gps.xmp, 'latin1'), Buffer.from('eXIf', 'latin1'), Buffer.from('tEXt', 'latin1'), Buffer.from('iTXt', 'latin1'),
  Buffer.from('zTXt', 'latin1'), Buffer.from('tIME', 'latin1'), Buffer.from('ICC_PROFILE', 'latin1'), Buffer.from('Photoshop 3.0', 'latin1'), Buffer.from('motion-photo-trailer', 'latin1')]);
function u32le(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; }
/** The canaries `bytes` contains (by their latin1 text), [] when none. */
export const metadataIn = (bytes) => canaries.filter((c) => Buffer.from(bytes).includes(c)).map((c) => c.toString('latin1'));

// JPEG: a minimal baseline encoder for FLAT 8 x 8 blocks (DC only, every AC coefficient zero), enough for a real decodable scan.
const segment = (marker, body) => Buffer.concat([Buffer.from([0xff, marker]), u16be(body.length + 2), body]);
const dcBits = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], dcValues = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
/** Canonical Huffman codes from BITS/HUFFVAL (T.81 Annex C). */
function canonical(bits, values) { const out = new Map(); let code = 0, k = 0; for (let len = 1; len <= 16; len++) { for (let i = 0; i < bits[len - 1]; i++) out.set(values[k++], { code: code++, len }); code <<= 1; } return out; }
const dcCodes = canonical(dcBits, dcValues), acEob = { code: 0, len: 1 };
/** The scan of `blocks` (component index per block, its flat level 0..255), DC predicted per component. */
function scan(blocks) {
  const bits = [];
  const put = (value, len) => { for (let i = len - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  const pred = new Map();
  for (const { c, level } of blocks) {
    const dc = 8 * (level - 128), diff = dc - (pred.get(c) ?? 0); pred.set(c, dc);
    const size = diff === 0 ? 0 : Math.floor(Math.log2(Math.abs(diff))) + 1, h = dcCodes.get(size);
    put(h.code, h.len);
    if (size > 0) put(diff > 0 ? diff : (diff - 1) & ((1 << size) - 1), size);
    put(acEob.code, acEob.len);
  }
  while (bits.length % 8 !== 0) bits.push(1);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) { const byte = bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0); out.push(byte); if (byte === 0xff) out.push(0); }
  return Buffer.from(out);
}
/** Y levels of the four 8 x 8 luma blocks (top-left, top-right, bottom-left, bottom-right) and the flat Cb / Cr. */
export const jpegLevels = Object.freeze({ y: [64, 128, 192, 240], cb: 100, cr: 170 });
/** The decoded RGB of one luma level under the fixture's flat chroma (JFIF YCbCr -> RGB, rounded, clamped). */
export function jpegRgb(y, cb = jpegLevels.cb, cr = jpegLevels.cr) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return [clamp(y + 1.402 * (cr - 128)), clamp(y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128)), clamp(y + 1.772 * (cb - 128))];
}
/** A baseline JPEG; `metadata` adds every metadata segment and the trailer, `gray` makes it one 8 x 8 luma block. */
export function jpegFixture({ metadata = true, gray = false } = {}) {
  const dqt = segment(0xdb, Buffer.concat([Buffer.from([0x00]), Buffer.alloc(64, 1)]));
  const sof = gray ? segment(0xc0, Buffer.from([8, 0, 8, 0, 8, 1, 1, 0x11, 0]))
    : segment(0xc0, Buffer.from([8, 0, 16, 0, 16, 3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0]));
  const dht = segment(0xc4, Buffer.concat([Buffer.from([0x00, ...dcBits, ...dcValues]), Buffer.from([0x10, 1, ...Array(15).fill(0), 0x00])]));
  const sos = gray ? segment(0xda, Buffer.from([1, 1, 0x00, 0, 63, 0])) : segment(0xda, Buffer.from([3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0]));
  const blocks = gray ? [{ c: 0, level: jpegLevels.y[1] }]
    : [...jpegLevels.y.map((level) => ({ c: 0, level })), { c: 1, level: jpegLevels.cb }, { c: 2, level: jpegLevels.cr }];
  const meta = metadata ? [segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exifPayload()])),
    segment(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description ${gps.xmp}/></x:xmpmeta>`, 'latin1')),
    segment(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0', 'latin1'), Buffer.from([1, 1]), Buffer.from('fixture-profile-desc', 'latin1')])),
    segment(0xed, Buffer.from('Photoshop 3.0\0fixture-iptc-city', 'latin1')),
    segment(0xfe, Buffer.from(gps.comment, 'latin1'))] : [];
  const jfif = segment(0xe0, Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
  return Buffer.concat([Buffer.from([0xff, 0xd8]), jfif, ...meta, dqt, sof, dht, sos, scan(blocks), Buffer.from([0xff, 0xd9]),
    ...(metadata ? [Buffer.from('motion-photo-trailer', 'latin1')] : [])]);
}

// PNG: chunks with their real CRC-32 (computed here, independently of the production parser).
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); return Buffer.concat([u32be(data.length), body, u32be(crc32(body))]); };
/** The fixture's RGBA pixels, row-major: 8 x 4, each pixel a distinct opaque color (alpha 255) except the last (alpha 0). */
export const pngSize = Object.freeze({ width: 8, height: 4 });
export const pngPixel = (x, y) => [x * 30, y * 60, 255 - x * 30, x === 7 && y === 3 ? 0 : 255];
export function pngFixture({ metadata = true } = {}) {
  const { width, height } = pngSize, raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) { raw[y * (1 + width * 4)] = 0; for (let x = 0; x < width; x++) Buffer.from(pngPixel(x, y)).copy(raw, y * (1 + width * 4) + 1 + x * 4); }
  const ihdr = Buffer.concat([u32be(width), u32be(height), Buffer.from([8, 6, 0, 0, 0])]);
  const phys = Buffer.concat([u32be(2835), u32be(2835), Buffer.from([1])]);
  const meta = metadata ? [chunk('eXIf', exifPayload()), chunk('tEXt', Buffer.from(`Comment\0${gps.comment}`, 'latin1')),
    chunk('zTXt', Buffer.concat([Buffer.from('Location\0\0', 'latin1'), deflateSync(Buffer.from(gps.comment, 'latin1'))])),
    chunk('iTXt', Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0${gps.xmp}`, 'latin1')), chunk('tIME', Buffer.from([0x07, 0xea, 10, 23, 12, 0, 0]))] : [];
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...meta.slice(0, 2), chunk('pHYs', phys), ...meta.slice(2),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Bad: the EXIF JPEG cut inside its scan (no EOI). */
export const truncatedJpeg = () => { const j = jpegFixture({ metadata: true }), at = j.indexOf(Buffer.from([0xff, 0xda])); return j.subarray(0, at + 14); };
/** Bad: the EXIF PNG with one bit of the IHDR CRC flipped. */
export const badCrcPng = () => { const p = Buffer.from(pngFixture()); p[8 + 8 + 13 + 3] ^= 1; return p; };
/** Bad: a TIFF (little-endian) carrying the same Exif payload: an image type this build cannot sanitize, so it is refused. */
export const tiffImage = () => exifPayload();
