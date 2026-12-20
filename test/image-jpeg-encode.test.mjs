// MSGR-6.15-DESKTOP: the baseline JFIF encoder the media worker uses to turn a PNG group photo into the JPEG avatar. Proven by
// round-tripping through the repo's own decoder, the sanitizer's acceptance and a structural read of the stream (SOF0 baseline, JFIF
// only, EOI terminated); an independent decoder is the attended manual check (docs/manual-tests.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeRendition } from '../dist/main/image-decode.js';
import { sanitizeImage } from '../dist/main/image-metadata.js';

// Loaded dynamically so a base without the encoder still loads this file (the retained pre-fix red run): each test then fails on its own.
const { avatarQuality, encodeJpeg } = await import('../dist/main/image-jpeg-encode.js').catch(() => ({ avatarQuality: 0, encodeJpeg() { throw new Error('no encoder in this build'); } }));

const picture = (w, h, alpha = () => 255) => {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.set([Math.round((x / w) * 255), Math.round((y / h) * 255), (x * 7 + y * 3) % 256, alpha(x, y)], (y * w + x) * 4);
  return rgba;
};
const psnr = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += (a[i] - b[i]) ** 2; return 10 * Math.log10((255 * 255) / (sum / ((a.length / 4) * 3) || 1e-9)); };
const markers = (jpeg) => { const out = []; for (let at = 2; at + 4 <= jpeg.length && jpeg[at] === 0xff; ) { out.push(jpeg[at + 1]); if (jpeg[at + 1] === 0xda) break; at += 2 + ((jpeg[at + 2] << 8) | jpeg[at + 3]); } return out; };

test('MSGR-6.15 encoder: a baseline JFIF (SOF0, JFIF APP0 only, EOI) that the sanitizer accepts and the decoder reads back within a PSNR bound', () => {
  for (const [w, h] of [[37, 21], [8, 8], [1, 1], [160, 90], [3, 200]]) {
    const rgba = picture(w, h), jpeg = encodeJpeg(w, h, rgba);
    assert.deepEqual([...jpeg.subarray(0, 4)], [0xff, 0xd8, 0xff, 0xe0], `${w}x${h}: SOI then the JFIF segment`);
    assert.deepEqual([...jpeg.subarray(-2)], [0xff, 0xd9], 'EOI terminated');
    const kinds = markers(jpeg);
    assert.ok(kinds.includes(0xc0) && !kinds.includes(0xc2), 'SOF0 baseline, never progressive');
    assert.deepEqual(kinds.filter((m) => m >= 0xe0 && m <= 0xef || m === 0xfe), [0xe0], 'APP0 (JFIF) and nothing else: no Exif, no ICC, no comment');
    const s = sanitizeImage(jpeg);
    assert.equal(s.ok, true); assert.deepEqual([s.format, s.width, s.height], ['jpeg', w, h]);
    const back = decodeRendition('jpeg', jpeg, 1600);
    assert.deepEqual([back.width, back.height], [w, h]);
    if (w * h >= 64 && w > 1) assert.ok(psnr(rgba, back.rgba) > 28, `${w}x${h}: PSNR ${psnr(rgba, back.rgba).toFixed(1)} dB at quality ${avatarQuality}`);
  }
});

test('MSGR-6.15 encoder: deterministic, and transparent pixels are composited over white', () => {
  const rgba = picture(16, 16);
  assert.ok(Buffer.from(encodeJpeg(16, 16, rgba)).equals(Buffer.from(encodeJpeg(16, 16, rgba))), 'the same pixels give the same bytes');
  const clear = new Uint8Array(16 * 16 * 4); // every pixel RGBA 0,0,0,0: black stored, fully transparent
  const back = decodeRendition('jpeg', encodeJpeg(16, 16, clear), 1600);
  for (let i = 0; i < back.rgba.length; i += 4) assert.ok(back.rgba[i] > 245 && back.rgba[i + 1] > 245 && back.rgba[i + 2] > 245, 'white, not the stored black');
  const half = decodeRendition('jpeg', encodeJpeg(8, 8, picture(8, 8, () => 0)), 1600);
  assert.ok(half.rgba[0] > 245, 'alpha 0 wins over any stored colour');
});

test('MSGR-6.15 encoder: refuses a size that does not fit its pixels', () => {
  assert.throws(() => encodeJpeg(2, 2, new Uint8Array(15)), /jpeg encode refused/);
  assert.throws(() => encodeJpeg(0, 2, new Uint8Array(0)), /jpeg encode refused/);
  assert.throws(() => encodeJpeg(70_000, 1, new Uint8Array(70_000 * 4)), /jpeg encode refused/);
});

test('MSGR-6.15 encoder: media-worker.ts is its ONLY importer (it runs in the isolated worker, never in main or the renderer)', async () => {
  const { readdir } = await import('node:fs/promises');
  const hits = [];
  for (const dir of ['src/main', 'src/renderer', 'src/preload']) for (const f of await readdir(new URL(`../${dir}/`, import.meta.url))) {
    if (!/\.(ts|js|cjs)$/.test(f)) continue;
    if ((await readFile(new URL(`../${dir}/${f}`, import.meta.url), 'utf8')).includes('image-jpeg-encode')) hits.push(`${dir}/${f}`);
  }
  assert.deepEqual(hits.sort(), ['src/main/media-worker.ts']);
});
