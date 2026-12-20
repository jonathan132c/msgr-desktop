/**
 * Pure baseline JFIF encoder (MSGR-6.15-DESKTOP; loaded ONLY by media-worker.ts, test/media-protection.test.mjs pins the one importer).
 * A group photo given as a PNG is decoded in the isolated worker and re-encoded here, so the avatar the group's other members open is
 * always a JPEG (the published content-schema avatar format): 8-bit YCbCr, one sampling per component (no subsampling), the
 * Annex K quantization tables scaled to ONE fixed quality (avatarQuality), JFIF APP0 and nothing else (no Exif, no comment, no ICC),
 * EOI terminated. Transparent pixels are composited over white first (a desktop choice: a JPEG has no alpha). Deterministic: the
 * same pixels give the same bytes. The Huffman tables are canonical tables this module owns (every DHT is in the stream, so any
 * baseline decoder reads them): DC categories 0..11 at 4 bits, AC (run, size) symbols 0x00, 0xF0 and run 0..15 x size 1..10 at 8 bits,
 * so no code is all ones. No input or output is logged or retained; the caller zeroes its buffers.
 */
export const avatarQuality = 90;
const lumaBase = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const chromaBase = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  ...new Array<number>(32).fill(99)];
const zigzag = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const unzigzag = zigzag.map((_, natural) => zigzag.indexOf(natural));
const scaled =(base: readonly number[]) => base.map((v) => Math.max(1, Math.min(255, Math.floor((v * (200 - 2 * avatarQuality) + 50) / 100))));
const dcSymbols = Array.from({ length: 12 }, (_, i) => i);
const acSymbols = [0x00, 0xf0, ...Array.from({ length: 16 }, (_, r) => Array.from({ length: 10 }, (_, s) => (r << 4) | (s + 1))).flat()];
type Table = Readonly<{ bits: readonly number[]; symbols: readonly number[]; code: ReadonlyMap<number, readonly [number, number]> }>;
/** All symbols at one code length `len` (canonical codes 0, 1, 2 ...): bits[len - 1] = their count. */
function flat(symbols: readonly number[], len: number): Table {
  const bits = new Array<number>(16).fill(0); bits[len - 1] = symbols.length;
  return { bits, symbols, code: new Map(symbols.map((s, i) => [s, [i, len] as const])) };
}
const dcTable = flat(dcSymbols, 4), acTable = flat(acSymbols, 8);
const cosines = Array.from({ length: 8 }, (_, x) => Array.from({ length: 8 }, (_, u) => Math.cos(((2 * x + 1) * u * Math.PI) / 16) * (u === 0 ? Math.SQRT1_2 : 1) / 2));

class Bits {
  private out: number[] = []; private acc = 0; private n = 0;
  put(value: number, len: number) {
    for (let i = len - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((value >> i) & 1);
      if (++this.n === 8) { this.out.push(this.acc); if (this.acc === 0xff) this.out.push(0); this.acc = 0; this.n = 0; }
    }
  }
  finish(): number[] { while (this.n !== 0) this.put(1, 1); return this.out; }
}
const size = (v: number) => { let a = Math.abs(v), s = 0; while (a > 0) { s++; a >>= 1; } return s; };
const extra = (v: number, s: number) => (v >= 0 ? v : v + (1 << s) - 1);

/** The baseline JPEG of `width` x `height` RGBA pixels (alpha composited over white); throws on a size or length that does not fit. */
export function encodeJpeg(width: number, height: number, rgba: Uint8Array): Uint8Array {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 0xffff || height > 0xffff
    || rgba.length !== width * height * 4) throw new Error('jpeg encode refused');
  const lumaQ = scaled(lumaBase), chromaQ = scaled(chromaBase);
  const bits = new Bits(), previous = [0, 0, 0];
  const blocks: Float64Array[] = [new Float64Array(64), new Float64Array(64), new Float64Array(64)];
  const tmp = new Float64Array(64), coef = new Int32Array(64);
  for (let by = 0; by < height; by += 8) for (let bx = 0; bx < width; bx += 8) {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const o = (Math.min(height - 1, by + y) * width + Math.min(width - 1, bx + x)) * 4, a = (rgba[o + 3] as number) / 255;
      const r = (rgba[o] as number) * a + 255 * (1 - a), g = (rgba[o + 1] as number) * a + 255 * (1 - a), b = (rgba[o + 2] as number) * a + 255 * (1 - a), i = y * 8 + x;
      (blocks[0] as Float64Array)[i] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
      (blocks[1] as Float64Array)[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
      (blocks[2] as Float64Array)[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
    }
    for (let c = 0; c < 3; c++) {
      const block = blocks[c] as Float64Array, q = c === 0 ? lumaQ : chromaQ;
      for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let s = 0; for (let x = 0; x < 8; x++) s += (block[y * 8 + x] as number) * (cosines[x]?.[u] as number); tmp[y * 8 + u] = s; }
      for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) {
        let s = 0; for (let y = 0; y < 8; y++) s += (tmp[y * 8 + u] as number) * (cosines[y]?.[v] as number);
        coef[unzigzag[v * 8 + u] as number] = Math.round(s / (q[v * 8 + u] as number));
      }
      const diff = (coef[0] as number) - (previous[c] as number); previous[c] = coef[0] as number;
      const ds = size(diff), dc = dcTable.code.get(ds) as readonly [number, number];
      bits.put(dc[0], dc[1]); if (ds > 0) bits.put(extra(diff, ds), ds);
      let run = 0;
      for (let k = 1; k < 64; k++) {
        const v = coef[k] as number;
        if (v === 0) { run++; continue; }
        for (; run > 15; run -= 16) { const z = acTable.code.get(0xf0) as readonly [number, number]; bits.put(z[0], z[1]); }
        const s = size(v), ac = acTable.code.get((run << 4) | s);
        if (!ac || s > 10) throw new Error('jpeg encode refused');
        bits.put(ac[0], ac[1]); bits.put(extra(v, s), s); run = 0;
      }
      if (run > 0) { const eob = acTable.code.get(0x00) as readonly [number, number]; bits.put(eob[0], eob[1]); }
    }
  }
  const scan = bits.finish();
  const seg = (marker: number, body: readonly number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
  const dqt = (id: number, q: readonly number[]) => seg(0xdb, [id, ...zigzag.map((z) => q[z] as number)]);
  const dht = (cls: number, id: number, t: Table) => seg(0xc4, [(cls << 4) | id, ...t.bits, ...t.symbols]);
  const head = [0xff, 0xd8, ...seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]), ...dqt(0, lumaQ), ...dqt(1, chromaQ),
    ...seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]),
    ...dht(0, 0, dcTable), ...dht(1, 0, acTable), ...dht(0, 1, dcTable), ...dht(1, 1, acTable),
    ...seg(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0])];
  const out = new Uint8Array(head.length + scan.length + 2);
  out.set(head); out.set(scan, head.length); out.set([0xff, 0xd9], head.length + scan.length);
  return out;
}
