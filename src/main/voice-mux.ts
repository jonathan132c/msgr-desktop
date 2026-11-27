/**
 * MSGR-14.13-DESKTOP: the recorded note's container (pure, single owner). AAC-LC frames the isolated capture host encoded
 * (WebCodecs, 1024 samples each) become ONE unfragmented M4A: ftyp, moov (one sound track: mdhd at the audio rate, an mp4a
 * sample description with its esds AudioSpecificConfig, one stts run, per-frame stsz, one stsc chunk, one stco offset), then
 * mdat. This is the shared MSGR-5.5-IOS voice-note layout the playback host (voice-media.js boundedM4a) and the phone read;
 * a fragmented MediaRecorder file (moof) is refused there, so it is never produced. Anything off-bounds throws, nothing partial.
 */
export const samplesPerFrame = 1024, maxFrames = 28_125, maxFrameBytes = 8192;
export type RecordedAudio = Readonly<{ config: Uint8Array; sampleRate: number; channels: number; frames: readonly Uint8Array[] }>;

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]); };
const full = (type: string, version: number, flags: number, ...parts: Buffer[]) => box(type, u32(((version & 0xff) << 24) | (flags & 0xffffff)), ...parts);
/** One MPEG-4 descriptor (tag + single-byte length: every descriptor here is < 128 bytes). */
const descriptor = (tag: number, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag, body.length]), body]); };

/** The track's length in milliseconds (integer), from its frame count and audio rate. */
export const durationMs = (frames: number, sampleRate: number) => Math.round(frames * samplesPerFrame * 1000 / sampleRate);

export function muxM4a(audio: RecordedAudio): Buffer {
  const { config, sampleRate, channels, frames } = audio;
  if (!(config instanceof Uint8Array) || config.length < 2 || config.length > 64 || !Number.isSafeInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000
    || (channels !== 1 && channels !== 2) || frames.length < 1 || frames.length > maxFrames
    || !frames.every((f) => f instanceof Uint8Array && f.length >= 1 && f.length <= maxFrameBytes)) throw new Error('voice mux refused');
  // AudioSpecificConfig audioObjectType 2 (AAC-LC) only: the shared wire is AAC-in-M4A.
  if (((config[0] ?? 0) >> 3) !== 2) throw new Error('voice mux refused');
  const count = frames.length, samples = count * samplesPerFrame, ms = durationMs(count, sampleRate);
  // The playback reader's bound: at most 600 s of samples at the declared rate.
  if (samples > 600 * sampleRate) throw new Error('voice mux refused');
  const zero = (n: number) => Buffer.alloc(n);
  const ftyp = box('ftyp', Buffer.from('M4A ', 'latin1'), u32(0), Buffer.from('M4A isommp42', 'latin1'));
  const matrix = Buffer.concat([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);
  const mvhd = full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(ms), u32(0x00010000), u16(0x0100), zero(10), matrix, zero(24), u32(2));
  const tkhd = full('tkhd', 0, 7, u32(0), u32(0), u32(1), u32(0), u32(ms), zero(8), u16(0), u16(0), u16(0x0100), u16(0), matrix, u32(0), u32(0));
  const mdhd = full('mdhd', 0, 0, u32(0), u32(0), u32(sampleRate), u32(samples), u16(0x55c4), u16(0));
  const hdlr = full('hdlr', 0, 0, u32(0), Buffer.from('soun', 'latin1'), zero(12), Buffer.from('SoundHandler\0', 'latin1'));
  const esds = full('esds', 0, 0, descriptor(0x03, u16(0), Buffer.from([0]),
    descriptor(0x04, Buffer.from([0x40, 0x15]), zero(3), u32(0), u32(0), descriptor(0x05, Buffer.from(config))),
    descriptor(0x06, Buffer.from([0x02]))));
  const mp4a = box('mp4a', zero(6), u16(1), zero(8), u16(channels), u16(16), u16(0), u16(0), u32(sampleRate * 65536), esds);
  const stsd = full('stsd', 0, 0, u32(1), mp4a);
  const stts = full('stts', 0, 0, u32(1), u32(count), u32(samplesPerFrame));
  const stsc = full('stsc', 0, 0, u32(1), u32(1), u32(count), u32(1));
  const stsz = full('stsz', 0, 0, u32(0), u32(count), ...frames.map((f) => u32(f.length)));
  const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));
  const smhd = full('smhd', 0, 0, u16(0), u16(0));
  // The chunk offset is the mdat payload start, known once moov's own size is: stco is fixed-size, so build it twice.
  const moovWith = (offset: number) => box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr,
    box('minf', smhd, dinf, box('stbl', stsd, stts, stsc, stsz, full('stco', 0, 0, u32(1), u32(offset)))))));
  const moov = moovWith(ftyp.length + moovWith(0).length + 8);
  const payload = frames.reduce((n, f) => n + f.length, 0);
  const out = Buffer.alloc(ftyp.length + moov.length + 8 + payload);
  let at = 0;
  for (const part of [ftyp, moov, u32(payload + 8), Buffer.from('mdat', 'latin1')]) { part.copy(out, at); at += part.length; }
  for (const f of frames) { out.set(f, at); at += f.length; }
  return out;
}
