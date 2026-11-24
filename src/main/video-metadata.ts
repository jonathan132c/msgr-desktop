/**
 * Story video sanitizer (MSGR-23.13-DESKTOP; pure, single owner, loaded ONLY by media-worker.ts, imports nothing). A story's
 * decrypted video is an ISO BMFF file (MP4 / QuickTime, ISO/IEC 14496-12). It is walked box by box and refused WHOLE on any
 * structural doubt, never repaired:
 *   - the first box is `ftyp` with a known video major brand (isom / iso2..iso6 / mp41 / mp42 / avc1 / M4V / qt; an image
 *     brand such as HEIF is not a video: `not-image`);
 *   - top level: exactly one `moov`, at least one `mdat`, and only `ftyp` / `moov` / `mdat` / `free` / `skip` / `wide`, plus
 *     metadata boxes; anything else (fragments `moof`, `sidx`, unknown boxes) is `unsupported`;
 *   - every box fits its parent (32-bit size, 64-bit `largesize`, or size 0 = to the end only for the file's last top-level box)
 *     and has a printable four-character type; containers (`moov` / `trak` / `mdia` / `minf` / `stbl` / `edts` / `dinf`) nest at
 *     most maxDepth deep and the file holds at most maxBoxes boxes;
 *   - `moov` holds exactly one `mvhd` (version 0 or 1) with a non-zero timescale and duration, at most videoMaxMs long, and at
 *     least one `trak`.
 * Metadata (`udta` / `meta` / `uuid` at the top level or in any container: Apple / 3GPP location, author, device, XMP) is
 * overwritten IN PLACE as a `free` box of the same size with a zeroed payload, so every chunk offset (`stco` / `co64`) still
 * points at the same sample bytes and the file keeps its length. The answer is a NEW buffer; the input is never modified.
 * Nothing here decodes a sample: the renderer's media element plays the stripped file.
 */
export const videoMaxMs = 600_000;
export const maxBoxes = 100_000;
export const maxDepth = 8;
export type VideoSanitized = Readonly<{ ok: true; bytes: Uint8Array; durationMs: number }> | Readonly<{ ok: false; reason: 'not-image' | 'unsupported' | 'malformed' }>;

const brands = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'qt  ']);
const topLevel = new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide']);
const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf']);
const metadata = new Set(['udta', 'meta', 'uuid']);
type Box = Readonly<{ type: string; at: number; header: number; end: number }>;
class Refused extends Error { constructor(readonly reason: 'unsupported' | 'malformed') { super(reason); } }

const at8 = (b: Uint8Array, at: number) => b[at] ?? 0;
const u32 = (b: Uint8Array, at: number) => ((at8(b, at) << 24) | (at8(b, at + 1) << 16) | (at8(b, at + 2) << 8) | at8(b, at + 3)) >>> 0;
const type4 = (b: Uint8Array, at: number) => String.fromCharCode(at8(b, at), at8(b, at + 1), at8(b, at + 2), at8(b, at + 3));

/** The boxes between `start` and `end`; `last` admits a size-0 box (to the end) as the final one. */
function boxes(b: Uint8Array, start: number, end: number, last: boolean, count: { n: number }): Box[] {
  const out: Box[] = [];
  for (let at = start; at < end;) {
    if (end - at < 8 || ++count.n > maxBoxes) throw new Refused('malformed');
    let size = u32(b, at), header = 8;
    const type = type4(b, at + 4);
    if (!/^[\x20-\x7e]{4}$/.test(type)) throw new Refused('malformed');
    if (size === 1) {
      if (end - at < 16) throw new Refused('malformed');
      const high = u32(b, at + 8);
      if (high > 0x1fffff) throw new Refused('malformed'); // beyond any safe integer offset
      size = high * 0x1_0000_0000 + u32(b, at + 12); header = 16;
    } else if (size === 0) {
      if (!last) throw new Refused('malformed');
      size = end - at;
    }
    if (size < header || size > end - at) throw new Refused('malformed');
    out.push(Object.freeze({ type, at, header, end: at + size }));
    at += size;
  }
  return out;
}

/** Overwrites one box as a `free` box of the same size, its payload zeroed. */
const neutralize = (b: Uint8Array, box: Box) => { b.set([0x66, 0x72, 0x65, 0x65], box.at + 4); b.fill(0, box.at + box.header, box.end); };

/** The movie's duration in whole milliseconds from its `mvhd` payload. */
function movieMs(b: Uint8Array, box: Box): number {
  const p = box.at + box.header, version = at8(b, p);
  if (version !== 0 && version !== 1) throw new Refused('unsupported');
  const need = version === 0 ? 20 : 32;
  if (box.end - p < need) throw new Refused('malformed');
  const timescale = u32(b, p + (version === 0 ? 12 : 20));
  const high = version === 0 ? 0 : u32(b, p + 24), low = u32(b, p + (version === 0 ? 16 : 28));
  if (timescale === 0 || (high === 0 && low === 0)) throw new Refused('malformed');
  if (high > 0x1fffff) throw new Refused('unsupported');
  const ms = Math.round(((high * 0x1_0000_0000 + low) * 1000) / timescale);
  if (ms < 1 || ms > videoMaxMs) throw new Refused('unsupported');
  return ms;
}

/** Strips one container's metadata boxes and descends into its child containers; returns the boxes it holds. */
function strip(b: Uint8Array, box: Box, depth: number, count: { n: number }): Box[] {
  if (depth > maxDepth) throw new Refused('unsupported');
  const children = boxes(b, box.at + box.header, box.end, false, count);
  for (const child of children) {
    if (metadata.has(child.type)) neutralize(b, child);
    else if (containers.has(child.type)) strip(b, child, depth + 1, count);
  }
  return children;
}

export function sanitizeVideo(input: Uint8Array): VideoSanitized {
  if (input.length < 16 || type4(input, 4) !== 'ftyp') return { ok: false, reason: 'not-image' };
  const b = new Uint8Array(input); // the answer is a copy; the caller's input is never modified
  try {
    const count = { n: 0 }, top = boxes(b, 0, b.length, true, count);
    const ftyp = top[0];
    if (!ftyp || ftyp.end - ftyp.at < 16 ||!brands.has(type4(b, ftyp.at + ftyp.header))) return { ok: false, reason: 'not-image' };
    let moov: Box | null = null, mdat = 0;
    for (const box of top.slice(1)) {
      if (box.type === 'ftyp') throw new Refused('malformed');
      if (metadata.has(box.type)) { neutralize(b, box); continue; }
      if (!topLevel.has(box.type)) throw new Refused('unsupported');
      if (box.type === 'mdat') mdat++;
      if (box.type === 'moov') { if (moov) throw new Refused('malformed'); moov = box; }
    }
    if (!moov || mdat === 0) throw new Refused('malformed');
    const children = strip(b, moov, 1, count);
    const mvhd = children.filter((c) => c.type === 'mvhd');
    if (mvhd.length !== 1 || !mvhd[0] || !children.some((c) => c.type === 'trak')) throw new Refused('malformed');
    return { ok: true, bytes: b, durationMs: movieMs(b, mvhd[0]) };
  } catch (error) {
    b.fill(0);
    if (error instanceof Refused) return { ok: false, reason: error.reason };
    return { ok: false, reason: 'malformed' };
  }
}
