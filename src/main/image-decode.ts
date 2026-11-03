import { inflateSync } from 'node:zlib';

/**
 * Thumbnail decoder (MSGR-14.20-DESKTOP). Loaded ONLY by the isolated media worker (media-worker.ts, an Electron
 * utilityProcess), and only ever handed bytes image-metadata.ts already sanitized: the main process and the renderer never
 * decode an image. It turns a baseline/extended-Huffman JPEG (8-bit, 1 or 3 components, any sampling) or a non-interlaced PNG
 * (every colour type, bit depths 1..16) into a box-filtered RGBA thumbnail whose long edge is at most thumbEdge. Anything else
 * (a progressive or arithmetic-coded JPEG, an interlaced PNG, more than maxDecodePixels) yields null: the file is still sent
 * (sanitized), only without a thumbnail. Every read is bounds-checked; a malformed stream throws, which the worker reports as
 * no thumbnail. Pure CPU: no file, network, key or log.
 * MSGR-14.11-DESKTOP: the image viewer's rendition is the same decode box-filtered to a long edge of at most viewEdge
 * (decodeRendition); a picture already within it keeps its own size. The same kinds yield null (no viewer image).
 */
export const thumbEdge = 160;
/** The viewer rendition's long edge (MSGR-14.11-DESKTOP): bounds the RGBA one attachments.image answer carries over IPC. */
export const viewEdge = 1600;
/** The largest picture decoded for a thumbnail (24 MP); bigger ones get none (bounded memory in the worker). */
export const maxDecodePixels = 24_000_000;
export type Thumbnail = Readonly<{ width: number; height: number; rgba: Uint8Array }>;
type Plane = { data: Uint8Array; width: number; height: number; h: number; v: number };

const zigzag = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57,
  50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const cosines = (() => { const t = new Float64Array(64); for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) t[x * 8 + u] = (u === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * u * Math.PI) / 16) / 2; return t; })();
const malformed = () => new Error('image malformed');
type Huffman = { lookup: Map<number, number> };
function huffman(bits: Uint8Array, values: Uint8Array): Huffman {
  const lookup = new Map<number, number>();
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) { for (let i = 0; i < (bits[len - 1] as number); i++) { lookup.set((len << 16) | code, values[k++] as number); code++; } code <<= 1; }
  return { lookup };
}
/** One 8 x 8 inverse DCT of `c` (natural order, dequantized) into `out` at (x0, y0), level-shifted and clamped. */
function idct(c: Float64Array, out: Uint8Array, stride: number, x0: number, y0: number) {
  const tmp = new Float64Array(64);
  let flat = true;
  for (let i = 1; i < 64 && flat; i++) if (c[i] !== 0) flat = false;
  if (flat) { const v = Math.max(0, Math.min(255, Math.round((c[0] as number) / 8 + 128))); for (let y = 0; y < 8; y++) out.fill(v, (y0 + y) * stride + x0, (y0 + y) * stride + x0 + 8); return; }
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { let s = 0; for (let u = 0; u < 8; u++) s += (cosines[x * 8 + u] as number) * (c[y * 8 + u] as number); tmp[y * 8 + x] = s; }
  for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
    let s = 0; for (let v = 0; v < 8; v++) s += (cosines[y * 8 + v] as number) * (tmp[v * 8 + x] as number);
    out[(y0 + y) * stride + x0 + x] = Math.max(0, Math.min(255, Math.round(s + 128)));
  }
}

/** The JPEG's planes (full block-padded size per component) or null when this build does not decode its kind. */
function decodeJpeg(b: Uint8Array): { planes: Plane[]; width: number; height: number; adobe: number } | null {
  const qt: (Uint16Array | undefined)[] = [], dc: (Huffman | undefined)[] = [], ac: (Huffman | undefined)[] = [];
  let width = 0, height = 0, restart = 0, adobe = -1, planes: Plane[] = [], comps: Component[] = [];
  let at = 2;
  const u16 = (p: number) => { if (p + 2 > b.length) throw malformed(); return ((b[p] as number) << 8) | (b[p + 1] as number); };
  for (;;) {
    while (b[at] === 0xff) at++;
    const marker = b[at++];
    if (marker === undefined || marker === 0xd9) return planes.length ? { planes, width, height, adobe } : null;
    const len = u16(at), end = at + len;
    if (end > b.length) throw malformed();
    if (marker === 0xdb) for (let p = at + 2; p < end;) { const pq = (b[p] as number) >> 4, tq = (b[p] as number) & 15, t = new Uint16Array(64); p++;
      for (let i = 0; i < 64; i++) { t[zigzag[i] as number] = pq ? u16(p + 2 * i) : (b[p + i] as number); } p += pq ? 128 : 64; qt[tq] = t; }
    else if (marker === 0xc4) for (let p = at + 2; p < end;) { const tc = (b[p] as number) >> 4, th = (b[p] as number) & 15, bits = b.subarray(p + 1, p + 17);
      const n = bits.reduce((s, v) => s + v, 0); const table = huffman(bits, b.subarray(p + 17, p + 17 + n)); (tc ? ac : dc)[th] = table; p += 17 + n; }
    else if (marker === 0xdd) restart = u16(at + 2);
    else if (marker === 0xee && len >= 14) adobe = b[at + 13] as number;
    else if (marker === 0xc0 || marker === 0xc1) {
      if (b[at + 2] !== 8) return null;
      height = u16(at + 3); width = u16(at + 5);
      if (width * height > maxDecodePixels) return null;
      const n = b[at + 7] as number; comps = [];
      for (let i = 0; i < n; i++) { const p = at + 8 + 3 * i; comps.push({ id: b[p] as number, h: (b[p + 1] as number) >> 4, v: (b[p + 1] as number) & 15, tq: b[p + 2] as number }); }
      if ((n !== 1 && n !== 3) || comps.some((c) => c.h < 1 || c.h > 4 || c.v < 1 || c.v > 4)) return null;
    } else if (sofOther(marker)) return null;
    else if (marker === 0xda) {
      if (!comps.length) throw malformed();
      // One set of planes for the whole picture: a non-interleaved file fills one component per scan.
      if (!planes.length) planes = allocate(comps, width, height);
      at = scan(b, end, comps, planes, qt, dc, ac, restart, width, height, b.subarray(at + 2, end)); continue;
    }
    at = end;
  }
}
const sofOther = (m: number) => m >= 0xc2 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
type Component = { id: number; h: number; v: number; tq: number };
function allocate(comps: readonly Component[], width: number, height: number): Plane[] {
  const hmax = Math.max(...comps.map((c) => c.h)), vmax = Math.max(...comps.map((c) => c.v));
  const mcuX = Math.ceil(width / (8 * hmax)), mcuY = Math.ceil(height / (8 * vmax));
  return comps.map((c) => ({ width: mcuX * c.h * 8, height: mcuY * c.v * 8, h: c.h, v: c.v, data: new Uint8Array(mcuX * c.h * 8 * mcuY * c.v * 8) }));
}
/** One scan's entropy-coded data into `planes`; the offset of the marker that ends it. */
function scan(b: Uint8Array, start: number, comps: readonly Component[], planes: readonly Plane[], qt: readonly (Uint16Array | undefined)[],
  dcT: readonly (Huffman | undefined)[], acT: readonly (Huffman | undefined)[], restart: number, width: number, height: number, header: Uint8Array): number {
  const hmax = Math.max(...comps.map((c) => c.h)), vmax = Math.max(...comps.map((c) => c.v));
  const mcuX = Math.ceil(width / (8 * hmax)), mcuY = Math.ceil(height / (8 * vmax));
  const ns = header[0] as number;
  const sel = Array.from({ length: ns }, (_, i) => ({ index: comps.findIndex((c) => c.id === header[1 + 2 * i]), td: (header[2 + 2 * i] as number) >> 4, ta: (header[2 + 2 * i] as number) & 15 }));
  if (sel.some((s) => s.index < 0)) throw malformed();
  let p = start, buf = 0, nbits = 0;
  const bit = () => {
    if (nbits === 0) {
      if (p >= b.length) throw malformed();
      let byte = b[p++] as number;
      if (byte === 0xff) { const next = b[p]; if (next === 0x00) p++; else { byte = 0; p--; } } // a marker: feed zeros, stay before it
      buf = byte; nbits = 8;
    }
    nbits--; return (buf >> nbits) & 1;
  };
  const receive = (n: number) => { let v = 0; for (let i = 0; i < n; i++) v = (v << 1) | bit(); return v; };
  const extend = (v: number, n: number) => (n === 0 ? 0 : v < 1 << (n - 1) ? v - (1 << n) + 1 : v);
  const decode = (t: Huffman | undefined) => { if (!t) throw malformed(); let code = 0; for (let len = 1; len <= 16; len++) { code = (code << 1) | bit(); const v = t.lookup.get((len << 16) | code); if (v !== undefined) return v; } throw malformed(); };
  const pred = new Array<number>(comps.length).fill(0), coef = new Float64Array(64);
  const block = (s: { index: number; td: number; ta: number }, bx: number, by: number) => {
    const c = comps[s.index] as { tq: number }, q = qt[c.tq], plane = planes[s.index] as Plane;
    if (!q) throw malformed();
    coef.fill(0);
    const t = decode(dcT[s.td]); pred[s.index] = (pred[s.index] as number) + extend(receive(t), t); coef[0] = (pred[s.index] as number) * (q[0] as number);
    for (let k = 1; k < 64;) {
      const rs = decode(acT[s.ta]), r = rs >> 4, size = rs & 15;
      if (size === 0) { if (r === 15) { k += 16; continue; } break; }
      k += r; if (k > 63) throw malformed();
      const z = zigzag[k] as number; coef[z] = extend(receive(size), size) * (q[z] as number); k++;
    }
    if (bx * 8 < plane.width && by * 8 < plane.height) idct(coef, plane.data, plane.width, bx * 8, by * 8);
  };
  const single = ns === 1, only = sel[0] as { index: number; td: number; ta: number };
  const units = single ? Math.ceil((Math.ceil(width * (comps[only.index] as { h: number }).h / hmax) ) / 8) * Math.ceil(Math.ceil(height * (comps[only.index] as { v: number }).v / vmax) / 8) : mcuX * mcuY;
  const perRow = single ? Math.ceil(Math.ceil(width * (comps[only.index] as { h: number }).h / hmax) / 8) : mcuX;
  for (let n = 0; n < units; n++) {
    if (restart > 0 && n > 0 && n % restart === 0) {
      nbits = 0; pred.fill(0);
      while (p + 1 < b.length && !(b[p] === 0xff && (b[p + 1] as number) >= 0xd0 && (b[p + 1] as number) <= 0xd7)) p++;
      p += 2;
    }
    const mx = n % perRow, my = Math.floor(n / perRow);
    if (single) block(only, mx, my);
    else for (const s of sel) { const c = comps[s.index] as { h: number; v: number }; for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) block(s, mx * c.h + h, my * c.v + v); }
  }
  while (p + 1 < b.length && !(b[p] === 0xff && b[p + 1] !== 0x00 && !((b[p + 1] as number) >= 0xd0 && (b[p + 1] as number) <= 0xd7))) p++;
  return p;
}

/** A non-interlaced PNG as RGBA (16-bit samples keep their high byte), or null for an interlaced one. */
function decodePng(b: Uint8Array): { width: number; height: number; rgba: Uint8Array } | null {
  const u32 = (p: number) => (((b[p] as number) << 24) >>> 0) + ((b[p + 1] as number) << 16) + ((b[p + 2] as number) << 8) + (b[p + 3] as number);
  const width = u32(16), height = u32(20), depth = b[24] as number, type = b[25] as number, interlace = b[28] as number;
  if (interlace !== 0 || width * height > maxDecodePixels) return null;
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (channels === undefined || ![1, 2, 4, 8, 16].includes(depth)) throw malformed();
  let palette: Uint8Array | null = null, trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 12 <= b.length;) {
    const len = u32(at), type4 = String.fromCharCode(...b.subarray(at + 4, at + 8)), data = b.subarray(at + 8, at + 8 + len);
    if (type4 === 'PLTE') palette = data; else if (type4 === 'tRNS') trns = data; else if (type4 === 'IDAT') idat.push(data);
    at += 12 + len;
  }
  const bpp = Math.max(1, (channels * depth) / 8), stride = Math.ceil((width * channels * depth) / 8), expected = height * (1 + stride);
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: expected });
  if (raw.length !== expected) throw malformed();
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (1 + stride)] as number, src = y * (1 + stride) + 1, out = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i] as number, a = i >= bpp ? (rows[out + i - bpp] as number) : 0, up = y > 0 ? (rows[out - stride + i] as number) : 0;
      const c = y > 0 && i >= bpp ? (rows[out - stride + i - bpp] as number) : 0;
      let v: number;
      if (filter === 0) v = x; else if (filter === 1) v = x + a; else if (filter === 2) v = x + up; else if (filter === 3) v = x + ((a + up) >> 1);
      else if (filter === 4) { const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c); } else throw malformed();
      rows[out + i] = v & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4), max = (1 << Math.min(depth, 8)) - 1;
  const sample = (y: number, i: number) => { // the i-th sample of row y, scaled to 0..255
    if (depth === 16) return rows[y * stride + 2 * i] as number;
    if (depth === 8) return rows[y * stride + i] as number;
    const bitAt = i * depth, byte = rows[y * stride + (bitAt >> 3)] as number, v = (byte >> (8 - depth - (bitAt & 7))) & max;
    return type === 3 ? v : Math.round((v * 255) / max);
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = (y * width + x) * 4;
    if (type === 3) { const i = sample(y, x); if (!palette || 3 * i + 2 >= palette.length) throw malformed(); rgba.set(palette.subarray(3 * i, 3 * i + 3), o); rgba[o + 3] = trns && i < trns.length ? trns[i] as number : 255; continue; }
    const s = (k: number) => sample(y, x * channels + k);
    if (channels === 1 || channels === 2) { const g = s(0); rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = channels === 2 ? s(1) : 255; }
    else { rgba[o] = s(0); rgba[o + 1] = s(1); rgba[o + 2] = s(2); rgba[o + 3] = channels === 4 ? s(3) : 255; }
  }
  return { width, height, rgba };
}

/** Box-filters `pixel(x, y)` (RGBA of the full picture) into an image whose long edge is at most `edge`. */
function box(width: number, height: number, edge: number, pixel: (x: number, y: number, out: number[]) => void): Thumbnail {
  const scale = Math.min(1, edge / Math.max(width, height));
  const tw = Math.max(1, Math.round(width * scale)), th = Math.max(1, Math.round(height * scale)), rgba = new Uint8Array(tw * th * 4), px = [0, 0, 0, 0];
  for (let ty = 0; ty < th; ty++) for (let tx = 0; tx < tw; tx++) {
    const x0 = Math.floor((tx * width) / tw), x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * width) / tw));
    const y0 = Math.floor((ty * height) / th), y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * height) / th));
    const sum = [0, 0, 0, 0];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { pixel(x, y, px); for (let k = 0; k < 4; k++) sum[k] = (sum[k] as number) + (px[k] as number); }
    const n = (x1 - x0) * (y1 - y0);
    for (let k = 0; k < 4; k++) rgba[(ty * tw + tx) * 4 + k] = Math.round((sum[k] as number) / n);
  }
  return { width: tw, height: th, rgba };
}
const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
/** The thumbnail of sanitized `bytes`, or null when this build does not decode that kind of image. Throws on a malformed stream. */
export function decodeThumbnail(format: 'jpeg' | 'png', bytes: Uint8Array): Thumbnail | null { return decodeRendition(format, bytes, thumbEdge); }
/** Sanitized `bytes` decoded and box-filtered to a long edge of at most `edge` (thumbEdge or viewEdge); null / throws as decodeThumbnail. */
export function decodeRendition(format: 'jpeg' | 'png', bytes: Uint8Array, edge: number): Thumbnail | null {
  if (format === 'png') { const img = decodePng(bytes); if (!img) return null;
    return box(img.width, img.height, edge, (x, y, out) => { const o = (y * img.width + x) * 4; for (let k = 0; k < 4; k++) out[k] = img.rgba[o + k] as number; }); }
  const img = decodeJpeg(bytes);
  if (!img) return null;
  const hmax = Math.max(...img.planes.map((p) => p.h)), vmax = Math.max(...img.planes.map((p) => p.v));
  const at = (p: Plane, x: number, y: number) => p.data[Math.floor((y * p.v) / vmax) * p.width + Math.floor((x * p.h) / hmax)] as number;
  const [yp, cbp, crp] = img.planes as [Plane, Plane | undefined, Plane | undefined];
  // Three components are YCbCr (JFIF), unless an Adobe segment says transform 0 (stored as RGB).
  return box(img.width, img.height, edge, (x, y, out) => {
    const l = at(yp, x, y);
    if (!cbp || !crp) { out[0] = l; out[1] = l; out[2] = l; out[3] = 255; return; }
    const cb = at(cbp, x, y), cr = at(crp, x, y);
    if (img.adobe === 0) { out[0] = l; out[1] = cb; out[2] = cr; out[3] = 255; return; }
    out[0] = clamp(l + 1.402 * (cr - 128)); out[1] = clamp(l - 0.344136 * (cb - 128) - 0.714136 * (cr - 128)); out[2] = clamp(l + 1.772 * (cb - 128)); out[3] = 255;
  });
}
