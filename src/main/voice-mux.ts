/** Fixed mono AAC-LC format shared by the private encoder and the M4A sample tables. */
export const voiceSampleRate = 48_000;
export const voiceFrameSamples = 1024;
export const voiceLimitMs = 600_000;
export const voiceMaxFrames = Math.floor(voiceLimitMs * voiceSampleRate / (1000 * voiceFrameSamples));
export const voiceMaxFrameBytes = 1024;
export const voiceMaxEncodedBytes = 8 * 1_048_576;

function words(...values: number[]): Buffer {
  const result = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => result.writeUInt32BE(value, i * 4));
  return result;
}
const ascii = (value: string) => Buffer.from(value, 'ascii');
const box = (type: string, ...parts: Buffer[]) => {
  const length = 8 + parts.reduce((sum, part) => sum + part.length, 0);
  return Buffer.concat([words(length), ascii(type), ...parts], length);
};
const full = (type: string, flags: number, ...parts: Buffer[]) => box(type, words(flags), ...parts);
const matrix = words(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
const ftyp = box('ftyp', ascii('M4A '), words(0), ascii('M4A isommp42'));
// ES descriptor → MPEG-4 Audio decoder descriptor → AAC-LC AudioSpecificConfig (48 kHz, mono).
const esds = full('esds', 0, Buffer.from('031900010004114015000000000177000001770005021188060102', 'hex'));

export function muxVoice(frames: readonly Buffer[]): { bytes: Buffer; duration: number } {
  const count = frames.length, size = frames.reduce((sum, frame) => sum + frame.length, 0);
  if (count < 1 || count > voiceMaxFrames || size > voiceMaxEncodedBytes ||
      frames.some((frame) => frame.length < 1 || frame.length > voiceMaxFrameBytes)) throw new Error('recording refused');
  const samples = count * voiceFrameSamples, duration = Math.round(samples * 1000 / voiceSampleRate);
  const entry = Buffer.alloc(28);
  entry.writeUInt16BE(1, 6);
  entry.writeUInt16BE(1, 16);
  entry.writeUInt16BE(16, 18);
  entry.writeUInt32BE(voiceSampleRate * 65536, 24);
  const stbl = box('stbl', full('stsd', 0, words(1), box('mp4a', entry, esds)),
    full('stts', 0, words(1, count, voiceFrameSamples)), full('stsc', 0, words(1, 1, count, 1)),
    full('stsz', 0, words(0, count, ...frames.map((frame) => frame.length))),
    full('stco', 0, words(1, ftyp.length + 8)));
  const minf = box('minf', full('smhd', 0, words(0)),
    box('dinf', full('dref', 0, words(1), full('url ', 1))), stbl);
  const mdia = box('mdia', full('mdhd', 0, words(0, 0, voiceSampleRate, samples, 0x55c40000)),
    full('hdlr', 0, words(0), ascii('soun'), Buffer.alloc(12), ascii('SoundHandler\0')), minf);
  const trak = box('trak', full('tkhd', 7, words(0, 0, 1, 0, duration), Buffer.alloc(12),
    words(0x01000000), matrix, words(0, 0)), mdia);
  const moov = box('moov', full('mvhd', 0, words(0, 0, 1000, duration, 0x10000, 0x01000000),
    Buffer.alloc(8), matrix, Buffer.alloc(24), words(2)), trak);
  const bytes = Buffer.alloc(ftyp.length + 8 + size + moov.length);
  let offset = ftyp.copy(bytes);
  offset += words(8 + size).copy(bytes, offset);
  offset += ascii('mdat').copy(bytes, offset);
  for (const frame of frames) offset += frame.copy(bytes, offset);
  moov.copy(bytes, offset);
  return { bytes, duration };
}
