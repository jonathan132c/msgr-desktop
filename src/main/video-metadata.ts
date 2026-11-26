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
 * Metadata (`udta` / `meta` / `uuid` at the top level) and, inside the containers, EVERY box not on that container's allowlist
 * (`allowed` below: the boxes playback needs; so `udta` / `meta` / `uuid`, Apple / 3GPP location, author, device, XMP and any
 * box this file does not know) is overwritten IN PLACE as a `free` box of the same size with a zeroed payload, so every chunk
 * offset (`stco` / `co64`) still points at the same sample bytes and the file keeps its length. A track whose handler is not
 * video (`vide`) or sound (`soun`), such as a timed-metadata track (iPhone `mebx` location, GoPro GPS telemetry, timecode, text),
 * has its samples zeroed in the `mdat` (located through its own stsz / stsc / stco or co64 tables; a table it lacks, or a sample
 * outside an `mdat`, refuses the file) and is then overwritten as `free` too; a file left with no video or sound track is
 * `unsupported`. The answer is a NEW buffer; the input is never modified. Nothing here decodes a sample: the isolated story
 * player (story-player.ts, its own sandboxed process) does.
 */
export const videoMaxMs = 600_000;
export const maxBoxes = 100_000;
export const maxDepth = 8;
/** The most samples one dropped track may locate (bounds the zeroing work). */
export const maxTrackSamples = 1_000_000;
export type VideoSanitized = Readonly<{ ok: true; bytes: Uint8Array; durationMs: number }> | Readonly<{ ok: false; reason: 'not-image' | 'unsupported' | 'malformed' }>;

const brands = new Set(['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'qt  ']);
const topLevel = new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide']);
const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf']);
const metadata = new Set(['udta', 'meta', 'uuid']);
/** Each container's kept children; anything else in it is overwritten as `free`. */
const allowed: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  moov: new Set(['mvhd', 'trak']), trak: new Set(['tkhd', 'mdia', 'edts']), mdia: new Set(['mdhd', 'hdlr', 'minf']),
  minf: new Set(['vmhd', 'smhd', 'hdlr', 'dinf', 'stbl']), dinf: new Set(['dref']), edts: new Set(['elst']),
  stbl: new Set(['stsd', 'stts', 'ctts', 'cslg', 'stss', 'stps', 'stsh', 'sdtp', 'stsc', 'stsz', 'stz2', 'stco', 'co64', 'sbgp', 'sgpd', 'subs', 'saiz', 'saio']) });
const playable = new Set(['vide', 'soun']);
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

/** Overwrites every child of one container that is not on its allowlist and descends into its kept containers; returns the kept boxes. */
function strip(b: Uint8Array, box: Box, depth: number, count: { n: number }): Box[] {
  if (depth > maxDepth) throw new Refused('unsupported');
  const keep = allowed[box.type], kept: Box[] = [];
  for (const child of boxes(b, box.at + box.header, box.end, false, count)) {
    if (!keep?.has(child.type)) { neutralize(b, child); continue; }
    if (containers.has(child.type)) strip(b, child, depth + 1, count);
    kept.push(child);
  }
  return kept;
}
/** The kept child of `type` inside `box` (one level), or null. */
const child = (b: Uint8Array, box: Box, type: string, count: { n: number }) => boxes(b, box.at + box.header, box.end, false, count).find((c) => c.type === type) ?? null;
/** A full box's payload start (after its version / flags), checked to hold `need` more bytes. */
function fullPayload(b: Uint8Array, box: Box, need: number): number {
  const p = box.at + box.header + 4;
  if (box.end - p < need) throw new Refused('malformed');
  return p;
}
/** A track's handler type (mdia / hdlr), or a refusal when it has none. */
function handlerOf(b: Uint8Array, trak: Box, count: { n: number }): string {
  const mdia = child(b, trak, 'mdia', count), hdlr = mdia && child(b, mdia, 'hdlr', count);
  if (!hdlr) throw new Refused('malformed');
  return type4(b, fullPayload(b, hdlr, 8) + 4);
}
/**
 * Zeroes a dropped track's samples where its own tables place them (stsz sizes, stsc chunk runs, stco / co64 chunk offsets), each
 * one required to lie inside an `mdat` payload; a table it lacks (or a packed stz2) refuses the file.
 */
function zeroSamples(b: Uint8Array, trak: Box, mdats: readonly Box[], count: { n: number }): void {
  const mdia = child(b, trak, 'mdia', count), minf = mdia && child(b, mdia, 'minf', count), stbl = minf && child(b, minf, 'stbl', count);
  const stsz = stbl && child(b, stbl, 'stsz', count), stsc = stbl && child(b, stbl, 'stsc', count);
  const stco = stbl && child(b, stbl, 'stco', count), co64 = stbl && child(b, stbl, 'co64', count);
  if (!stsz || !stsc || (!stco && !co64)) throw new Refused('unsupported');
  const zp = fullPayload(b, stsz, 8), fixed = u32(b, zp), samples = u32(b, zp + 4);
  if (samples > maxTrackSamples || (fixed === 0 && stsz.end - (zp + 8) < samples * 4)) throw new Refused('unsupported');
  const size = (i: number) => (fixed !== 0 ? fixed : u32(b, zp + 8 + i * 4));
  const offsets = co64 ?? stco as Box, op = fullPayload(b, offsets, 4), chunks = u32(b, op), wide = offsets.type === 'co64';
  if (offsets.end - (op + 4) < chunks * (wide ? 8 : 4)) throw new Refused('malformed');
  const chunkAt = (c: number) => {
    if (!wide) return u32(b, op + 4 + c * 4);
    const high = u32(b, op + 4 + c * 8);
    if (high > 0x1fffff) throw new Refused('malformed');
    return high * 0x1_0000_0000 + u32(b, op + 8 + c * 8);
  };
  const cp = fullPayload(b, stsc, 4), runs = u32(b, cp);
  if (stsc.end - (cp + 4) < runs * 12) throw new Refused('malformed');
  let sample = 0;
  for (let r = 0; r < runs && sample < samples; r++) {
    const first = u32(b, cp + 4 + r * 12), perChunk = u32(b, cp + 8 + r * 12), next = r + 1 < runs ? u32(b, cp + 16 + r * 12) : chunks + 1;
    if (first < 1 || next <= first || next > chunks + 1) throw new Refused('malformed');
    for (let c = first; c < next && sample < samples; c++) {
      let at = chunkAt(c - 1);
      for (let s = 0; s < perChunk && sample < samples; s++, sample++) {
        const end = at + size(sample);
        if (!mdats.some((m) => at >= m.at + m.header && end <= m.end)) throw new Refused('malformed');
        b.fill(0, at, end);
        at = end;
      }
    }
  }
  if (sample !== samples) throw new Refused('malformed');
}

export function sanitizeVideo(input: Uint8Array): VideoSanitized {
  if (input.length < 16 || type4(input, 4) !== 'ftyp') return { ok: false, reason: 'not-image' };
  const b = new Uint8Array(input); // the answer is a copy; the caller's input is never modified
  try {
    const count = { n: 0 }, top = boxes(b, 0, b.length, true, count);
    const ftyp = top[0];
    if (!ftyp || ftyp.end - ftyp.at < 16 ||!brands.has(type4(b, ftyp.at + ftyp.header))) return { ok: false, reason: 'not-image' };
    let moov: Box | null = null;
    const mdats: Box[] = [];
    for (const box of top.slice(1)) {
      if (box.type === 'ftyp') throw new Refused('malformed');
      if (metadata.has(box.type)) { neutralize(b, box); continue; }
      if (!topLevel.has(box.type)) throw new Refused('unsupported');
      if (box.type === 'mdat') mdats.push(box);
      if (box.type === 'moov') { if (moov) throw new Refused('malformed'); moov = box; }
    }
    if (!moov || mdats.length === 0) throw new Refused('malformed');
    const children = strip(b, moov, 1, count);
    const mvhd = children.filter((c) => c.type === 'mvhd'), traks = children.filter((c) => c.type === 'trak');
    if (mvhd.length !== 1 || !mvhd[0] || traks.length === 0) throw new Refused('malformed');
    const durationMs = movieMs(b, mvhd[0]);
    // A track that is neither video nor sound (timed metadata such as location or telemetry) goes: its samples, then its box.
    const dropped = traks.filter((t) => !playable.has(handlerOf(b, t, count)));
    if (dropped.length === traks.length) throw new Refused('unsupported');
    for (const t of dropped) { zeroSamples(b, t, mdats, count); neutralize(b, t); }
    return { ok: true, bytes: b, durationMs };
  } catch (error) {
    b.fill(0);
    if (error instanceof Refused) return { ok: false, reason: error.reason };
    return { ok: false, reason: 'malformed' };
  }
}
