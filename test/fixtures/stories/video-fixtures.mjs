// TEST BUILD ONLY (MSGR-23.21-DESKTOP): ISO base media (MP4 / MOV) files written HERE, independently of src/main/video-meta.ts, so the
// worker's duration probe is proven against files this fixture lays out from the specification (ISO/IEC 14496-12 boxes ftyp, moov,
// mvhd, trak, tkhd, mdia, mdhd, hdlr, minf, stbl, stts, mvex, mdat), never against the probe's own reading of itself. Pure JS: no
// dependency, no decoder; the "video" is metadata around an mdat of filler bytes (the probe never decodes a frame).
//   mp4({ durationMs, mvhdMs, timescale, version, brand, compat, tracks, fragmented, moovFirst, truncateMoov, mdatBytes, top })
//     durationMs    the container's real length (default 12 000 ms); mvhdMs the movie header's claim (default durationMs)
//     timescale     the movie header's units per second (default 1000); each track has its own `scale` (default 1000: whole milliseconds)
//     version       1 writes 64-bit mvhd / mdhd / tkhd fields (default 0)
//     tracks        [{handler 'vide' | 'soun', mdhdMs, sttsMs, width, height, scale}] (default one 1280 x 720 video track of durationMs)
//     fragmented    adds an mvex box to moov (a fragmented file); moovFirst puts moov before mdat; truncateMoov cuts the file in moov
//     top           extra raw top-level boxes appended after moov / mdat
// The named fixtures below are the AC2 / AC3 cases: 31 s, exactly 30.000 s, 30.001 s, 12 s, a lying header, fragmented, a HEIF brand,
// a truncated moov and QuickTime.
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
export const box = (type, ...payload) => { const body = Buffer.concat(payload); return Buffer.concat([u32(8 + body.length), Buffer.from(type, 'latin1'), body]); };
const full = (type, version, ...payload) => box(type, Buffer.from([version, 0, 0, 0]), ...payload);
const wide = (version, n) => (version === 1 ? u64(n) : u32(n));
const units = (ms, scale) => Math.round((ms * scale) / 1000);
const matrix = () => Buffer.concat([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);

export const mvhd = (ms, scale, version = 0) => full('mvhd', version, wide(version, 0), wide(version, 0), u32(scale), wide(version, units(ms, scale)),
  u32(0x00010000), u16(0x0100), Buffer.alloc(10), matrix(), Buffer.alloc(24), u32(2));
export const tkhd = ({ width, height }, ms, scale, version = 0) => full('tkhd', version, wide(version, 0), wide(version, 0), u32(1), u32(0), wide(version, units(ms, scale)),
  Buffer.alloc(8), u16(0), u16(0), u16(0), u16(0), matrix(), u32(width << 16), u32(height << 16));
export const mdhd = (ms, scale, version = 0) => full('mdhd', version, wide(version, 0), wide(version, 0), u32(scale), wide(version, units(ms, scale)), u16(0x55c4), u16(0));
export const hdlr = (handler) => full('hdlr', 0, u32(0), Buffer.from(handler, 'latin1'), Buffer.alloc(12), Buffer.from('fixture\0', 'latin1'));
/** stts with `entries` [count, delta] pairs; `declared` overrides the entry_count field (a lying table). */
export const stts = (entries, declared = entries.length) => full('stts', 0, u32(declared), ...entries.map(([count, delta]) => Buffer.concat([u32(count), u32(delta)])));
export const trak = ({ handler = 'vide', mdhdMs, sttsMs, width = 1280, height = 720, scale = 1000 }, ms, version = 0) => {
  const media = mdhdMs ?? ms, samples = sttsMs ?? ms;
  return box('trak', tkhd({ width, height }, ms, 1000, version), box('mdia', mdhd(media, scale, version), hdlr(handler),
    box('minf', box('stbl', stts([[1, units(samples, scale)]])))));
};
const defaultTracks = (ms) => [{ handler: 'vide', mdhdMs: ms, sttsMs: ms, width: 1280, height: 720 }];

export function moov({ durationMs = 12000, mvhdMs = durationMs, timescale = 1000, version = 0, tracks = defaultTracks(durationMs), fragmented = false } = {}) {
  return box('moov', mvhd(mvhdMs, timescale, version), ...tracks.map((t) => trak(t, durationMs, version)),
    ...(fragmented ? [box('mvex', full('trex', 0, u32(1), u32(1), u32(0), u32(0), u32(0)))] : []));
}
export const ftyp = (brand = 'isom', compat = ['isom', 'mp41']) => box('ftyp', Buffer.from(brand, 'latin1'), u32(0x200), ...compat.map((c) => Buffer.from(c, 'latin1')));

export function mp4(options = {}) {
  const { brand = 'isom', compat = [brand, 'mp41'], moovFirst = false, truncateMoov = false, mdatBytes = 64, top = [] } = options;
  const head = ftyp(brand, compat), movie = moov(options), media = box('mdat', Buffer.alloc(mdatBytes, 0x5a));
  const whole = Buffer.concat([head, ...(moovFirst ? [movie, media] : [media, movie]), ...top]);
  if (!truncateMoov) return whole;
  // Cut inside moov: its header promises more bytes than the file holds.
  const at = whole.indexOf(Buffer.from('moov', 'latin1')) - 4;
  return whole.subarray(0, at + 8 + Math.floor((movie.length - 8) / 2));
}

/** The named fixtures (each call a fresh Buffer, so a test may write or mutate it). */
export const video = Object.freeze({
  s31: () => mp4({ durationMs: 31000 }),
  exactly30: () => mp4({ durationMs: 30000 }),
  over30: () => mp4({ durationMs: 30001 }),
  s12: () => mp4({ durationMs: 12000, tracks: [{ handler: 'vide', mdhdMs: 12000, sttsMs: 12000, width: 1280, height: 720 }, { handler: 'soun', mdhdMs: 12000, sttsMs: 12000, scale: 48000 }] }),
  /** The movie header says 10 s; the video track's own header and sample table say 31 s. */
  lying: () => mp4({ durationMs: 10000, tracks: [{ handler: 'vide', mdhdMs: 31000, sttsMs: 31000, width: 640, height: 360 }] }),
  fragmented: () => mp4({ durationMs: 12000, fragmented: true }),
  heif: () => mp4({ durationMs: 12000, brand: 'heic', compat: ['mif1', 'heic'] }),
  truncated: () => mp4({ durationMs: 12000, truncateMoov: true }),
  quicktime: () => mp4({ durationMs: 12000, brand: 'qt  ', compat: ['qt  '] }),
});
