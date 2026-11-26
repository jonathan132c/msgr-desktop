// MSGR-23.13-DESKTOP (tests named MSGR-23.13): the story video sanitizer the isolated media worker loads (video-metadata.ts), the
// worker's purpose 'video' (media-worker.ts prepareMedia) and the main process's re-derivation of its reply (media-decoder.ts
// checkVideoReply). The files are written box by box by fixtures/stories/photo.mjs (independently of the parser under test).
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeVideo, videoMaxMs } from '../dist/main/video-metadata.js';
import { checkVideoReply, mediaProtocol, videoMaxMs as mirroredMaxMs } from '../dist/main/media-decoder.js';
import { prepareMedia } from '../dist/main/media-worker.js';
import { box, hdlr, mp4, mvhd, u32s, videoCanaries } from './fixtures/stories/photo.mjs';

const ftyp = (brand = 'isom') => box('ftyp', brand, Buffer.from([0, 0, 2, 0]), 'isomiso2');
const trak = (handler = 'vide', ...more) => box('trak', box('tkhd', Buffer.alloc(84)), box('mdia', box('mdhd', Buffer.alloc(24)), hdlr(handler), ...more));
const has = (bytes, text) => Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));

test('MSGR-23.13: a valid MP4 keeps its length and samples; every metadata box becomes a zeroed `free` box in place; the duration is the mvhd\'s', () => {
  const input = mp4({ durationMs: 7250 }), before = Buffer.from(input);
  const s = sanitizeVideo(input);
  assert.equal(s.ok, true);
  assert.equal(s.durationMs, 7250);
  assert.equal(s.bytes.length, input.length, 'same length: every chunk offset still points at its sample');
  assert.deepEqual(input, before, 'the input is never modified');
  for (const canary of Object.values(videoCanaries)) { assert.equal(has(input, canary), true, `control: ${canary} was in the input`); assert.equal(has(s.bytes, canary), false, canary); }
  assert.equal(has(s.bytes, 'quartz-sample-bytes'), true, 'the samples are kept');
  for (const type of ['udta', 'uuid', 'meta']) {
    const at = input.indexOf(Buffer.from(type, 'latin1'));
    assert.equal(Buffer.from(s.bytes.subarray(at, at + 4)).toString('latin1'), 'free', `${type} at ${at} is a free box now`);
    assert.equal(Buffer.from(s.bytes.subarray(at - 4, at)).readUInt32BE(0), input.readUInt32BE(at - 4), `${type} keeps its size`);
  }
  // Everything outside the stripped payloads is byte-identical.
  const ftypEnd = input.readUInt32BE(0);
  assert.deepEqual(Buffer.from(s.bytes.subarray(0, ftypEnd)), input.subarray(0, ftypEnd));
});

test('MSGR-23.13: a version-1 mvhd, a 64-bit largesize mdat, a size-0 last mdat, QuickTime and free / skip / wide boxes are admitted', () => {
  const v1 = Buffer.alloc(112); v1[0] = 1; v1.writeUInt32BE(600, 20); v1.writeUInt32BE(0, 24); v1.writeUInt32BE(1800, 28);
  const large = Buffer.alloc(16 + 5); large.writeUInt32BE(1, 0); large.write('mdat', 4, 'latin1'); large.writeUInt32BE(0, 8); large.writeUInt32BE(21, 12); large.write('abcde', 16, 'latin1');
  const r1 = sanitizeVideo(Buffer.concat([ftyp('qt  '), box('wide'), box('moov', box('mvhd', v1), trak()), large, box('skip', 'x')]));
  assert.deepEqual([r1.ok, r1.durationMs], [true, 3000], '1800 / 600 s');
  const open = Buffer.concat([box('mdat'), Buffer.from('to the end')]); open.writeUInt32BE(0, 0);
  const r2 = sanitizeVideo(Buffer.concat([ftyp('mp42'), box('moov', mvhd(1000, 1), trak()), box('free'), open]));
  assert.deepEqual([r2.ok, r2.durationMs], [true, 1]);
});

test('MSGR-23.13: anything that is not an admitted video container is refused WHOLE, with the reason', () => {
  const moov = (...extra) => box('moov', mvhd(1000, 5000), trak(), ...extra);
  const mdat = box('mdat', 'x');
  const deep = (n) => (n === 0 ? box('tkhd', Buffer.alloc(4)) : box('trak', deep(n - 1)));
  const cases = [
    ['no ftyp', Buffer.concat([moov(), mdat]), 'not-image'],
    ['an image brand (HEIF)', Buffer.concat([ftyp('heic'), moov(), mdat]), 'not-image'],
    ['too short', Buffer.from('....ftyp'), 'not-image'],
    ['a fragment (moof)', Buffer.concat([ftyp(), moov(), box('moof', 'x'), mdat]), 'unsupported'],
    ['an unknown top-level box', Buffer.concat([ftyp(), moov(), box('abcd'), mdat]), 'unsupported'],
    ['two moov', Buffer.concat([ftyp(), moov(), moov(), mdat]), 'malformed'],
    ['a second ftyp', Buffer.concat([ftyp(), ftyp(), moov(), mdat]), 'malformed'],
    ['no mdat', Buffer.concat([ftyp(), moov()]), 'malformed'],
    ['no moov', Buffer.concat([ftyp(), mdat]), 'malformed'],
    ['no trak', Buffer.concat([ftyp(), box('moov', mvhd(1000, 5000)), mdat]), 'malformed'],
    ['two mvhd', Buffer.concat([ftyp(), box('moov', mvhd(1000, 5000), mvhd(1000, 5000), trak()), mdat]), 'malformed'],
    ['a zero duration', Buffer.concat([ftyp(), box('moov', mvhd(1000, 0), trak()), mdat]), 'malformed'],
    ['a zero timescale', Buffer.concat([ftyp(), box('moov', mvhd(0, 5000), trak()), mdat]), 'malformed'],
    ['longer than videoMaxMs', Buffer.concat([ftyp(), box('moov', mvhd(1000, videoMaxMs + 1), trak()), mdat]), 'unsupported'],
    ['a box past its parent', (() => { const b = Buffer.concat([ftyp(), moov(), mdat]); b.writeUInt32BE(b.length, b.length - mdat.length); return b; })(), 'malformed'],
    ['a truncated box header', Buffer.concat([ftyp(), moov(), mdat, Buffer.from([0, 0, 0])]), 'malformed'],
    ['a size-0 box inside a container', (() => { const t = trak(); t.writeUInt32BE(0, 0); return Buffer.concat([ftyp(), box('moov', mvhd(1000, 5000), t), mdat]); })(), 'malformed'],
    ['a non-printable box type', Buffer.concat([ftyp(), moov(), box('\x00\x01\x02\x03'), mdat]), 'malformed'],
    ['an mvhd version 2', (() => { const m = mvhd(1000, 5000); m[8] = 2; return Buffer.concat([ftyp(), box('moov', m, trak()), mdat]); })(), 'unsupported'],
    ['a track with no handler', Buffer.concat([ftyp(), box('moov', mvhd(1000, 5000), box('trak', box('tkhd', Buffer.alloc(84)))), mdat]), 'malformed'],
    ['a trak nested in a trak (not walked: the outer one has no handler)', Buffer.concat([ftyp(), box('moov', mvhd(1000, 5000), deep(3)), mdat]), 'malformed'],
    ['only a timed-metadata track', Buffer.concat([ftyp(), box('moov', mvhd(1000, 5000), trak('meta')), mdat]), 'unsupported'],
  ];
  for (const [name, bytes, reason] of cases) assert.deepEqual(sanitizeVideo(bytes), { ok: false, reason }, name);
});

test('MSGR-23.13: inside the containers only the allowlisted boxes stay; any other box (known or not) becomes a zeroed `free` box', () => {
  const odd = box('abcd', 'quartz-odd-canary'), tref = box('tref', 'quartz-tref-canary'), stblOdd = box('zzzz', 'quartz-stbl-canary');
  const input = Buffer.concat([ftyp(), box('moov', mvhd(1000, 5000), odd, trak('vide', box('minf', box('vmhd', Buffer.alloc(12)), box('stbl', box('stsd', Buffer.alloc(8)), stblOdd)))),
    box('mdat', 'quartz-sample-bytes')]);
  const s = sanitizeVideo(input);
  assert.equal(s.ok, true);
  for (const canary of ['quartz-odd-canary', 'quartz-stbl-canary']) { assert.equal(has(input, canary), true, `control: ${canary}`); assert.equal(has(s.bytes, canary), false, canary); }
  for (const kept of ['mvhd', 'tkhd', 'mdhd', 'hdlr', 'vmhd', 'stsd', 'quartz-sample-bytes']) assert.equal(has(s.bytes, kept), true, `${kept} kept`);
  const t = sanitizeVideo(Buffer.concat([ftyp(), box('moov', mvhd(1000, 5000), box('trak', box('tkhd', Buffer.alloc(84)), tref, box('mdia', box('mdhd', Buffer.alloc(24)), hdlr('vide')))), box('mdat', 'x')]));
  assert.equal(t.ok, true); assert.equal(has(t.bytes, 'quartz-tref-canary'), false, 'a trak child not on its list');
});

test('MSGR-23.13: a timed-metadata track (location / telemetry) is dropped: its samples zeroed in the mdat, its trak a `free` box; the video stays', () => {
  const gps = 'quartz-telemetry-gps-canary';
  const input = mp4({ durationMs: 3000, telemetry: gps });
  const s = sanitizeVideo(input);
  assert.equal(s.ok, true);
  assert.equal(s.bytes.length, input.length);
  assert.equal(has(input, gps), true, 'control: the telemetry sample was in the mdat');
  assert.equal(has(s.bytes, gps), false, 'its sample bytes are zeroed');
  assert.equal(has(s.bytes, 'quartz-sample-bytes'), true, 'the video\'s samples are kept');
  assert.equal(Buffer.from(s.bytes).includes(Buffer.from('meta', 'latin1')), false, 'no `meta` handler survives (its trak is free)');
  assert.equal(Buffer.from(s.bytes).includes(Buffer.from('vide', 'latin1')), true, 'the video track stays');
  // A dropped track whose samples cannot be located, or lie outside an mdat, refuses the file.
  const noOffsets = box('trak', box('tkhd', Buffer.alloc(84)), box('mdia', box('mdhd', Buffer.alloc(24)), hdlr('meta'),
    box('minf', box('stbl', box('stsz', u32s(0, 4, 1)), box('stsc', u32s(0, 1, 1, 1, 1))))));
  assert.deepEqual(sanitizeVideo(mp4({ extra: noOffsets })), { ok: false, reason: 'unsupported' });
  const outside = box('trak', box('tkhd', Buffer.alloc(84)), box('mdia', box('mdhd', Buffer.alloc(24)), hdlr('meta'),
    box('minf', box('stbl', box('stsz', u32s(0, 4, 1)), box('stsc', u32s(0, 1, 1, 1, 1)), box('stco', u32s(0, 1, 0))))));
  assert.deepEqual(sanitizeVideo(mp4({ extra: outside })), { ok: false, reason: 'malformed' }, 'offset 0 is the ftyp, not an mdat');
});

test('MSGR-23.13: the worker answers purpose \'video\' with ONLY the stripped file and duration; the main process re-derives its shape', () => {
  const input = new Uint8Array(mp4({ durationMs: 4000 }));
  const reply = prepareMedia({ v: mediaProtocol, id: 7, bytes: input, purpose: 'video' });
  assert.deepEqual(Object.keys(reply).sort(), ['id', 'ok', 'v', 'video']);
  assert.deepEqual(Object.keys(reply.video).sort(), ['bytes', 'durationMs']);
  const checked = checkVideoReply(structuredClone(reply), 7, input);
  assert.equal(checked.ok, true); assert.equal(checked.video.durationMs, 4000); assert.equal(checked.video.bytes.length, input.length);
  assert.deepEqual(prepareMedia({ v: mediaProtocol, id: 8, bytes: new Uint8Array(Buffer.from('not a video at all')), purpose: 'video' }), { v: mediaProtocol, id: 8, ok: false, reason: 'not-image' });
  assert.deepEqual(checkVideoReply({ v: mediaProtocol, id: 8, ok: false, reason: 'not-image' }, 8, input), { ok: false, reason: 'not-image' });
  const off = (patch) => checkVideoReply({ ...reply, ...patch }, 7, input);
  for (const [name, patch] of [['another id', { id: 6 }], ['another protocol', { v: 'x' }], ['top-level bytes', { bytes: input }],
    ['a shorter file', { video: { bytes: input.subarray(1), durationMs: 4000 } }], ['a longer file', { video: { bytes: new Uint8Array([...input, 0]), durationMs: 4000 } }],
    ['no ftyp', { video: { bytes: new Uint8Array(input.length), durationMs: 4000 } }], ['a zero duration', { video: { bytes: input, durationMs: 0 } }],
    ['past videoMaxMs', { video: { bytes: input, durationMs: videoMaxMs + 1 } }], ['a fractional duration', { video: { bytes: input, durationMs: 1.5 } }],
    ['an extra field', { video: { bytes: input, durationMs: 4000, url: 'x' } }], ['an unknown refusal', { ok: false, reason: 'other' }]]) assert.equal(off(patch), null, name);
  assert.equal(mirroredMaxMs, videoMaxMs, 'media-decoder.ts mirrors the worker-owned bound');
});
