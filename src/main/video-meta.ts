/**
 * The duration probe of a picked story video (MSGR-23.21-DESKTOP): pure, imports nothing, loaded ONLY by media-worker.ts (the
 * isolated media decoder; test/media-protection.test.mjs pins it), so the main process, which holds the device store and every key,
 * never parses a container a stranger-grade file might break. It reads the CONTAINER'S METADATA only: no frame is decoded, no byte
 * is returned, and the answer is four numbers and a MIME word.
 *
 * Accepted: a non-fragmented ISO base media file (MP4 / M4V / QuickTime MOV). A bounded top-level box walk (at most maxBoxes boxes
 * visited in all, containers at most maxDepth deep): `ftyp` first with no HEIF / AVIF / JPEG XL brand (major or compatible) and a
 * known video brand; exactly ONE `moov` holding an `mvhd` (version 0 or 1, timescale > 0) and every `trak`'s `tkhd`, `mdhd`,
 * `hdlr` and `stts`. The duration is the LONGEST any of them claims, so a header that lies low cannot hide a long video:
 *   durationMs = ceil(max(mvhd, every mdhd, every track's sum of stts count * delta) * 1000 / timescale)
 * (each over its own timescale). width / height are the first video track's `tkhd` 16.16 values (integer part).
 * Refused whole, never partly read: `unsupported` = a fragmented file (`mvex` or a top-level `moof`), another container (WebM,
 * MKV, AVI, anything without an ISO `ftyp`), a HEIF-family brand, a file with no video track; `malformed` = structurally doubtful
 * (a truncated, overlapping or oversized box, a second `moov`, an `stts` whose entries do not fit its box, a zero timescale, a zero
 * or all-ones (indeterminate) duration, trailing bytes too short for a box). A size-0 box ("to the end of the file") is the last box.
 * Named gaps: edit lists (`elst`) are ignored, and the limit is a UX rule, not a security one: receivers apply their own checks.
 */
export type VideoContentType = 'video/mp4' | 'video/quicktime';
export type VideoMeta = Readonly<{ durationMs: number; width: number; height: number; contentType: VideoContentType }>;
export type VideoProbe = Readonly<{ ok: true; meta: VideoMeta }> | Readonly<{ ok: false; reason: 'unsupported' | 'malformed' }>;
/** Boxes visited in all, the deepest container (moov > trak > mdia > minf > stbl > stts is depth 5) and the tracks read. */
export const maxBoxes = 4096, maxDepth = 8, maxTracks = 64;

const heifBrands = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis', 'heif', 'mif2', 'avio', 'jxl '];
const videoBrands = ['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP', 'qt  ', 'mmp4', '3gp4', '3gp5', '3gp6', '3g2a'];

class Refusal extends Error { constructor(readonly reason: 'unsupported' | 'malformed') { super(reason); } }
const malformed = () => new Refusal('malformed'), unsupported = () => new Refusal('unsupported');
type Box = Readonly<{ type: string; payload: number; end: number }>;
const max = (a: bigint, b: bigint) => (a > b ? a : b);

export function probeVideo(input: Uint8Array): VideoProbe {
  try { return { ok: true, meta: read(input) }; } catch (error) {
    return { ok: false, reason: error instanceof Refusal ? error.reason : 'malformed' };
  }
}

function read(b: Uint8Array): VideoMeta {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let visited = 0;
  const u32 = (at: number, end: number) => { if (at + 4 > end) throw malformed(); return view.getUint32(at); };
  const u64 = (at: number, end: number) => { if (at + 8 > end) throw malformed(); return view.getBigUint64(at); };
  const four = (at: number) => String.fromCharCode(b[at] as number, b[at + 1] as number, b[at + 2] as number, b[at + 3] as number);
  /** The boxes of [from, to): each header and its whole extent must lie inside, so none overlaps or runs past its parent. */
  function* boxes(from: number, to: number, depth: number): Generator<Box> {
    if (depth > maxDepth) throw malformed();
    for (let at = from; at < to;) {
      if (++visited > maxBoxes || at + 8 > to) throw malformed();
      let size = BigInt(view.getUint32(at)), headerBytes = 8;
      const type = four(at + 4);
      if (size === 1n) { size = u64(at + 8, to); headerBytes = 16; } else if (size === 0n) size = BigInt(to - at);
      if (size < BigInt(headerBytes) || size > BigInt(to - at)) throw malformed();
      yield { type, payload: at + headerBytes, end: at + Number(size) };
      at += Number(size);
    }
  }
  /** `units` over `scale` as whole milliseconds, rounded up. */
  const toMs = (units: bigint, scale: number) => (units * 1000n + BigInt(scale) - 1n) / BigInt(scale);
  /** A header's duration: a zero timescale and the all-ones (indeterminate) duration are malformed, every other value is counted. */
  const claimed = (units: bigint, scale: number, ones: bigint) => { if (scale === 0 || units === ones) throw malformed(); return toMs(units, scale); };
  const version = (box: Box) => { if (box.end - box.payload < 4) throw malformed(); return b[box.payload] as number; };
  /** An mvhd / mdhd: its timescale and duration in ms (version 0 has 32-bit creation / modification / duration, version 1 64-bit). */
  const header = (box: Box) => {
    const v1 = version(box) === 1, scaleAt = box.payload + (v1 ? 20 : 12), scale = u32(scaleAt, box.end);
    const units = v1 ? u64(scaleAt + 4, box.end) : BigInt(u32(scaleAt + 4, box.end));
    return { scale, ms: claimed(units, scale, v1 ? 0xffffffffffffffffn : 0xffffffffn) };
  };
  function track(trak: Box): { ms: bigint; video: boolean; width: number; height: number } {
    let tkhd: Box | null = null, mdhd: Box | null = null, stts: Box | null = null, handler = '';
    for (const c of boxes(trak.payload, trak.end, 2)) {
      if (c.type === 'tkhd') tkhd = c;
      else if (c.type === 'mdia') {
        for (const m of boxes(c.payload, c.end, 3)) {
          if (m.type === 'mdhd') mdhd = m;
          else if (m.type === 'hdlr') { if (m.end - m.payload < 12) throw malformed(); handler = four(m.payload + 8); }
          else if (m.type === 'minf') {
            for (const f of boxes(m.payload, m.end, 4)) {
              if (f.type !== 'stbl') continue;
              for (const s of boxes(f.payload, f.end, 5)) if (s.type === 'stts') stts = s;
            }
          }
        }
      }
    }
    if (!tkhd || !mdhd || !stts) throw malformed();
    const media = header(mdhd);
    // stts: version / flags, entry_count, then exactly entry_count (count, delta) pairs, which must fit the box.
    version(stts);
    const entries = u32(stts.payload + 4, stts.end);
    if (BigInt(entries) * 8n + 8n > BigInt(stts.end - stts.payload)) throw malformed();
    let sum = 0n;
    for (let i = 0; i < entries; i++) sum += BigInt(u32(stts.payload + 8 + i * 8, stts.end)) * BigInt(u32(stts.payload + 12 + i * 8, stts.end));
    const dims = tkhd.payload + (version(tkhd) === 1 ? 88 : 76);
    if (dims + 8 > tkhd.end) throw malformed();
    return { ms: max(media.ms, toMs(sum, media.scale)), video: handler === 'vide', width: u32(dims, tkhd.end) >>> 16, height: u32(dims + 4, tkhd.end) >>> 16 };
  }

  // Anything that does not open with an `ftyp` box (WebM / Matroska, AVI, a QuickTime file without one) is another container, never a damaged ISO one.
  if (b.length < 8 || four(4) !== 'ftyp') throw unsupported();
  let first = true, moov: Box | null = null, brand = '';
  for (const box of boxes(0, b.length, 0)) {
    if (first) {
      first = false;
      if (box.type !== 'ftyp' || box.end - box.payload < 8) throw unsupported();
      const names = [four(box.payload)];
      for (let c = box.payload + 8; c + 4 <= box.end; c += 4) names.push(four(c));
      if (names.some((n) => heifBrands.includes(n)) || !names.some((n) => videoBrands.includes(n))) throw unsupported();
      brand = names[0] as string;
    } else if (box.type === 'moov') { if (moov) throw malformed(); moov = box; } else if (box.type === 'moof') throw unsupported();
  }
  if (first) throw unsupported();
  if (!moov) throw malformed();

  let best = 0n, mvhd = false, tracks = 0, width = 0, height = 0, video = false;
  for (const child of boxes(moov.payload, moov.end, 1)) {
    if (child.type === 'mvex') throw unsupported();
    if (child.type === 'mvhd') {
      if (mvhd) throw malformed();
      mvhd = true; best = max(best, header(child).ms);
    } else if (child.type === 'trak') {
      if (++tracks > maxTracks) throw malformed();
      const t = track(child);
      best = max(best, t.ms);
      if (t.video && !video) { video = true; width = t.width; height = t.height; }
    }
  }
  if (!mvhd) throw malformed();
  if (!video) throw unsupported();
  if (best <= 0n || best > BigInt(Number.MAX_SAFE_INTEGER)) throw malformed();
  return Object.freeze({ durationMs: Number(best), width, height, contentType: brand === 'qt  ' ? 'video/quicktime' : 'video/mp4' });
}
