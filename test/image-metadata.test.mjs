// MSGR-14.20-DESKTOP: the isolated media worker's production code (media-worker.ts prepareMedia over image-metadata.ts and
// image-decode.ts) against the controlled fixtures (fixtures/attachments/exif-fixtures.mjs), and the main process's reply
// check (media-decoder.ts). Every "metadata is gone" assertion is preceded by the same scan going red on the input.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { decodeThumbnail, thumbEdge as workerEdge } from '../dist/main/image-decode.js';
import { imageFormat, sanitizeImage } from '../dist/main/image-metadata.js';
import { checkReply, createMediaDecoder, imageKind, mediaProtocol, thumbEdge } from '../dist/main/media-decoder.js';
import { prepareMedia } from '../dist/main/media-worker.js';
import { readFile } from 'node:fs/promises';
import { inProcessMedia } from './fixtures/attachments/harness.mjs';
import { evidenceDigest, exifCases, retainedFile } from './fixtures/attachments/write-retained.mjs';
import { badCrcPng, chunk, jpegFixture, jpegLevels, jpegRgb, metadataIn, pngFixture, pngPixel, pngSize, tiffImage, truncatedJpeg } from './fixtures/attachments/exif-fixtures.mjs';

const request = (bytes, id = 7) => ({ v: mediaProtocol, id, bytes });
const pixel = (t, x, y) => Array.from(t.rgba.subarray((y * t.width + x) * 4, (y * t.width + x) * 4 + 4));

test('JPEG: every APPn (Exif GPS, XMP, ICC, IPTC), the comment and the trailer are dropped; the scan is kept byte for byte', () => {
  const input = jpegFixture();
  assert.ok(metadataIn(input).length >= 8, 'fixture: the scan sees the metadata in the input');
  const r = prepareMedia(request(input));
  assert.equal(r.ok, true);
  assert.deepEqual(metadataIn(r.bytes), [], 'no metadata byte left');
  assert.deepEqual([r.format, r.width, r.height], ['jpeg', 16, 16], 'dimensions read from the SANITIZED bytes');
  // The kept bytes: exactly the metadata-free fixture minus its JFIF APP0 (SOI 2 bytes, then APP0 = marker 2 + length 2 + 14).
  const clean = jpegFixture({ metadata: false }), afterApp0 = 2 + 18;
  assert.ok(Buffer.from(r.bytes).equals(Buffer.concat([clean.subarray(0, 2), clean.subarray(afterApp0)])), 'SOI + DQT/SOF/DHT/SOS + scan + EOI unchanged');
});

test('PNG: eXIf, tEXt, zTXt, iTXt and tIME are dropped; IHDR, pHYs, IDAT and IEND are kept with valid CRCs', () => {
  const input = pngFixture();
  assert.ok(metadataIn(input).length >= 6, 'fixture: the scan sees the metadata in the input');
  const r = prepareMedia(request(input));
  assert.equal(r.ok, true);
  assert.deepEqual(metadataIn(r.bytes), []);
  assert.deepEqual([r.format, r.width, r.height], ['png', pngSize.width, pngSize.height]);
  const types = []; for (let at = 8; at < r.bytes.length;) { const b = Buffer.from(r.bytes), len = b.readUInt32BE(at); types.push(b.toString('latin1', at + 4, at + 8)); at += 12 + len; }
  assert.deepEqual(types, ['IHDR', 'pHYs', 'IDAT', 'IEND']);
  assert.deepEqual(sanitizeImage(r.bytes).bytes, r.bytes, 'sanitizing the output again changes nothing (its CRCs verify)');
});

test('the thumbnail is decoded ONLY from the sanitized bytes and carries no metadata: the JPEG fixture\'s colours and the PNG\'s pixels come back', () => {
  const j = prepareMedia(request(jpegFixture())), p = prepareMedia(request(pngFixture()));
  assert.deepEqual([j.thumb.width, j.thumb.height, p.thumb.width, p.thumb.height], [16, 16, 8, 4], 'small pictures keep their size');
  // Each 8 x 8 luma quadrant is flat under flat chroma: its decoded colour is the JFIF conversion of that level.
  const quadrant = [[0, 0], [8, 0], [0, 8], [8, 8]];
  quadrant.forEach(([x, y], i) => assert.deepEqual(pixel(j.thumb, x + 3, y + 3).slice(0, 3).map((v, k) => Math.abs(v - jpegRgb(jpegLevels.y[i])[k]) <= 2), [true, true, true], `quadrant ${i}`));
  for (let y = 0; y < pngSize.height; y++) for (let x = 0; x < pngSize.width; x++) assert.deepEqual(pixel(p.thumb, x, y), pngPixel(x, y));
  assert.deepEqual([...metadataIn(j.thumb.rgba), ...metadataIn(p.thumb.rgba)], [], 'thumbnail bytes carry no metadata');
  // The worker decodes what it sanitized: the same thumbnail from the metadata-free input.
  assert.deepEqual(prepareMedia(request(jpegFixture({ metadata: false }))).thumb.rgba, j.thumb.rgba);
});

test('a large picture is box-filtered to a thumbnail whose long edge is thumbEdge, and the main side pins the same edge', () => {
  assert.equal(thumbEdge, workerEdge);
  // A 480 x 120 grayscale PNG (filter 0): the thumbnail is 160 x 40.
  const w = 480, h = 120, raw = Buffer.alloc(h * (1 + w));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (1 + w) + 1 + x] = x < 240 ? 0 : 255;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  const t = decodeThumbnail('png', png);
  assert.deepEqual([t.width, t.height, pixel(t, 10, 10), pixel(t, 150, 10)], [160, 40, [0, 0, 0, 255], [255, 255, 255, 255]]);
});

test('refused whole: a truncated JPEG and a PNG with a bad chunk CRC are malformed; a TIFF is an unsupported image; text is not an image', () => {
  assert.deepEqual(prepareMedia(request(truncatedJpeg())), { v: mediaProtocol, id: 7, ok: false, reason: 'malformed' });
  assert.deepEqual(prepareMedia(request(badCrcPng())), { v: mediaProtocol, id: 7, ok: false, reason: 'malformed' });
  assert.deepEqual(prepareMedia(request(tiffImage())), { v: mediaProtocol, id: 7, ok: false, reason: 'unsupported' });
  assert.deepEqual(prepareMedia(request(Buffer.from('plain text'))), { v: mediaProtocol, id: 7, ok: false, reason: 'not-image' });
  assert.deepEqual(prepareMedia({ v: 'other', id: 1, bytes: jpegFixture() }), { v: mediaProtocol, id: 1, ok: false, reason: 'malformed' }, 'an off-protocol request');
  // A JPEG whose scan never ends, an unknown critical PNG chunk: refused, never passed through.
  assert.equal(sanitizeImage(jpegFixture().subarray(0, -30)).ok, false);
  const p = pngFixture(), withCritical = Buffer.concat([p.subarray(0, 33), chunk('ZZZZ', Buffer.from('x')), p.subarray(33)]);
  assert.equal(sanitizeImage(withCritical).ok, false);
});

test('the main process tells image kinds by signature only, matching the worker', () => {
  for (const [bytes, kind] of [[jpegFixture(), 'jpeg'], [pngFixture(), 'png'], [tiffImage(), 'other'], [Buffer.from('RIFF\0\0\0\0WEBPVP8 '), 'other'],
    [Buffer.from('\0\0\0\x18ftypheic\0\0\0\0'), 'other'], [Buffer.from('%PDF-1.7'), null]]) {
    assert.equal(imageKind(bytes.subarray(0, 16)), kind);
    assert.equal(imageFormat(bytes), kind);
  }
  // MSGR-14.12-DESKTOP: a GIF goes to the worker too, where image-gif.ts (not this JPEG/PNG sanitizer) owns it.
  assert.deepEqual([imageKind(Buffer.from('GIF89a')), imageFormat(Buffer.from('GIF89a'))], ['gif', null]);
});

test('the main process uses a reply only when its shape fits the request: wrong id, longer bytes, wrong signature or an off-size thumbnail are refused', () => {
  const input = jpegFixture(), good = prepareMedia(request(input, 3));
  assert.equal(checkReply(good, 3, input).ok, true);
  assert.equal(checkReply(good, 4, input), null, 'another request\'s answer');
  assert.equal(checkReply({ ...good, bytes: Buffer.concat([good.bytes, input]) }, 3, input), null, 'more bytes than were sent');
  assert.equal(checkReply({ ...good, bytes: Buffer.from('not a jpeg at all') }, 3, input), null, 'not the declared format');
  assert.equal(checkReply({ ...good, thumb: { width: thumbEdge + 1, height: 1, rgba: new Uint8Array((thumbEdge + 1) * 4) } }, 3, input), null, 'over the edge');
  assert.equal(checkReply({ ...good, thumb: { width: 2, height: 2, rgba: new Uint8Array(15) } }, 3, input), null, 'rgba length');
  assert.equal(checkReply({ ...good, width: 0 }, 3, input), null);
  assert.equal(checkReply({ v: mediaProtocol, id: 3, ok: false, reason: 'whatever' }, 3, input), null, 'an unknown refusal');
});

test('the retained EXIF case evidence (retained/exif-cases.json) proves the CURRENT sources and re-derives case for case', async () => {
  const retained = JSON.parse(await readFile(retainedFile, 'utf8'));
  assert.equal(retained.sourceDigest, await evidenceDigest(), 'a sanitizer/decoder/fixture change needs a fresh `npm run attachments:evidence`');
  assert.deepEqual(retained.cases, exifCases(prepareMedia), 'every retained outcome is what the production worker code gives now');
  const byCase = Object.fromEntries(retained.cases.map((c) => [c.case, c]));
  for (const name of ['jpeg-exif-gps-xmp-iptc-icc-comment-trailer', 'png-exif-text-ztxt-itxt-time']) {
    const c = byCase[name];
    assert.ok(c.input.metadata.length > 0 && c.output.metadata.length === 0 && c.thumb.metadata.length === 0, `${name}: metadata in, none out`);
  }
  assert.deepEqual(['jpeg-truncated', 'png-bad-crc', 'tiff-unsupported', 'not-an-image'].map((n) => byCase[n].reason), ['malformed', 'malformed', 'unsupported', 'not-image']);
});

test('the decoder client: a worker exit, a hang (timer port) and a garbled reply each reject, and the next request runs in a fresh worker', async () => {
  const worker = inProcessMedia(); let fire = null;
  const media = createMediaDecoder(worker.spawn, { timer: (fn) => { fire = fn; return () => { fire = null; }; } });
  try {
    worker.state.fault = 'exit';
    await assert.rejects(media.prepare(jpegFixture()), /exited/);
    worker.state.fault = 'garble';
    await assert.rejects(media.prepare(jpegFixture()), /refused/);
    worker.state.fault = 'hang';
    const hung = media.prepare(jpegFixture());
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(typeof fire, 'function', 'the request is bounded by the timer');
    fire();
    await assert.rejects(hung, /timed out/);
    const ok = await media.prepare(pngFixture());
    assert.deepEqual([ok.ok, worker.state.spawned], [true, 4], 'each failure cost its worker; the next request forked a new one');
  } finally { media.stop(); }
});
