// TEST BUILD ONLY (MSGR-14.12-DESKTOP): controlled GIF fixtures, built byte by byte here (an LZW ENCODER written for the
// fixtures, independently of the production decoder in src/main/image-gif.ts; no encoder library, no binary blob), so every
// byte they carry is named. The GOOD fixture is a real, decodable animated GIF89a (4 x 4 px, three frames of distinct solid
// colours, 100 / 200 / 300 ms, NETSCAPE2.0 loop forever) that ALSO carries every metadata container GIF has: a Comment
// Extension, an XMP Application Extension ("XMP DataXMP"), an ICC-profile Application Extension ("ICCRGBG1012"), a Plain Text
// Extension (with the Graphic Control Extension that belongs to it) and bytes after the trailer. `canaries` are byte strings
// that occur ONLY inside that metadata (each scan is first asserted RED on the input). A GIF87a single frame, an interlaced
// frame, a transparent-over-disposal frame and a finite loop count exercise the decoder. The BAD fixtures are the failure
// boundary: truncated (no trailer), corrupt LZW (an invalid first code), a frame outside the logical screen, a frame with no
// colour table, an oversized canvas and an absurd frame count (the last two `unsupported`: well formed but past the bounds).

/** The metadata values: each one occurs only inside a metadata block. */
export const gifCanaries = Object.freeze({ comment: 'garnet-gif-comment 51.5007N', xmp: 'garnet-gif-xmp exif:GPSLatitude="51,30.042N"',
  icc: 'garnet-gif-icc-profile', text: 'garnet-gif-plaintext', trailer: 'garnet-gif-after-trailer' });
/** Every metadata byte string the scans look for. */
export const gifMetadataIn = (bytes) => Object.entries(gifCanaries).filter(([, s]) => Buffer.from(bytes).includes(Buffer.from(s, 'latin1'))).map(([k]) => k);
/** The good fixture's three frame colours (palette entries 1..3; entry 0 is black). */
export const frameColors = Object.freeze([[0xe0, 0x20, 0x20], [0x20, 0xc0, 0x40], [0x30, 0x50, 0xf0]]);
export const gifSize = Object.freeze({ width: 4, height: 4 });
export const gifDelays = Object.freeze([100, 200, 300]);

const u16 = (n) => [n & 0xff, (n >> 8) & 0xff];
const latin = (s) => [...Buffer.from(s, 'latin1')];
/** Data split into GIF sub-blocks (<= 255 bytes each) plus the zero terminator. */
const blocks = (data) => { const out = []; for (let at = 0; at < data.length; at += 255) { const part = data.slice(at, at + 255); out.push(part.length, ...part); } out.push(0); return out; };

/** A GIF LZW encoder (variable code size from min + 1 to 12, a clear first, a clear whenever the table fills, the end code last). */
export function lzwEncode(indices, min) {
  const clear = 1 << min, eoi = clear + 1, out = [];
  let size = min + 1, next = eoi + 1, acc = 0, bits = 0, dict = new Map();
  const put = (code) => { acc |= code << bits; bits += size; while (bits >= 8) { out.push(acc & 0xff); acc >>>= 8; bits -= 8; } };
  put(clear);
  let prefix = indices[0];
  for (let k = 1; k < indices.length; k++) {
    const c = indices[k], key = prefix * 256 + c;
    if (dict.has(key)) { prefix = dict.get(key); continue; }
    put(prefix);
    if (next < 4096) { dict.set(key, next++); if (next > 1 << size && size < 12) size++; }
    else { put(clear); dict = new Map(); size = min + 1; next = eoi + 1; }
    prefix = c;
  }
  put(prefix); put(eoi);
  if (bits > 0) out.push(acc & 0xff);
  return out;
}

const palette = (colors) => { const n = Math.max(2, 1 << Math.ceil(Math.log2(colors.length))), out = []; for (let i = 0; i < n; i++) out.push(...(colors[i] ?? [0, 0, 0])); return { bits: Math.log2(n) - 1, bytes: out }; };
const gce = ({ delayCs = 10, disposal = 1, transparent = null }) => [0x21, 0xf9, 0x04, (disposal << 2) | (transparent === null ? 0 : 1), ...u16(delayCs), transparent ?? 0, 0x00];
/**
 * A GIF from parts. frames: [{ x, y, w, h, indices, delayCs, disposal, transparent, local (colours), interlaced, min, data (raw
 * LZW bytes instead of encoding `indices`), dataBlocks (explicit LZW sub-blocks), gce (false: none) }]; `loop` a NETSCAPE count (null: no block); the metadata flags
 * add each container; `trailer` false drops the trailer; `junk` appends bytes after it.
 */
export function gif({ version = '89a', width = 4, height = 4, colors = [[0, 0, 0], ...frameColors], global = true, frames, loop = 0, comment = false, xmp = false,
  icc = false, plainText = false, trailer = true, junk = false }) {
  const g = palette(colors), out = [...latin(`GIF${version}`), ...u16(width), ...u16(height), global ? 0x80 | (g.bits << 4) | g.bits : 0, 0, 0, ...(global ? g.bytes : [])];
  if (loop !== null) out.push(0x21, 0xff, 0x0b, ...latin('NETSCAPE2.0'), 0x03, 0x01, ...u16(loop), 0x00);
  if (comment) out.push(0x21, 0xfe, ...blocks(latin(gifCanaries.comment)));
  if (xmp) out.push(0x21, 0xff, 0x0b, ...latin('XMP DataXMP'), ...blocks(latin(`<x:xmpmeta>${gifCanaries.xmp}</x:xmpmeta>`)));
  if (icc) out.push(0x21, 0xff, 0x0b, ...latin('ICCRGBG1012'), ...blocks(latin(gifCanaries.icc)));
  if (plainText) out.push(...gce({ delayCs: 50 }), 0x21, 0x01, 12, ...u16(0), ...u16(0), ...u16(4), ...u16(4), 4, 4, 1, 0, ...blocks(latin(gifCanaries.text)));
  for (const f of frames) {
    const local = f.local ? palette(f.local) : null, min = f.min ?? Math.max(2, (local ?? g).bits + 1);
    if (f.gce !== false) out.push(...gce(f));
    out.push(0x2c, ...u16(f.x ?? 0), ...u16(f.y ?? 0), ...u16(f.w), ...u16(f.h), (local ? 0x80 | local.bits : 0) | (f.interlaced ? 0x40 : 0), ...(local ? local.bytes : []));
    out.push(min, ...(f.dataBlocks ? [...f.dataBlocks.flatMap((part) => [part.length, ...part]), 0] : blocks(f.data ?? lzwEncode(f.indices, min))));
  }
  if (trailer) out.push(0x3b);
  if (junk) out.push(...latin(gifCanaries.trailer));
  return Buffer.from(out);
}
const solid = (i, n = 16) => new Array(n).fill(i);
/** The GOOD fixture: three solid 4 x 4 frames (red, green, blue), 100 / 200 / 300 ms, loop forever, every metadata block. */
export const animatedGif = ({ metadata = true, loop = 0 } = {}) => gif({ loop, comment: metadata, xmp: metadata, icc: metadata, plainText: metadata, junk: metadata,
  frames: [1, 2, 3].map((i, k) => ({ w: 4, h: 4, indices: solid(i), delayCs: gifDelays[k] / 10 })) });
/** Frame k of the good fixture as RGBA (4 x 4, opaque). */
export const framePixels = (k) => { const out = Buffer.alloc(64); for (let p = 0; p < 16; p++) { out.set(frameColors[k], p * 4); out[p * 4 + 3] = 255; } return out; };
/** Valid near-budget player: 163 x 160 x 160 RGBA = 16,691,200 bytes, independently of the eight-player cap. */
export const nearBudgetGif = () => gif({ width: 160, height: 160, frames: Array.from({ length: 163 }, (_, i) => ({
  w: 160, h: 160, indices: solid(1 + i % 3, 160 * 160), delayCs: 10,
})) });
/** A GIF87a single frame: a 4 x 2 picture whose left half is palette 1 and right half palette 3; no extension at all. */
export const stillGif = () => gif({ version: '87a', height: 2, loop: null, frames: [{ w: 4, h: 2, gce: false, indices: [1, 1, 3, 3, 1, 1, 3, 3] }] });
/** An interlaced 1 x 8 frame whose rows are palette 1..3 in turn (decoded order differs from display order). */
export const interlacedGif = () => gif({ width: 1, height: 8, loop: null, frames: [{ w: 1, h: 8, interlaced: true, gce: false,
  indices: [0, 4, 2, 6, 1, 3, 5, 7].map((row) => 1 + (row % 3)) }] });
/** Frame 1 solid red, then a 2 x 2 frame at (1, 1) whose index 0 is transparent, disposed to background (disposal 2) before frame 3. */
export const compositeGif = () => gif({ loop: 2, frames: [{ w: 4, h: 4, indices: solid(1), disposal: 1 }, { x: 1, y: 1, w: 2, h: 2, indices: [2, 0, 0, 2], transparent: 0, disposal: 2 },
  { x: 0, y: 0, w: 1, h: 1, indices: [3] }] });

/** MSGR-11.129: these bytes occur only AFTER a frame's EOI, inside its image-data sub-block chain. */
export const postEoiCanary = 'garnet-gif-post-eoi-unchecked-payload';
export const hasPostEoi = (bytes) => Buffer.from(bytes).includes(Buffer.from(postEoiCanary, 'latin1'));
// Pack explicitly supplied 3-bit codes, LSB first. A clear (4) before each literal keeps the code width at 3;
// this does not use lzwEncode or the production decoder to decide either the EOI boundary or expected output.
const threeBitCodes = (codes) => {
  const bytes = new Array(Math.ceil(codes.length * 3 / 8)).fill(0);
  codes.forEach((code, k) => { for (let bit = 0; bit < 3; bit++) bytes[Math.floor((k * 3 + bit) / 8)] |= ((code >> bit) & 1) << ((k * 3 + bit) % 8); });
  return bytes;
};
/** Independent expected bytes/pixels, including preserved sub-block segmentation through EOI. Fresh buffers on every call. */
export function postEoiCases() {
  const canary = latin(postEoiCanary), one = threeBitCodes([4, 1, 5]), aligned = threeBitCodes([4, 1, 4, 2, 4, 3, 4, 5]);
  const make = (name, width, inputBlocks, cleanBlocks, indices) => {
    const frame = { w: width, h: 1, min: 2, delayCs: 20 };
    return { name, input: gif({ width, height: 1, loop: null, frames: [{ ...frame, dataBlocks: inputBlocks }] }),
      expected: gif({ width, height: 1, loop: null, frames: [{ ...frame, dataBlocks: cleanBlocks }] }),
      width, height: 1, delays: [200], plays: 1, rgba: Buffer.from(indices.flatMap((i) => [...frameColors[i - 1], 255])) };
  };
  // one = [0x4c, 0x01], EOI occupies bits 6..8; aligned's EOI ends at bit 24.
  const cases = [
    make('same-block-unaligned', 1, [[one[0], one[1] | 0xfe, ...canary]], [one], [1]),
    make('later-sub-blocks', 1, [one, canary, canary], [one], [1]),
    make('eoi-spans-sub-blocks', 1, [[one[0]], [one[1] | 0xfe, ...canary]], [[one[0]], [one[1]]], [1]),
    make('byte-aligned', 3, [aligned.slice(0, 2), [aligned[2], ...canary], canary], [aligned.slice(0, 2), [aligned[2]]], [1, 2, 3]),
    make('byte-aligned-later-sub-block', 3, [aligned, canary], [aligned], [1, 2, 3]),
  ];
  const local = { w: 1, h: 1, min: 2, gce: false, local: [[0, 0, 0], frameColors[1]] };
  cases.push({ name: 'gif87a-local-palette', input: gif({ version: '87a', width: 1, height: 1, global: false, loop: null,
    frames: [{ ...local, dataBlocks: [[one[0], one[1] | 0xfe, ...canary]] }] }),
    expected: gif({ version: '87a', width: 1, height: 1, global: false, loop: null, frames: [{ ...local, dataBlocks: [one] }] }),
    width: 1, height: 1, delays: [100], plays: 1, rgba: Buffer.from([...frameColors[1], 255]) });
  const cleanFrames = [1, 2, 3].map((i, k) => {
    const codes = solid(i).flatMap((index) => [4, index]);
    // 33 codes = 99 bits (3 used in final byte); seven extra clears make 40 codes = 120 bits.
    if (k === 1) codes.push(...new Array(7).fill(4));
    codes.push(5);
    const data = threeBitCodes(codes);
    return { w: 4, h: 4, min: 2, delayCs: gifDelays[k] / 10, dataBlocks: k === 2 ? [data.slice(0, -1), data.slice(-1)] : [data] };
  });
  const dirtyFrames = cleanFrames.map((f, k) => {
    const parts = f.dataBlocks.map((part) => [...part]), last = parts.at(-1);
    if (k !== 1) last[last.length - 1] |= 0xf8;
    if (k === 0) last.push(...canary); else parts.push(canary);
    return { ...f, dataBlocks: parts };
  });
  cases.push({ name: 'multiple-frames', input: gif({ loop: 2, frames: dirtyFrames, comment: true, xmp: true, icc: true, plainText: true, junk: true }),
    expected: gif({ loop: 2, frames: cleanFrames }),
    width: 4, height: 4, delays: [...gifDelays], plays: 3, rgba: Buffer.concat([0, 1, 2].map(framePixels)) });
  return cases;
}

/** Complete pixels but no EOI: the existing compatibility tolerance, pinned separately from post-EOI stripping. */
export const noEoiGif = () => gif({ width: 1, height: 1, loop: null, frames: [{ w: 1, h: 1, min: 2, data: [0x0c] }] }); // clear, red, two padding bits
/** Restore-to-previous: a green overlay is discarded before the final blue pixel is placed over the saved red canvas. */
export const previousGif = () => gif({ loop: null, frames: [{ w: 4, h: 4, indices: solid(1) },
  { x: 1, y: 1, w: 2, h: 2, indices: solid(2, 4), disposal: 3 }, { w: 1, h: 1, indices: [3] }] });
/** The BAD fixtures (the failure boundary), each with the reason the worker must give. */
export const badGifs = Object.freeze({
  truncated: () => ({ bytes: animatedGif().subarray(0, animatedGif({ metadata: false }).length - 9), reason: 'malformed' }),
  noTrailer: () => ({ bytes: animatedGif({ metadata: false }).subarray(0, animatedGif({ metadata: false }).length - 1), reason: 'malformed' }),
  // min code size 2: clear (4) then 7, an invalid first code (no prefix exists for it), packed LSB first.
  corruptLzw: () => ({ bytes: gif({ frames: [{ w: 4, h: 4, min: 2, data: [0x3c, 0x00] }] }), reason: 'malformed' }),
  outside: () => ({ bytes: gif({ frames: [{ x: 2, w: 4, h: 4, indices: solid(1) }] }), reason: 'malformed' }),
  noColorTable: () => ({ bytes: gif({ global: false, frames: [{ w: 4, h: 4, indices: solid(1), min: 2 }] }), reason: 'malformed' }),
  shortPixels: () => ({ bytes: gif({ frames: [{ w: 4, h: 4, indices: solid(1, 12) }] }), reason: 'malformed' }),
  extraPixels: () => ({ bytes: gif({ width: 1, height: 1, frames: [{ w: 1, h: 1, data: threeBitCodes([4, 1, 4, 2, 5]) }] }), reason: 'malformed' }),
  // A valid EOI does not excuse a malformed original sub-block chain (length 255 with only a short payload left).
  truncatedPostEoi: () => { const bytes = postEoiCases()[1].input; bytes[bytes.indexOf(Buffer.from(postEoiCanary, 'latin1')) - 1] = 255; return { bytes, reason: 'malformed' }; },
  oversized: () => ({ bytes: gif({ width: 5000, height: 4, frames: [{ w: 4, h: 4, indices: solid(1) }] }), reason: 'unsupported' }),
  tooManyFrames: () => ({ bytes: gif({ width: 1, height: 1, frames: Array.from({ length: 501 }, () => ({ w: 1, h: 1, indices: [1] })) }), reason: 'unsupported' }),
});
