// TEST BUILD ONLY (MSGR-23.25-DESKTOP): a small, deterministic, STRUCTURALLY valid ISO-BMFF file (ftyp, moov with one H.264 and one AAC
// track, an mdat carrying a plaintext canary). It is not decodable video: it is what the playback host's container check
// (src/renderer/story-video-media.js boundedMp4) accepts, so the host test can reach the controlled decoder. The real H.264 decode is
// Chromium's, in the hidden window, and is not claimed by any node test.
export const mp4Canary = 'quartz-video-plaintext-canary';

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
/** One box: size, type, payload. */
export const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(8 + body.length), Buffer.from(type, 'latin1'), body]); };
const full = (version, ...parts) => Buffer.concat([Buffer.from([version, 0, 0, 0]), ...parts]);
/** mdhd v0: creation, modification, timescale, duration, language, quality. */
export const mdhd = (timescale, duration, version = 0) => (version === 0
  ? box('mdhd', full(0, u32(0), u32(0), u32(timescale), u32(duration), Buffer.alloc(4)))
  : box('mdhd', full(1, Buffer.alloc(16), u32(timescale), u32(0), u32(duration), Buffer.alloc(4))));
/** stsd with `entries` sample entries of `codec` (an entry is 8 header bytes + 78 zero bytes). */
export const stsd = (codec, entries = 1) => box('stsd', full(0, u32(entries), ...Array.from({ length: entries }, () => box(codec, Buffer.alloc(78)))));
export const track = (codec, { timescale = 1000, duration = 9000, depth = 0 } = {}) => {
  let inner = box('stbl', stsd(codec));
  for (let i = 0; i < depth; i++) inner = box('minf', inner);
  return box('trak', box('mdia', mdhd(timescale, duration), box('minf', inner)));
};
/** ftyp(isom) + moov(video track [+ audio track]) + mdat(canary). Options reshape it for the host's rejection cases. */
export function mp4({ video = 1, audio = 1, seconds = 9, extra = [], canary = mp4Canary, head = true } = {}) {
  const tracks = [...Array.from({ length: video }, () => track('avc1', { duration: seconds * 1000 })), ...Array.from({ length: audio }, () => track('mp4a', { duration: seconds * 1000 }))];
  return Buffer.concat([head ? box('ftyp', Buffer.from('isom', 'latin1'), u32(0), Buffer.from('isomavc1', 'latin1')) : box('free', Buffer.alloc(8)),
    box('moov', ...tracks, ...extra), box('mdat', Buffer.from(canary, 'utf8'))]);
}
