/**
 * GIF sanitizer and frame decoder (MSGR-14.12-DESKTOP; pure, single owner). Loaded ONLY by the isolated media worker
 * (media-worker.ts, an Electron utilityProcess): the main process never parses or decodes image bytes. Like image-metadata.ts
 * it rewrites the file at the container level and refuses the whole file on any structural doubt, so a GIF it cannot fully
 * account for is never sent:
 *   - kept byte for byte: the header (GIF87a / GIF89a), the logical screen descriptor and its global colour table, every
 *     image descriptor and local colour table, and the Graphic Control Extension right before it (delay, disposal,
 *     transparency); LZW code bits through EOI are kept; the NETSCAPE2.0 / ANIMEXTS1.0 looping block is re-written
 *     canonically (its loop count only);
 *   - dropped: Comment Extensions, Plain Text Extensions (with the Graphic Control Extension that belonged to them), every
 *     other Application Extension (XMP "XMP DataXMP", ICC profiles, vendor blocks) and unknown extensions, and every byte
 *     after the trailer; image-data bytes after LZW EOI are dropped, unused high bits in its final byte zeroed, and the
 *     retained sub-block prefix terminated with one zero (the complete original chain is still structurally validated);
 *   - refused `malformed`: a bad signature, a truncated file or sub-block chain, no trailer, no image, a frame outside the
 *     logical screen, a frame with no colour table, an LZW minimum code size outside 2..8, or LZW data that does not decode to
 *     exactly the frame's pixels (an invalid code, too few or too many pixels);
 *   - refused `unsupported` (well formed, past this build's bounds): a logical screen edge past gifMaxEdge, more than
 *     gifMaxFrames frames, or more than gifMaxWork composited pixels (frames x screen area), so the worker's time and memory
 *     stay bounded.
 * Frames are composited as browsers do (disposal 0/1 keep, 2 restore to transparent, 3 restore to previous; interlaced rows
 * reordered; a transparent index skipped) and box-filtered. Delays below minDelayMs play at slowDelayMs (the browsers'
 * convention for 0 / 10 ms frames). Nothing here logs or touches a file, key or network.
 */
export const gifMaxEdge = 4096;
export const gifMaxFrames = 500;
export const gifMaxWork = 1 << 27;
/** The inline player's long edge (the thumbnail's, so a playing GIF never changes its bubble's size). */
export const animEdge = 160;
/** The most RGBA one frames answer carries (all frames together); more frames are scaled down further to fit. */
export const animBudget = 16 * 1_048_576;
export const minDelayMs = 20, slowDelayMs = 100, maxDelayMs = 655_350;
/** Plays a finite NETSCAPE loop count n means (n + 1, capped); 0 = forever, 1 = no looping block (played once). */
export const maxPlays = 65_536;

export type GifSanitized = Readonly<{ ok: true; format: 'gif'; bytes: Uint8Array; width: number; height: number; frames: number }>
  | Readonly<{ ok: false; reason: 'malformed' | 'unsupported' }>;
export type GifImage = Readonly<{ width: number; height: number; rgba: Uint8Array }>;
/** Every frame at one size, concatenated in `rgba` (width x height x 4 bytes each), with its own delay. */
export type GifFrames = Readonly<{ width: number; height: number; plays: number; delays: readonly number[]; rgba: Uint8Array }>;
type Frame = { x: number; y: number; w: number; h: number; interlaced: boolean; palette: Uint8Array; transparent: number; disposal: number; delayMs: number; min: number; data: Uint8Array };
type Parsed = { width: number; height: number; frames: Frame[]; loops: number | null; bytes: Uint8Array };

class Refused extends Error { constructor(readonly reason: 'malformed' | 'unsupported') { super('gif refused'); } }
const malformed = () => new Refused('malformed');
const u16 = (b: Uint8Array, at: number) => (b[at] as number) | ((b[at + 1] as number) << 8);
const ascii = (b: Uint8Array) => String.fromCharCode(...b);
/** True for a GIF87a / GIF89a signature. */
export const isGif = (b: Uint8Array) => b.length >= 6 && ascii(b.subarray(0, 4)) === 'GIF8' && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61;
function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/** A sub-block chain at `at`: its data blocks and the index after its zero terminator. */
function subBlocks(b: Uint8Array, at: number): { parts: Uint8Array[]; end: number } {
  const parts: Uint8Array[] = [];
  for (;;) {
    if (at >= b.length) throw malformed();
    const n = b[at] as number;
    if (n === 0) return { parts, end: at + 1 };
    if (at + 1 + n > b.length) throw malformed();
    parts.push(b.subarray(at + 1, at + 1 + n)); at += 1 + n;
  }
}
const delayOf = (cs: number) => (cs * 10 < minDelayMs ? slowDelayMs : cs * 10);
const netscape = (loops: number) => Uint8Array.of(0x21, 0xff, 0x0b, ...Array.from('NETSCAPE2.0', (c) => c.charCodeAt(0)), 0x03, 0x01, loops & 0xff, loops >> 8, 0x00);

/**
 * LZW-decodes one frame's data into exactly out.length colour indices; throws `malformed` on an invalid code or a pixel
 * count that is not exactly the frame's. Returns the consumed bit boundary through EOI so parse() can exclude unexamined
 * data from its output; null if EOI is missing (the existing tolerance, only once every pixel arrived, keeps that data).
 */
function lzw(data: Uint8Array, min: number, out: Uint8Array): number | null {
  const clear = 1 << min, eoi = clear + 1;
  const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), length = new Uint16Array(4096);
  for (let i = 0; i < clear; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; length[i] = 1; }
  let size = min + 1, next = eoi + 1, prev = -1, pos = 0, acc = 0, bits = 0, i = 0;
  for (;;) {
    while (bits < size) {
      if (i >= data.length) { if (pos === out.length) return null; throw malformed(); }
      acc |= (data[i++] as number) << bits; bits += 8;
    }
    const code = acc & ((1 << size) - 1);
    acc >>>= size; bits -= size;
    if (code === clear) { size = min + 1; next = eoi + 1; prev = -1; continue; }
    if (code === eoi) { if (pos !== out.length) throw malformed(); return i * 8 - bits; }
    if (prev === -1) { if (code >= clear) throw malformed(); }
    else {
      if (code > next || (code === next && next >= 4096)) throw malformed();
      if (next < 4096) {
        prefix[next] = prev; suffix[next] = code < next ? first[code] as number : first[prev] as number;
        first[next] = first[prev] as number; length[next] = (length[prev] as number) + 1; next++;
        if (next === 1 << size && size < 12) size++;
      }
    }
    const len = length[code] as number;
    if (pos + len > out.length) throw malformed();
    for (let k = pos + len - 1, c = code; k >= pos; k--) { out[k] = suffix[c] as number; c = prefix[c] as number; }
    pos += len; prev = code;
  }
}

/** The whole file walked once: the sanitized bytes, the screen, every frame (validated: its LZW decodes) and the loop count. */
function parse(b: Uint8Array): Parsed {
  if (!isGif(b) || b.length < 13) throw malformed();
  const width = u16(b, 6), height = u16(b, 8), packed = b[10] as number;
  if (width === 0 || height === 0) throw malformed();
  if (width > gifMaxEdge || height > gifMaxEdge) throw new Refused('unsupported');
  let at = 13, global: Uint8Array | null = null;
  if (packed & 0x80) { const n = 3 * (2 << (packed & 7)); if (at + n > b.length) throw malformed(); global = b.subarray(at, at + n); at += n; }
  const out: Uint8Array[] = [b.subarray(0, at)], frames: Frame[] = [];
  const none = { gce: null as Uint8Array | null, disposal: 0, delayMs: slowDelayMs, transparent: -1 };
  let loops: number | null = null, control = { ...none };
  for (;;) {
    if (at >= b.length) throw malformed();
    const kind = b[at] as number;
    if (kind === 0x3b) { out.push(Uint8Array.of(0x3b)); break; }
    if (kind === 0x21) {
      if (at + 2 > b.length) throw malformed();
      const label = b[at + 1] as number, s = subBlocks(b, at + 2);
      if (label === 0xf9) {
        const p = s.parts[0];
        if (s.parts.length !== 1 || !p || p.length !== 4) throw malformed();
        control = { gce: b.subarray(at, s.end), disposal: ((p[0] as number) >> 2) & 7, delayMs: delayOf(u16(p, 1)), transparent: (p[0] as number) & 1 ? p[3] as number : -1 };
      } else if (label === 0xff) {
        const id = s.parts[0], data = s.parts[1];
        if (id && id.length === 11 && (ascii(id) === 'NETSCAPE2.0' || ascii(id) === 'ANIMEXTS1.0') && data && data.length === 3 && data[0] === 1 && loops === null) {
          loops = u16(data, 1); out.push(netscape(loops));
        }
      } else if (label === 0x01) control = { ...none };
      at = s.end; continue;
    }
    if (kind !== 0x2c) throw malformed();
    if (at + 10 > b.length) throw malformed();
    const x = u16(b, at + 1), y = u16(b, at + 3), w = u16(b, at + 5), h = u16(b, at + 7), p = b[at + 9] as number;
    if (w === 0 || h === 0 || x + w > width || y + h > height) throw malformed();
    let end = at + 10, palette = global;
    if (p & 0x80) { const n = 3 * (2 << (p & 7)); if (end + n > b.length) throw malformed(); palette = b.subarray(end, end + n); end += n; }
    if (!palette || end >= b.length) throw malformed();
    const min = b[end] as number;
    if (min < 2 || min > 8) throw malformed();
    if (frames.length >= gifMaxFrames || (frames.length + 1) * width * height > gifMaxWork) throw new Refused('unsupported');
    const s = subBlocks(b, end + 1), original = concat(s.parts);
    const eoi = lzw(original, min, new Uint8Array(w * h));
    const data = eoi === null ? original : original.slice(0, Math.ceil(eoi / 8));
    if (eoi !== null && eoi % 8 !== 0) data[data.length - 1] = (data[data.length - 1] as number) & ((1 << (eoi % 8)) - 1);
    frames.push({ x, y, w, h, interlaced: (p & 0x40) !== 0, palette, transparent: control.transparent, disposal: control.disposal, delayMs: control.delayMs, min, data });
    if (control.gce) out.push(control.gce);
    out.push(b.subarray(at, end + 1)); // descriptor, local table and minimum code size, unchanged
    // Preserve the original segmentation through the retained prefix; never copy a later byte or sub-block after EOI.
    let used = 0;
    for (const part of s.parts) {
      const n = Math.min(part.length, data.length - used);
      if (n === 0) break;
      out.push(Uint8Array.of(n), data.subarray(used, used + n)); used += n;
    }
    out.push(Uint8Array.of(0));
    control = { ...none }; at = s.end;
  }
  if (frames.length === 0) throw malformed();
  return { width, height, frames, loops, bytes: concat(out) };
}

/** The decoded row order of an interlaced frame (passes 0/8, 4/8, 2/4, 1/2). */
function interlaceRows(h: number): number[] {
  const rows: number[] = [];
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]] as const) for (let y = start; y < h; y += step) rows.push(y);
  return rows;
}
/** Composites frames onto the logical screen in order, handing each finished canvas to `each`; stops once `each` says false. */
function composite(g: Parsed, each: (canvas: Uint8Array) => boolean) {
  const W = g.width, canvas = new Uint8Array(W * g.height * 4);
  let previous: Frame | null = null, saved: Uint8Array | null = null;
  for (const f of g.frames) {
    if (previous?.disposal === 2) for (let r = 0; r < previous.h; r++) canvas.fill(0, ((previous.y + r) * W + previous.x) * 4, ((previous.y + r) * W + previous.x + previous.w) * 4);
    else if (previous?.disposal === 3 && saved) canvas.set(saved);
    saved = f.disposal === 3 ? canvas.slice() : null;
    const idx = new Uint8Array(f.w * f.h), rows = f.interlaced ? interlaceRows(f.h) : null;
    lzw(f.data, f.min, idx);
    for (let r = 0; r < f.h; r++) {
      const row = f.y + (rows ? rows[r] as number : r);
      for (let c = 0; c < f.w; c++) {
        const i = idx[r * f.w + c] as number;
        if (i === f.transparent) continue;
        const o = (row * W + f.x + c) * 4, pi = i * 3;
        if (pi + 2 < f.palette.length) { canvas[o] = f.palette[pi] as number; canvas[o + 1] = f.palette[pi + 1] as number; canvas[o + 2] = f.palette[pi + 2] as number; }
        else { canvas[o] = 0; canvas[o + 1] = 0; canvas[o + 2] = 0; }
        canvas[o + 3] = 255;
      }
    }
    if (!each(canvas)) return;
    previous = f;
  }
}
/** Box-filters a W x H RGBA canvas to tw x th into `out` at `at`. */
function box(src: Uint8Array, W: number, H: number, tw: number, th: number, out: Uint8Array, at: number) {
  for (let ty = 0; ty < th; ty++) {
    const y0 = Math.floor((ty * H) / th), y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * H) / th));
    for (let tx = 0; tx < tw; tx++) {
      const x0 = Math.floor((tx * W) / tw), x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * W) / tw));
      let r = 0, g = 0, b = 0, a = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = (y * W + x) * 4; r += src[o] as number; g += src[o + 1] as number; b += src[o + 2] as number; a += src[o + 3] as number; }
      const n = (x1 - x0) * (y1 - y0), o = at + (ty * tw + tx) * 4;
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n); out[o + 3] = Math.round(a / n);
    }
  }
}
const fit = (W: number, H: number, edge: number) => { const s = Math.min(1, edge / Math.max(W, H)); return [Math.max(1, Math.round(W * s)), Math.max(1, Math.round(H * s))] as const; };

/** The sanitized copy of a GIF (a new buffer; the input is not changed), or why it was refused. */
export function sanitizeGif(bytes: Uint8Array): GifSanitized {
  try {
    const g = parse(bytes);
    return { ok: true, format: 'gif', bytes: g.bytes, width: g.width, height: g.height, frames: g.frames.length };
  } catch (error) { return { ok: false, reason: error instanceof Refused ? error.reason : 'malformed' }; }
}
/** The FIRST frame of sanitized `bytes`, box-filtered to a long edge of at most `edge` (thumbnail / viewer). Throws when malformed. */
export function gifRendition(bytes: Uint8Array, edge: number): GifImage {
  const g = parse(bytes), [tw, th] = fit(g.width, g.height, edge), rgba = new Uint8Array(tw * th * 4);
  composite(g, (canvas) => { box(canvas, g.width, g.height, tw, th, rgba, 0); return false; });
  return { width: tw, height: th, rgba };
}
/**
 * Every frame of sanitized `bytes` at one size: a long edge of at most `edge`, scaled down further until all frames fit in
 * `budget` bytes of RGBA. Throws when malformed.
 */
export function gifFrames(bytes: Uint8Array, edge = animEdge, budget = animBudget): GifFrames {
  const g = parse(bytes), n = g.frames.length;
  let [tw, th] = fit(g.width, g.height, edge);
  if (tw * th * 4 * n > budget) {
    const s = Math.sqrt(budget / (4 * n * g.width * g.height));
    tw = Math.max(1, Math.floor(g.width * s)); th = Math.max(1, Math.floor(g.height * s));
    if (tw * th * 4 * n > budget) tw = Math.max(1, Math.floor(budget / (4 * n * th)));
  }
  const rgba = new Uint8Array(tw * th * 4 * n);
  let k = 0;
  composite(g, (canvas) => { box(canvas, g.width, g.height, tw, th, rgba, k * tw * th * 4); k++; return true; });
  const plays = g.loops === null ? 1 : g.loops === 0 ? 0 : Math.min(maxPlays, g.loops + 1);
  return { width: tw, height: th, plays, delays: g.frames.map((f) => f.delayMs), rgba };
}
