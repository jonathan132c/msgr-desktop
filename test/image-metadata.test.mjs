// MSGR-14.20-DESKTOP: the isolated media worker's production code (media-worker.ts prepareMedia over image-metadata.ts and
// image-decode.ts) against the controlled fixtures (fixtures/attachments/exif-fixtures.mjs), and the main process's reply
// check (media-decoder.ts). Every "metadata is gone" assertion is preceded by the same scan going red on the input.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { getEventListeners } from 'node:events';
import { decodeThumbnail, thumbEdge as workerEdge } from '../dist/main/image-decode.js';
import { imageFormat, sanitizeImage } from '../dist/main/image-metadata.js';
import { checkReply, createMediaDecoder, imageKind, kindPrefix, mediaProtocol, thumbEdge } from '../dist/main/media-decoder.js';
import { prepareMedia } from '../dist/main/media-worker.js';
import { readFile } from 'node:fs/promises';
import { heldBoundary, inProcessMedia } from './fixtures/attachments/harness.mjs';
import { animatedGif } from './fixtures/attachments/gif-fixtures.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { evidenceDigest, exifCases, retainedFile } from './fixtures/attachments/write-retained.mjs';
import { badCrcPng, chunk, jpegFixture, jpegLevels, jpegRgb, metadataIn, pngFixture, pngPixel, pngSize, tiffImage, truncatedJpeg } from './fixtures/attachments/exif-fixtures.mjs';

// Re-encoded bytes depend on the platform's zlib (the retained evidence is produced on macOS; hosted CI is Linux):
// compare byte-exact on darwin, and everything but the encoder's bytes/sha256 elsewhere.
const encoderNeutral = (v) => (process.platform === 'darwin' ? v : JSON.parse(JSON.stringify(v, (k, x) => (k === 'bytes' || k === 'sha256' ? undefined : x))));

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
  assert.deepEqual(encoderNeutral(retained.cases), encoderNeutral(exifCases(prepareMedia)), 'every retained outcome is what the production worker code gives now');
  const byCase = Object.fromEntries(retained.cases.map((c) => [c.case, c]));
  for (const name of ['jpeg-exif-gps-xmp-iptc-icc-comment-trailer', 'png-exif-text-ztxt-itxt-time']) {
    const c = byCase[name];
    assert.ok(c.input.metadata.length > 0 && c.output.metadata.length === 0 && c.thumb.metadata.length === 0, `${name}: metadata in, none out`);
  }
  assert.deepEqual(['jpeg-truncated', 'png-bad-crc', 'tiff-unsupported', 'not-an-image'].map((n) => byCase[n].reason), ['malformed', 'malformed', 'unsupported', 'not-image']);
});

test('the decoder client: a worker exit, a hang (timer port) and a garbled reply each reject, and the next request runs in a fresh worker', async () => {
  const worker = inProcessMedia(), armed = heldBoundary('worker failure deadline'); let fire = null;
  const media = createMediaDecoder(worker.spawn, { timer: (fn) => { fire = fn; void armed.enter(fn); return () => { fire = null; }; } });
  try {
    worker.state.fault = 'exit';
    await assert.rejects(media.prepare(jpegFixture()), /exited/);
    worker.state.fault = 'garble';
    await assert.rejects(media.prepare(jpegFixture()), /refused/);
    worker.state.fault = 'hang';
    const hung = media.prepare(jpegFixture());
    await armed.reached(3);
    assert.equal(typeof fire, 'function', 'the request is bounded by the timer');
    fire();
    await assert.rejects(hung, /timed out/);
    const ok = await media.prepare(pngFixture());
    assert.deepEqual([ok.ok, worker.state.spawned], [true, 4], 'each failure cost its worker; the next request forked a new one');
  } finally { media.stop(); }
});

/** Controlled channel with real worker replies; arrivals and timer callbacks have their own bounded signals. */
function controlledDecoder() {
  const posted = heldBoundary('decoder post'), deadlines = heldBoundary('decoder deadline armed'), channels = [];
  const media = createMediaDecoder(() => {
    const c = { messages: [], exits: [], killed: false,
      post(r) { if (c.throwPost) throw new Error('fixture post failure'); c.request = r; void posted.enter({ c, r }); },
      onMessage(fn) { c.messages.push(fn); }, onExit(fn) { c.exits.push(fn); }, kill() { c.killed = true; },
      reply(r = prepareMedia(c.request)) { for (const fn of c.messages) fn(r); return r; },
      exit() { for (const fn of c.exits) fn(); },
    };
    channels.push(c); return c;
  }, { timer: (fn) => {
    const deadline = { fn, cancelled: false, fired: false, fire() { this.fired = true; fn(); } };
    void deadlines.enter(deadline); return () => { deadline.cancelled = true; };
  } });
  return { media, posted, deadlines, channels };
}

test('MSGR-11.130 R5 queued decoder abort removes its FIFO entry/listener and releases frame admission; running cancellation drains without restart', async () => {
  const f = controlledDecoder(), firstAbort = new AbortController(), queuedAbort = new AbortController();
  const firstInput = animatedGif(), secondInput = animatedGif();
  let first, second, next;
  try {
    first = f.media.frames(firstInput, firstAbort.signal); const rejectedFirst = assert.rejects(first, /cancelled/);
    await f.posted.reached();
    second = f.media.frames(secondInput, queuedAbort.signal); const rejectedSecond = assert.rejects(second, /cancelled/);
    await assert.rejects(f.media.frames(animatedGif()), /busy/, 'active + queued jobs are bounded');
    queuedAbort.abort(); await rejectedSecond;
    assert.equal(f.posted.entries.length, 1, 'aborted queued input never posted');
    firstAbort.abort();
    const nextAbort = new AbortController();
    next = f.media.frames(animatedGif(), nextAbort.signal);
    await assert.rejects(f.media.frames(animatedGif()), /busy/, 'active cancellation keeps its reservation until drain');
    const discarded = f.channels[0].reply();
    await rejectedFirst;
    assert.ok(discarded.frames.rgba.every((v) => v === 0), 'obsolete decoded pixels zeroed');
    await f.posted.reached(2);
    assert.equal(f.channels.length, 1, 'running cancellation reuses its worker');
    // A delayed duplicate of the old request cannot satisfy or break the current one.
    f.channels[0].reply(discarded);
    f.channels[0].reply();
    assert.equal((await next).ok, true);
    for (const a of [firstAbort, queuedAbort, nextAbort]) assert.equal(getEventListeners(a.signal, 'abort').length, 0, 'terminal listeners released');
    assert.ok(f.deadlines.entries.every((d) => d.cancelled && !d.fired));
    assert.ok(firstInput.some((v) => v !== 0), 'input remains caller-owned until its promise settles');
  } finally { f.media.stop(); await Promise.allSettled([first, second, next]); firstInput.fill(0); secondInput.fill(0); }
});

test('MSGR-11.130 R5 decoder input admission rejects oversized and pre-aborted GIFs before retaining or posting them', async () => {
  const f = controlledDecoder(), abort = new AbortController(); abort.abort();
  try {
    await assert.rejects(f.media.frames(animatedGif(), abort.signal), /cancelled/);
    await assert.rejects(f.media.frames(new Uint8Array(32 * 1_048_576 + 1)), /busy/);
    assert.equal(f.posted.entries.length, 0);
    const valid = f.media.frames(animatedGif());
    await f.posted.reached(); f.channels[0].reply(); assert.equal((await valid).ok, true);
  } finally { f.media.stop(); }
});

for (const fault of ['timeout', 'exit', 'malformed', 'stop']) {
  test(`MSGR-11.130 R5 decoder ${fault} is terminal, settles queued work and releases admission`, async () => {
    const f = controlledDecoder(), activeAbort = new AbortController(), queuedAbort = new AbortController(); let active, queued;
    try {
      active = f.media.frames(animatedGif(), activeAbort.signal);
      const activeRejected = assert.rejects(active, fault === 'timeout' ? /timed out/ : fault === 'exit' ? /exited/ : fault === 'malformed' ? /refused/ : /stopped/);
      await f.posted.reached(); await f.deadlines.reached();
      queued = f.media.frames(animatedGif(), queuedAbort.signal);
      const queuedStopped = fault === 'stop' ? assert.rejects(queued, /stopped/) : null;
      const old = f.channels[0], deadline = f.deadlines.entries[0];
      if (fault === 'timeout') deadline.fire();
      if (fault === 'exit') old.exit();
      if (fault === 'malformed') old.reply({ v: mediaProtocol, id: old.request.id, ok: true, frames: { width: 999 } });
      if (fault === 'stop') f.media.stop();
      await activeRejected;
      assert.equal(deadline.cancelled, true);
      assert.equal(deadline.fired, fault === 'timeout', 'stop/exit/cancel never simulate timer expiry');
      if (fault === 'stop') { await queuedStopped; await assert.rejects(f.media.frames(animatedGif()), /stopped/); }
      else {
        await f.posted.reached(2);
        f.channels.at(-1).reply();
        assert.equal((await within(queued, 'next decoder FIFO request', 20000)).ok, true);
        // Replies from a killed/old channel are ignored and erased.
        const stale = prepareMedia(old.request); old.reply(stale);
        assert.ok(stale.frames.rgba.every((v) => v === 0));
      }
      for (const a of [activeAbort, queuedAbort]) assert.equal(getEventListeners(a.signal, 'abort').length, 0, `${fault}: listener released`);
    } finally { f.media.stop(); await Promise.allSettled([active, queued]); }
  });
}

test('MSGR-11.130 R5 throwing post settles its request, detaches cancellation and lets the next FIFO job fork', async () => {
  let failPost = true;
  const posted = heldBoundary('post failure recovery');
  const media = createMediaDecoder(() => {
    const listeners = [];
    return { onMessage(fn) { listeners.push(fn); }, onExit() {}, kill() {}, post(r) {
      if (failPost) { failPost = false; throw new Error('fixture post failure'); }
      void posted.enter(r); queueMicrotask(() => { for (const fn of listeners) fn(prepareMedia(r)); });
    } };
  });
  try {
    await assert.rejects(media.frames(animatedGif()), /unavailable/);
    const next = media.frames(animatedGif()); await posted.reached(); assert.equal((await next).ok, true);
  } finally { media.stop(); }
});

// MSGR-11.83-DESKTOP (review nits of MSGR-14.20-DESKTOP). N1: the one kept APPn, a real 14-byte APP14 "Adobe" segment.
const app14 = (payload) => Buffer.concat([Buffer.from([0xff, 0xee, 0x00, payload.length + 2]), payload]);
/** "Adobe", version 100, flags0 0, flags1 0, transform 1 (YCbCr): the segment Adobe encoders write. */
const adobePayload = Buffer.from([0x41, 0x64, 0x6f, 0x62, 0x65, 0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x01]);
const withSegment = (segment) => { const clean = jpegFixture({ metadata: false }); return Buffer.concat([clean.subarray(0, 2), segment, clean.subarray(2)]); };

test('MSGR-11.83 N1 a real APP14 Adobe segment (length 14) survives sanitizing verbatim; any other APP14 is still dropped', () => {
  const adobe = app14(adobePayload), r = sanitizeImage(withSegment(adobe));
  assert.equal(r.ok, true);
  assert.ok(Buffer.from(r.bytes).includes(adobe), 'the Adobe colour-transform segment is kept byte for byte');
  // Only the JFIF APP0 (marker 2 + length 2 + 14) went: SOI, the Adobe segment, then the clean fixture's tables, scan and EOI.
  const expected = Buffer.concat([Buffer.from([0xff, 0xd8]), adobe, jpegFixture({ metadata: false }).subarray(2 + 18)]);
  assert.ok(Buffer.from(r.bytes).equals(expected), 'nothing else moved');
  // Controls: a 15-byte APP14 (one byte too long), a 13-byte one and a non-Adobe identifier are still dropped.
  for (const [name, payload] of [['long', Buffer.concat([adobePayload, Buffer.from([0])])], ['short', adobePayload.subarray(0, 11)],
    ['other id', Buffer.from([0x41, 0x64, 0x6f, 0x62, 0x66, ...adobePayload.subarray(5)])]]) {
    const seg = app14(payload), out = sanitizeImage(withSegment(seg));
    assert.equal(out.ok, true, name);
    assert.ok(!Buffer.from(out.bytes).includes(seg), `${name}: dropped`);
  }
});

// N3: Exif-capable containers the 16-byte signature can decide. Every vector is classified by BOTH duplicated lists (the
// main-process gate media-decoder.ts imageKind and the worker's image-metadata.ts imageFormat), so the two cannot drift.
const ftyp = (brand, compatible = 'mif1heic') => Buffer.concat([Buffer.from([0, 0, 0, 16 + compatible.length]), Buffer.from(`ftyp${brand}`, 'latin1'), Buffer.alloc(4), Buffer.from(compatible, 'latin1')]);
const msgr1183Vectors = Object.freeze([
  ...['heif', 'mif2', 'avio', 'jxl '].map((brand) => [`ftyp ${brand}`, ftyp(brand), 'other', true]),
  ['JPEG XL codestream', Buffer.from([0xff, 0x0a, 0xfa, 0x7f, 0x01, 0x90, 0x08, 0x06, 0x01, 0x00, 0x48, 0x00, 0x4b, 0x00, 0x2a, 0x00]), 'other', true],
  ['JPEG XL container', Buffer.from([0, 0, 0, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a, 0, 0, 0, 0x14]), 'other', true],
  // Controls: classifications that must not move.
  ...['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis'].map((brand) => [`ftyp ${brand}`, ftyp(brand), 'other', false]),
  ['ftyp mp42 (video)', ftyp('mp42', 'isommp42'), null, false], ['ftyp isom', ftyp('isom', 'mp41avc1'), null, false],
  ['TIFF', Buffer.from([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]), 'other', false], ['WebP', Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1'), 'other', false],
  ['PDF', Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1'), null, false], ['FF 0B', Buffer.from([0xff, 0x0b, 0, 0]), null, false],
]);

test('MSGR-11.83 N3 HEIF brands heif / mif2 / avio, JPEG XL (codestream and container) are Exif-capable `other` in BOTH signature lists', () => {
  for (const [name, bytes, kind, added] of msgr1183Vectors) {
    const label = `${name}${added ? ' (added)' : ''}`;
    assert.equal(imageKind(bytes.subarray(0, kindPrefix)), kind, `media-decoder imageKind: ${label}`);
    assert.equal(imageFormat(bytes), kind, `image-metadata imageFormat: ${label}`);
    if (kind === 'other') assert.deepEqual(sanitizeImage(bytes), { ok: false, reason: 'unsupported' }, `${label}: the worker refuses it too`);
  }
  // The two lists agree on every vector and on the existing image fixtures (no behavior change for those).
  for (const bytes of [jpegFixture(), pngFixture(), animatedGif(), tiffImage(), ...msgr1183Vectors.map((v) => v[1])]) {
    const main = imageKind(bytes.subarray(0, kindPrefix));
    assert.equal(main === 'gif' ? null : main, imageFormat(bytes), 'imageKind and imageFormat agree (GIF is image-gif.ts\'s, not this list\'s)');
  }
});

// N6 (review round 1, nit 1): an ISO-BMFF file that only its COMPATIBLE brands name as HEIF / AVIF / JPEG XL is still an
// Exif-capable image: both lists read the ftyp box's compatible brands (bounded by the box size and, in the main process,
// kindPrefix), not only the major brand. A brand past the box's declared size is never read; a video's brands stay a plain file.
test('MSGR-11.83 N6 an ftyp box whose compatible brands alone name HEIF / AVIF / JPEG XL is `other` in BOTH signature lists', () => {
  const tail = Buffer.alloc(64, 5);
  const cases = [
    ['compatible mif1', Buffer.concat([ftyp('isom', 'mp41mif1'), tail]), 'other'],
    ['compatible avif', Buffer.concat([ftyp('mp42', 'isomavif'), tail]), 'other'],
    ['compatible heic, 6th brand', Buffer.concat([ftyp('qt  ', 'isommp41mp42avc1iso2heic'), tail]), 'other'],
    ['compatible jxl', Buffer.concat([ftyp('isom', 'jxl '), tail]), 'other'],
    // Controls: a video's brands; a HEIF brand just PAST the box's declared size is not a compatible brand.
    ['video brands', Buffer.concat([ftyp('mp42', 'isommp42avc1'), tail]), null],
    ['brand past the box', Buffer.concat([ftyp('isom', 'mp41'), Buffer.from('mif1', 'latin1'), tail]), null],
  ];
  assert.ok(kindPrefix >= 16 + 24, 'kindPrefix reaches past the first compatible brands');
  for (const [name, bytes, kind] of cases) {
    assert.equal(imageKind(bytes.subarray(0, kindPrefix)), kind, `media-decoder imageKind: ${name}`);
    assert.equal(imageFormat(bytes), kind, `image-metadata imageFormat: ${name}`);
    if (kind === 'other') assert.deepEqual(sanitizeImage(bytes), { ok: false, reason: 'unsupported' }, `${name}: the worker refuses it too`);
  }
});
