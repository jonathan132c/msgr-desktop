// MSGR-23.21-DESKTOP (tests named MSGR-23.21): the story video's duration probe (src/main/video-meta.ts, loaded only by the isolated media
// worker) and its main-process client (media-decoder.ts video() / checkVideoReply()). The files are laid out by
// fixtures/stories/video-fixtures.mjs from the ISO base media specification, independently of the probe. Pure: no Electron, no relay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as decoderModule from '../dist/main/media-decoder.js';
import { prepareMedia } from '../dist/main/media-worker.js';
import { box, ftyp, moov, mp4, video } from './fixtures/stories/video-fixtures.mjs';

// Read through the module namespaces, so a pre-fix build (no video probe, no video() on the decoder) fails these tests by assertion, not at import.
const { checkVideoReply, createMediaDecoder, mediaProtocol, videoMaxBytes, videoMaxEdge } = decoderModule;
const { maxBoxes, maxTracks, probeVideo } = await import('../dist/main/video-meta.js').catch(() => ({}));

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refusal = (bytes) => { const r = probeVideo(bytes); assert.equal(r.ok, false, 'refused'); return r.reason; };
const meta = (bytes) => { const r = probeVideo(bytes); assert.equal(r.ok, true, `accepted: ${r.reason}`); return r.meta; };

test('MSGR-23.21 AC2: a 12 s MP4 answers its duration in milliseconds, the first video track\'s size and video/mp4, and nothing else', () => {
  const r = probeVideo(video.s12());
  assert.deepEqual(r, { ok: true, meta: { durationMs: 12000, width: 1280, height: 720, contentType: 'video/mp4' } });
  assert.deepEqual(Object.keys(r.meta).sort(), ['contentType', 'durationMs', 'height', 'width'], 'no byte, name or atom leaves the probe');
});

test('MSGR-23.21 AC2: exactly 30.000 s is 30000 ms and 30.001 s is 30001 ms (the limit\'s two sides are distinguishable)', () => {
  assert.equal(meta(video.exactly30()).durationMs, 30000);
  assert.equal(meta(video.over30()).durationMs, 30001);
  assert.equal(meta(video.s31()).durationMs, 31000);
});

test('MSGR-23.21 AC2: the duration is the LONGEST of mvhd, every mdhd and every track\'s stts sum, each over its own timescale', () => {
  const track = (over) => ({ handler: 'vide', width: 640, height: 360, ...over });
  assert.equal(meta(mp4({ durationMs: 10000, tracks: [track({ mdhdMs: 10000, sttsMs: 10000 })], mvhdMs: 31000 })).durationMs, 31000, 'only mvhd is long');
  assert.equal(meta(mp4({ durationMs: 10000, tracks: [track({ mdhdMs: 31000, sttsMs: 10000 })] })).durationMs, 31000, 'only mdhd is long');
  assert.equal(meta(mp4({ durationMs: 10000, tracks: [track({ mdhdMs: 10000, sttsMs: 31000 })] })).durationMs, 31000, 'only the sample table is long');
  assert.equal(meta(video.lying()).durationMs, 31000, 'a movie header that says 10 s cannot hide a 31 s track');
  // A second track (audio, 48 kHz) longer than the video counts too.
  assert.equal(meta(mp4({ durationMs: 12000, tracks: [track({ mdhdMs: 12000, sttsMs: 12000 }), { handler: 'soun', mdhdMs: 40000, sttsMs: 40000, scale: 48000 }] })).durationMs, 40000);
});

test('MSGR-23.21 AC2: a duration that is not a whole millisecond rounds UP (never under the limit)', () => {
  // 18001 units at 600/s = 30001.67 ms: ceil is 30002. The fixture rounds ms -> units, so state the units through a 600/s track of 30.0017 s.
  assert.equal(meta(mp4({ durationMs: 1000, tracks: [{ handler: 'vide', mdhdMs: 30001.6667, sttsMs: 1000, width: 2, height: 2, scale: 600 }] })).durationMs, 30002);
  assert.equal(meta(mp4({ durationMs: 1000, tracks: [{ handler: 'vide', mdhdMs: 30000, sttsMs: 1000, width: 2, height: 2, scale: 600 }] })).durationMs, 30000, 'a whole number of 600ths is exact');
});

test('MSGR-23.21 AC2: version 1 (64-bit) movie, track and media headers read the same', () => {
  assert.deepEqual(meta(mp4({ durationMs: 12000, version: 1 })), { durationMs: 12000, width: 1280, height: 720, contentType: 'video/mp4' });
  assert.equal(meta(mp4({ durationMs: 31000, version: 1 })).durationMs, 31000);
  assert.equal(meta(mp4({ durationMs: 12000, moovFirst: true })).durationMs, 12000, 'moov before mdat (a fast-start file)');
});

test('MSGR-23.21 AC2: the size is the first VIDEO track\'s tkhd, whatever order the tracks come in', () => {
  const m = meta(mp4({ durationMs: 5000, tracks: [{ handler: 'soun', mdhdMs: 5000, sttsMs: 5000, width: 9, height: 9, scale: 48000 },
    { handler: 'vide', mdhdMs: 5000, sttsMs: 5000, width: 1080, height: 1920 }, { handler: 'vide', mdhdMs: 5000, sttsMs: 5000, width: 4, height: 4 }] }));
  assert.deepEqual([m.width, m.height], [1080, 1920]);
});

test('MSGR-23.21 AC2: a QuickTime file (qt  brand) is video/quicktime, an M4V brand video/mp4', () => {
  assert.equal(meta(video.quicktime()).contentType, 'video/quicktime');
  assert.equal(meta(mp4({ brand: 'M4V ', compat: ['M4V ', 'mp42'] })).contentType, 'video/mp4');
  assert.equal(meta(mp4({ brand: 'mp42', compat: ['mp42', 'isom'] })).contentType, 'video/mp4');
});

test('MSGR-23.21 AC2: a fragmented file (mvex, or a top-level moof) is unsupported, never measured', () => {
  assert.equal(refusal(video.fragmented()), 'unsupported');
  assert.equal(refusal(mp4({ durationMs: 12000, top: [box('moof', Buffer.alloc(8))] })), 'unsupported');
});

test('MSGR-23.21 AC2: a HEIF / AVIF / JPEG XL brand (major or compatible) is unsupported, as is anything that is not an ISO file', () => {
  assert.equal(refusal(video.heif()), 'unsupported');
  assert.equal(refusal(mp4({ brand: 'isom', compat: ['isom', 'avif'] })), 'unsupported', 'a compatible HEIF-family brand');
  assert.equal(refusal(mp4({ brand: 'avis', compat: ['avis'] })), 'unsupported');
  assert.equal(refusal(mp4({ brand: 'isom', compat: ['jxl '] })), 'unsupported');
  assert.equal(refusal(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f, 0x42, 0x86, 0x81, 0x01])), 'unsupported', 'a WebM / Matroska header');
  assert.equal(refusal(Buffer.concat([moov(), ftyp()])), 'unsupported', 'ftyp must come first');
  assert.equal(refusal(mp4({ brand: 'M4A ', compat: ['M4A '] })), 'unsupported', 'an audio-only brand');
  assert.equal(refusal(Buffer.alloc(0)), 'unsupported');
  assert.equal(refusal(mp4({ durationMs: 12000, tracks: [{ handler: 'soun', mdhdMs: 12000, sttsMs: 12000, scale: 48000 }] })), 'unsupported', 'no video track');
});

test('MSGR-23.21 AC2: a truncated moov, a second moov, no moov, a zero or indeterminate duration and a zero timescale are malformed', () => {
  assert.equal(refusal(video.truncated()), 'malformed');
  assert.equal(refusal(Buffer.concat([mp4({ durationMs: 12000 }), moov()])), 'malformed', 'two moov boxes');
  assert.equal(refusal(Buffer.concat([ftyp(), box('mdat', Buffer.alloc(8))])), 'malformed', 'no moov');
  assert.equal(refusal(mp4({ durationMs: 0, tracks: [{ handler: 'vide', mdhdMs: 0, sttsMs: 0, width: 2, height: 2 }] })), 'malformed', 'zero everywhere');
  assert.equal(refusal(mp4({ durationMs: 12000, timescale: 0 })), 'malformed', 'a zero movie timescale');
  assert.equal(refusal(mp4({ durationMs: 12000, tracks: [{ handler: 'vide', mdhdMs: 12000, sttsMs: 12000, scale: 0 }] })), 'malformed', 'a zero media timescale');
  // The all-ones (indeterminate) 32-bit duration of a live-style header: patch the written mvhd's duration field in place.
  const patched = mp4({ durationMs: 12000 }), at = patched.indexOf(Buffer.from('mvhd', 'latin1')) + 4 + 4 + 4 + 4 + 4;
  patched.writeUInt32BE(0xffffffff, at);
  assert.equal(refusal(patched), 'malformed', 'an indeterminate duration is never read as a long one OR a short one');
});

test('MSGR-23.21 AC2: structurally doubtful boxes are refused whole (an oversized or undersized box, trailing bytes, a lying stts, too many tracks)', () => {
  const ok = mp4({ durationMs: 12000 });
  assert.equal(meta(ok).durationMs, 12000);
  const oversized = Buffer.from(ok); oversized.writeUInt32BE(oversized.readUInt32BE(0) + 1000, 0);
  assert.equal(refusal(oversized), 'malformed', 'ftyp claims more than the file holds');
  const tiny = Buffer.from(ok); tiny.writeUInt32BE(4, 0);
  assert.equal(refusal(tiny), 'malformed', 'a box smaller than its own header');
  assert.equal(refusal(Buffer.concat([ok, Buffer.from([0, 0, 0])])), 'malformed', 'trailing bytes too short for a box');
  const lying = Buffer.from(ok), sttsAt = lying.indexOf(Buffer.from('stts', 'latin1'));
  lying.writeUInt32BE(1000, sttsAt + 8);
  assert.equal(refusal(lying), 'malformed', 'an stts whose entries do not fit its box');
  const many = Array.from({ length: maxTracks + 1 }, () => ({ handler: 'vide', mdhdMs: 1000, sttsMs: 1000, width: 2, height: 2 }));
  assert.equal(refusal(mp4({ durationMs: 1000, tracks: many })), 'malformed', `more than ${maxTracks} tracks`);
  assert.equal(refusal(Buffer.concat([ftyp(), ...Array.from({ length: maxBoxes + 1 }, () => box('free'))])), 'malformed', `more than ${maxBoxes} boxes`);
  // A size-0 top-level box ("to the end of the file") is the last box: a real mdat written that way is fine.
  const open = Buffer.concat([ftyp(), moov({ durationMs: 12000 }), Buffer.from([0, 0, 0, 0, 0x6d, 0x64, 0x61, 0x74, 1, 2, 3, 4])]);
  assert.equal(meta(open).durationMs, 12000);
  const nested = Buffer.concat([ftyp(), Buffer.from([0, 0, 0, 0, 0x6d, 0x6f, 0x6f, 0x76]), Buffer.alloc(40)]);
  assert.equal(refusal(nested), 'malformed', 'a size-0 moov runs to the end of the file and is read as such: its body is not a header');
});

test('MSGR-23.21 AC2: the probe neither mutates nor retains its input, and any throw inside it is a refusal, never an exception', () => {
  const file = video.s12(), before = Buffer.from(file);
  probeVideo(file);
  assert.deepEqual(file, before);
  for (let at = 0; at < 120; at += 7) assert.doesNotThrow(() => probeVideo(file.subarray(0, at)), `a ${at}-byte prefix`);
  const noise = Buffer.alloc(512); for (let i = 0; i < noise.length; i++) noise[i] = (i * 131 + 17) & 0xff;
  assert.doesNotThrow(() => probeVideo(noise)); assert.equal(probeVideo(noise).ok, false);
});

test('MSGR-23.21 AC2: the worker answers purpose "video" with the container facts only (never the bytes); refusals carry unsupported / malformed', () => {
  const ok = prepareMedia({ v: mediaProtocol, id: 7, bytes: video.s31(), purpose: 'video' });
  assert.deepEqual(ok, { v: mediaProtocol, id: 7, ok: true, video: { durationMs: 31000, width: 1280, height: 720, contentType: 'video/mp4' } });
  assert.equal('bytes' in ok, false);
  assert.deepEqual(prepareMedia({ v: mediaProtocol, id: 8, bytes: video.fragmented(), purpose: 'video' }), { v: mediaProtocol, id: 8, ok: false, reason: 'unsupported' });
  assert.deepEqual(prepareMedia({ v: mediaProtocol, id: 9, bytes: video.truncated(), purpose: 'video' }), { v: mediaProtocol, id: 9, ok: false, reason: 'malformed' });
  assert.equal(prepareMedia({ v: mediaProtocol, id: 10, bytes: video.s12(), purpose: 'clip' }).reason, 'malformed', 'an unknown purpose is refused');
});

test('MSGR-23.21 AC2: checkVideoReply re-derives the worker\'s answer (closed content type, positive safe-integer duration, bounded sizes, no bytes)', () => {
  const good = { v: mediaProtocol, id: 3, ok: true, video: { durationMs: 12000, width: 1280, height: 720, contentType: 'video/mp4' } };
  assert.deepEqual(checkVideoReply(good, 3), { ok: true, video: good.video });
  assert.deepEqual(checkVideoReply({ ...good, video: { ...good.video, contentType: 'video/quicktime', width: 0, height: 0 } }, 3), { ok: true, video: { durationMs: 12000, width: 0, height: 0, contentType: 'video/quicktime' } });
  assert.deepEqual(checkVideoReply({ v: mediaProtocol, id: 3, ok: false, reason: 'malformed' }, 3), { ok: false, reason: 'malformed' });
  const bad = (video) => checkVideoReply({ ...good, video }, 3);
  for (const [name, v] of [['zero duration', { ...good.video, durationMs: 0 }], ['negative', { ...good.video, durationMs: -1 }], ['fraction', { ...good.video, durationMs: 1.5 }],
    ['unsafe', { ...good.video, durationMs: 2 ** 60 }], ['type', { ...good.video, contentType: 'video/webm' }], ['wide', { ...good.video, width: videoMaxEdge + 1 }],
    ['extra key', { ...good.video, name: 'x' }], ['missing key', { durationMs: 1, width: 1, height: 1 }], ['string', { ...good.video, durationMs: '12000' }]]) assert.equal(bad(v), null, name);
  assert.equal(checkVideoReply({ ...good, id: 4 }, 3), null, 'another request\'s id');
  assert.equal(checkVideoReply({ ...good, bytes: new Uint8Array(1) }, 3), null, 'a reply that carries bytes is never used');
  assert.equal(checkVideoReply({ v: mediaProtocol, id: 3, ok: false, reason: 'not-image' }, 3), null, 'a refusal word outside the video set');
  assert.equal(checkVideoReply({ ...good, v: 'other' }, 3), null);
});

test('MSGR-23.21 AC2: createMediaDecoder().video() asks the worker once, reads its re-derived answer, bounds its input at the attachment cap and kills a worker whose reply is off-shape', async () => {
  const requests = [];
  let garble = false, killed = 0;
  const decoder = createMediaDecoder(() => {
    const listeners = [];
    return { post: (request) => { requests.push(structuredClone({ ...request, bytes: request.bytes.length })); const reply = garble ? { ...prepareMedia(request), video: { durationMs: 0, width: 1, height: 1, contentType: 'video/mp4' } } : prepareMedia(request);
      setImmediate(() => { for (const fn of listeners) fn(structuredClone(reply)); }); }, onMessage: (fn) => listeners.push(fn), onExit: () => {}, kill: () => { killed++; } };
  });
  assert.deepEqual(await decoder.video(video.s31()), { ok: true, video: { durationMs: 31000, width: 1280, height: 720, contentType: 'video/mp4' } });
  assert.equal(requests.length, 1); assert.equal(requests[0].purpose, 'video');
  assert.deepEqual(await decoder.video(video.fragmented()), { ok: false, reason: 'unsupported' });
  assert.equal(videoMaxBytes, 104_857_600, 'the attachment cap, mirrored');
  await assert.rejects(decoder.video(new Uint8Array(videoMaxBytes + 1)), /media refused/);
  assert.equal(requests.length, 2, 'an over-cap input never reached the worker');
  garble = true;
  await assert.rejects(decoder.video(video.s12()), /media reply refused/);
  assert.equal(killed, 1, 'the off-shape worker was killed');
  decoder.stop();
});

test('MSGR-23.21 AC2: video-meta.ts imports nothing, is loaded only by the worker, and media-decoder.ts still imports only node:zlib', async () => {
  assert.equal(((await read('src/main/video-meta.ts')).match(/^import [^\n]+$/gm) ?? []).length, 0);
  const decoderImports = (await read('src/main/media-decoder.ts')).match(/^import [^\n]+$/gm) ?? [];
  assert.ok(decoderImports.every((line) => /from 'node:zlib'/.test(line)), decoderImports.join(' | '));
  assert.match(await read('src/main/media-worker.ts'), /purpose === 'video'/);
});
