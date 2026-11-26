// TEST BUILD ONLY (MSGR-23.13-DESKTOP): a photo or video story's media edge. The PRODUCER's side is written here with node:crypto,
// independently of attachments-codec.ts: a PNG (fixtures/viewer/images.mjs widePng) or an MP4 (mp4() below) sealed with the published chunked AEAD
// (one chunk: AES-256-GCM, nonce XOR 0, AAD index 0 || final 1) and its SHA-256 digest, as a story's stored attachment pointer.
// FAKES, only at the edges: the relay's download-url route and the object store's signed GET (`serve`: the sealed bytes, a
// tampered copy, or a refused request), and the device store's ciphertext slots. PRODUCTION: the media worker's own
// prepareMedia behind a structured-clone channel (the utilityProcess seam, as fixtures/attachments/harness.mjs inProcessMedia)
// and media-decoder.ts createMediaDecoder over it; the story player's production code over a fake offscreen window (playerEdge).
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { createMediaDecoder } from '../../../dist/main/media-decoder.js';
import { prepareMedia } from '../../../dist/main/media-worker.js';
import { storyLifetimeMs } from '../../../dist/main/stories.js';
import { widePixel, widePng } from '../viewer/images.mjs';

// Loaded dynamically, so this fixture still loads on a pre-fix base (no player module) for the retained red run.
const playerModule = await import('../../../dist/main/story-player.js').catch(() => null);

export { widePixel };
/** The producer's sealing of a whole file that fits one 1 MiB chunk. */
function peerSealOne(key, nonce, plain) {
  const c = createCipheriv('aes-256-gcm', key, nonce); c.setAAD(Buffer.from([0, 0, 0, 0, 1]));
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}
/** A stored photo story (stories.ts msgr-story/1 entry) whose pointer names a freshly sealed `width` x `height` PNG. */
export function photoStory({ authorAci, timestamp, caption = null, width = 40, height = 10, contentType = 'image/png', groupId = null, viewed = false }) {
  const plain = widePng(width, height), key = randomBytes(32), nonce = randomBytes(12), sealed = peerSealOne(key, nonce, plain);
  const attachmentId = randomUUID();
  const pointer = { attachmentId, contentType, digest: createHash('sha256').update(sealed).digest('base64'), key: key.toString('base64'),
    nonce: nonce.toString('base64'), size: plain.length, viewOnce: false };
  const story = { authorAci, timestamp, groupId, text: null, attachment: pointer, caption, link: null, receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed };
  return { story, plain, sealed, attachmentId };
}
/** One ISO BMFF box: 32-bit size, four-character type, payload. */
export const box = (type, ...payload) => {
  const body = Buffer.concat(payload.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))));
  const head = Buffer.alloc(8); head.writeUInt32BE(8 + body.length, 0); head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};
/** A version-0 mvhd payload: timescale and duration at their offsets, the rest of the 100-byte header zero. */
export const mvhd = (timescale, duration) => { const p = Buffer.alloc(100); p.writeUInt32BE(timescale, 12); p.writeUInt32BE(duration, 16); return box('mvhd', p); };
/** Canaries the producer's metadata boxes carry; none may survive the worker's stripping. */
export const videoCanaries = Object.freeze({ gps: '+51.5074-000.1278/', author: 'quartz-author-canary', xmp: '<x:xmpmeta quartz-xmp-canary/>' });
/** Big-endian 32-bit words. */
export const u32s = (...words) => { const out = Buffer.alloc(words.length * 4); words.forEach((w, i) => out.writeUInt32BE(w, i * 4)); return out; };
/** A hdlr box naming `handler` (version / flags, pre_defined, handler_type, reserved, name). */
export const hdlr = (handler) => box('hdlr', Buffer.alloc(8), handler, Buffer.alloc(12), 'fixture\0');
/**
 * MSGR-23.13-DESKTOP (TEST BUILD ONLY): a structurally valid MP4 written here box by box (ISO/IEC 14496-12): ftyp, a moov
 * with an mvhd of `durationMs` (timescale 1000), one video trak (tkhd, mdia/mdhd + hdlr `vide`, an Apple `meta` carrying the
 * author canary) and a udta with the ©xyz GPS canary, a top-level XMP `uuid` box and an mdat of sample bytes. `telemetry`
 * (a string) adds a timed-metadata trak (hdlr `meta`, as an iPhone mebx location or a GoPro GPS track) whose one sample, those
 * bytes, sits in the mdat after the video's, located by its own stsz / stsc / stco. No sample is decodable media: the worker
 * checks the container only (the probe plays a real recording in the real isolated player: test/probe/launcher.mjs).
 */
export function mp4({ durationMs = 7000, samples = 'quartz-sample-bytes', telemetry = null, extra = null } = {}) {
  const ftyp = box('ftyp', 'isom', Buffer.from([0, 0, 2, 0]), 'isomiso2avc1mp41'), uuid = box('uuid', Buffer.alloc(16, 0xbe), videoCanaries.xmp);
  const video = box('trak', box('tkhd', Buffer.alloc(84)), box('mdia', box('mdhd', Buffer.alloc(24)), hdlr('vide')), box('meta', Buffer.alloc(4), videoCanaries.author));
  const moov = (offset) => box('moov', mvhd(1000, durationMs), video, ...(extra === null ? [] : [extra]), ...(telemetry === null ? [] : [box('trak', box('tkhd', Buffer.alloc(84)),
    box('mdia', box('mdhd', Buffer.alloc(24)), hdlr('meta'), box('minf', box('stbl', box('stsd', Buffer.alloc(8)), box('stsz', u32s(0, Buffer.byteLength(telemetry, 'latin1'), 1)),
      box('stsc', u32s(0, 1, 1, 1, 1)), box('stco', u32s(0, 1, offset))))))]), box('udta', box('\xa9xyz', videoCanaries.gps)));
  const sampleAt = ftyp.length + moov(0).length + uuid.length + 8 + Buffer.byteLength(samples, 'latin1');
  return Buffer.concat([ftyp, moov(sampleAt), uuid, box('mdat', samples, telemetry ?? '')]);
}
/** A stored video story whose pointer names a freshly sealed `plain` (default: mp4()). */
export function videoStory({ authorAci, timestamp, caption = null, plain = mp4(), contentType = 'video/mp4' }) {
  const key = randomBytes(32), nonce = randomBytes(12), sealed = peerSealOne(key, nonce, plain), attachmentId = randomUUID();
  const pointer = { attachmentId, contentType, digest: createHash('sha256').update(sealed).digest('base64'), key: key.toString('base64'),
    nonce: nonce.toString('base64'), size: plain.length, viewOnce: false };
  const story = { authorAci, timestamp, groupId: null, text: null, attachment: pointer, caption, link: null, receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed: false };
  return { story, plain, sealed, attachmentId };
}
/** A tampered copy: one ciphertext byte flipped (its digest no longer matches the pointer's). */
export const tampered = (sealed) => { const t = Buffer.from(sealed); t[0] ^= 0xff; return t; };

/** The worker's production code behind a structured clone each way, answered on a later turn (as the utilityProcess port). */
function inProcessWorker() {
  const requests = [];
  const spawn = () => {
    const messages = [];
    return { post(request) {
      const copy = structuredClone(request); requests.push(Object.assign(Buffer.from(copy.bytes), { purpose: copy.purpose }));
      setImmediate(() => { const reply = prepareMedia(copy); for (const fn of messages) fn(structuredClone(reply)); });
    }, onMessage: (fn) => messages.push(fn), onExit: () => {}, kill: () => {} };
  };
  return { requests, spawn };
}

/**
 * The viewer's media ports (stories-viewer.ts StoryMediaPorts) over the fakes above. `serve(attachmentId)` answers the signed
 * GET: Buffer = those bytes, null = a refused request (transport). Every download-url / GET is recorded.
 */
export function mediaEdge({ serve, linked = true } = {}) {
  const worker = inProcessWorker(), media = createMediaDecoder(worker.spawn);
  const kept = new Map(), routes = [], gets = [];
  const ports = {
    store: () => ({ putAttachment: async (id, bytes) => { kept.set(id, Buffer.from(bytes)); }, getAttachment: async (id) => (kept.has(id) ? Buffer.from(kept.get(id)) : undefined) }),
    auth: () => (linked ? { aci: 'fixture', deviceId: 2, password: 'fixture' } : null),
    routes: { downloadUrl: async (_auth, attachmentId) => { routes.push(attachmentId); return `https://objects.example/${attachmentId}`; } },
    transfer: { get: async (url, limit) => {
      gets.push({ url, limit });
      const bytes = serve(url.slice(url.lastIndexOf('/') + 1));
      if (!bytes) throw new Error('fixture: object store refused');
      return Buffer.from(bytes);
    } },
    media,
  };
  return { ports, kept, routes, gets, worker, stop: () => media.stop() };
}

/**
 * MSGR-23.13-DESKTOP: the PRODUCTION story player (story-player.ts createStoryPlayer) over a fake offscreen window, the only
 * fake being the Electron edge: loadURL / executeJavaScript (the fixed watch script answers `outcome`, 'hang' = never, every other script true),
 * setAudioMuted / setFrameRate recorded, `paint(width, height, bgra)` emits one offscreen frame, `emit(event, ...)` any other
 * webContents event; destroy() marks it. Timers are recorded and run only by fire(ms) (the lease: playerLeaseMs).
 */
export function playerEdge({ outcome = 'ready' } = {}) {
  if (!playerModule) throw new Error('fixture: no story player module on this base');
  const { createStoryPlayer, playerLeaseMs, watchScript } = playerModule;
  const windows = [], timers = [];
  const open = () => {
    const listeners = new Map(), win = { destroyed: false, loads: [], scripts: [], muted: [], fps: null };
    Object.assign(win, {
      webContents: { loadURL: async (url) => { win.loads.push(url); }, executeJavaScript: async (code) => {
        win.scripts.push(code);
        if (code !== watchScript) return true;
        return outcome === 'hang' ? new Promise(() => {}) : outcome;
      },
        setAudioMuted: (muted) => { win.muted.push(muted); }, setFrameRate: (fps) => { win.fps = fps; },
        on: (event, fn) => { listeners.set(event, [...(listeners.get(event) ?? []), fn]); } },
      destroy: () => { win.destroyed = true; }, isDestroyed: () => win.destroyed,
      emit: (event, ...args) => { for (const fn of listeners.get(event) ?? []) fn(...args); },
      paint: (width, height, bgra) => win.emit('paint', {}, {}, { getSize: () => ({ width, height }), toBitmap: () => Buffer.from(bgra) }) });
    windows.push(win);
    return win;
  };
  const timer = (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; };
  const fire = (ms) => { for (const t of timers.filter((x) => !x.cancelled && x.ms === ms)) { t.cancelled = true; t.fn(); } };
  return { player: createStoryPlayer({ open, timer }), windows, timers, fire, leaseMs: playerLeaseMs };
}
