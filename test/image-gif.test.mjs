// MSGR-14.12-DESKTOP: the isolated media worker's PRODUCTION GIF code (media-worker.ts prepareMedia over image-gif.ts) against
// the byte-built fixtures (fixtures/attachments/gif-fixtures.mjs, whose LZW encoder is written independently of the decoder),
// and the main process's signature routing and reply re-derivation (media-decoder.ts imageKind / checkReply / checkFramesReply).
// Every "gone" scan is first asserted RED on the input. R1 (named regression): before this ticket imageKind() of a GIF was
// null, so a GIF went around the worker as a plain file; the retained pre-fix run is fixtures/gif/retained/prefix-red-gif.log.
import test from 'node:test';
import assert from 'node:assert/strict';
// Namespace / guarded imports, so this suite also LOADS against the pre-fix build (its red run is retained): there image-gif.js
// does not exist and the GIF exports are undefined, and each test fails on its own assertion.
import * as decoder from '../dist/main/media-decoder.js';
import { prepareMedia } from '../dist/main/media-worker.js';
import { readFile } from 'node:fs/promises';
import { animatedGif, badGifs, compositeGif, frameColors, framePixels, gif, gifDelays, gifMetadataIn, gifSize, hasPostEoi, interlacedGif, lzwEncode, noEoiGif, postEoiCases, previousGif, stillGif } from './fixtures/attachments/gif-fixtures.mjs';
import { evidenceDigest, gifCases, retainedFile, schema, ticket } from './fixtures/gif/write-retained.mjs';
import { inProcessMedia } from './fixtures/attachments/harness.mjs';

const gifModule = await import('../dist/main/image-gif.js').catch(() => ({}));
const { animBudget, animEdge, checkFramesReply = () => null, checkReply, gifMaxFrames, imageKind, maxDelayMs, maxPlays, minDelayMs } = decoder;
const v = 'msgr-media-decode/1';
const ask = (bytes, purpose) => prepareMedia({ v, id: 7, bytes: new Uint8Array(bytes), ...(purpose ? { purpose } : {}) });
const rgbaOf = (colors) => Buffer.concat(colors.map((c) => Buffer.from(c.length === 4 ? c : [...c, 255])));
const within = (promise, name) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${name}: no signal within 5000 ms`)), 5000); })])
    .finally(() => clearTimeout(timer));
};

for (const c of postEoiCases()) {
  test(`MSGR-11.129 post-EOI worker: ${c.name} strips payload and unused bits through prepareMedia`, () => {
    const before = Buffer.from(c.input);
    assert.equal(hasPostEoi(c.input), true, 'canary is present in the source image-data chain');
    assert.equal(hasPostEoi(c.expected), false, 'independently built expected output has no canary');
    const r = ask(c.input);
    assert.deepEqual([r.ok, r.format, r.width, r.height], [true, 'gif', c.width, c.height]);
    assert.deepEqual(Buffer.from(r.bytes), c.expected, 'exact retained prefix, segmentation, zero padding, terminator and following frames');
    assert.equal(hasPostEoi(r.bytes), false);
    const direct = gifModule.sanitizeGif(c.input);
    assert.equal(direct.ok, true);
    assert.deepEqual(Buffer.from(direct.bytes), c.expected);
    assert.deepEqual(Buffer.from(gifModule.sanitizeGif(r.bytes).bytes), c.expected, 'idempotent');
    assert.deepEqual(Buffer.from(ask(r.bytes).bytes), c.expected, 'worker output is idempotent too');
    assert.deepEqual(c.input, before, 'sanitization never mutates the caller\'s bytes');
    assert.deepEqual([r.thumb.width, r.thumb.height], [c.width, c.height]);
    assert.deepEqual(Buffer.from(r.thumb.rgba), c.rgba.subarray(0, c.width * c.height * 4));
    const frames = ask(c.input, 'frames');
    assert.deepEqual([frames.ok, 'bytes' in frames, frames.frames.width, frames.frames.height, frames.frames.delays, frames.frames.plays],
      [true, false, c.width, c.height, c.delays, c.plays]);
    assert.deepEqual(Buffer.from(frames.frames.rgba), c.rgba, 'all independent expected pixels survive');
    const view = ask(c.input, 'view');
    assert.deepEqual([view.ok, 'bytes' in view, view.view.width, view.view.height], [true, false, c.width, c.height]);
    assert.deepEqual(Buffer.from(view.view.rgba), c.rgba.subarray(0, c.width * c.height * 4));
  });
}

test('MSGR-11.129 complete pixels without EOI retain the existing tolerance and bytes', () => {
  const input = noEoiGif(), r = ask(input);
  assert.equal(r.ok, true);
  assert.deepEqual(Buffer.from(r.bytes), input);
  const frames = ask(input, 'frames').frames;
  assert.deepEqual([frames.width, frames.height, frames.delays, frames.plays], [1, 1, [100], 1]);
  assert.deepEqual(Buffer.from(frames.rgba), rgbaOf([frameColors[0]]));
});

test('MSGR-11.129 unused final-byte bits alone are zeroed even when no trailing byte exists', () => {
  const frame = { w: 1, h: 1, data: [0x4c, 0xff] }, input = gif({ width: 1, height: 1, loop: null, frames: [frame] });
  const expected = gif({ width: 1, height: 1, loop: null, frames: [{ ...frame, data: [0x4c, 0x01] }] });
  assert.deepEqual(Buffer.from(ask(input).bytes), expected);
});

for (const purpose of ['prepare', 'frames']) for (const [fault, message] of [
  ['exit', 'media worker exited'], ['garble', 'media reply refused'], ['deadline', 'media worker timed out'], ['stop', 'media decoder stopped']]) {
  test(`MSGR-11.129 ${purpose}: ${fault} rejects with its own cause and never falls back to original GIF bytes`, async () => {
    const worker = inProcessMedia();
    let armed;
    const deadlineArmed = new Promise((resolve) => { armed = resolve; });
    const media = decoder.createMediaDecoder(worker.spawn, { timer: (fn) => { armed(fn); return () => {}; } });
    const c = postEoiCases()[0];
    try {
      worker.state.fault = fault === 'deadline' || fault === 'stop' ? 'hang' : fault;
      // Observe rejection before firing the fake deadline/stop. Both use the timer's own armed signal, never a fixed sleep.
      const rejected = assert.rejects(media[purpose](new Uint8Array(c.input)), { message });
      const fire = await within(deadlineArmed, `${purpose}: deadline armed`);
      if (fault === 'deadline') fire();
      if (fault === 'stop') media.stop();
      await within(rejected, `${purpose}: ${fault} settled`);
      if (fault === 'stop') {
        await assert.rejects(media[purpose](new Uint8Array(c.input)), { message: 'media decoder stopped' });
        assert.equal(worker.state.spawned, 1);
      } else {
        const next = await within(media[purpose](new Uint8Array(c.input)), `${purpose}: fresh worker reply`);
        assert.equal(next.ok, true);
        assert.equal(worker.state.spawned, 2, 'the failed worker is replaced');
        if (purpose === 'prepare') assert.deepEqual(Buffer.from(next.bytes), c.expected);
        else {
          assert.equal('bytes' in next, false);
          assert.deepEqual(Buffer.from(next.frames.rgba), c.rgba);
        }
      }
    } finally { media.stop(); }
  });
}

test('R1: imageKind() routes GIF87a and GIF89a by signature to the worker (pre-fix: null, a plain file)', () => {
  assert.equal(imageKind(animatedGif().subarray(0, 16)), 'gif');
  assert.equal(imageKind(stillGif().subarray(0, 16)), 'gif');
  assert.equal(imageKind(Buffer.from('GIF88a....')), null, 'only the two published versions');
  assert.equal(imageKind(Buffer.from('GIF8')), null, 'a prefix too short to tell is not a GIF');
});

test('sanitized: the comment, XMP, ICC and plain-text extensions and the bytes after the trailer are gone (each scan red on the input first); frames, delays and the loop stay', () => {
  const input = animatedGif();
  assert.deepEqual(gifMetadataIn(input), ['comment', 'xmp', 'icc', 'text', 'trailer'], 'canary: the input carries every metadata block');
  const r = ask(input);
  assert.deepEqual([r.ok, r.format, r.width, r.height], [true, 'gif', gifSize.width, gifSize.height]);
  assert.deepEqual(gifMetadataIn(r.bytes), []);
  assert.equal(Buffer.from(r.bytes).subarray(0, 6).toString('latin1'), 'GIF89a');
  assert.ok(Buffer.from(r.bytes).includes(Buffer.from('NETSCAPE2.0')), 'the looping block is kept');
  assert.equal(r.bytes.at(-1), 0x3b, 'ends at its trailer');
  assert.ok(r.bytes.length < input.length);
  // The sanitized bytes are exactly what the same frames without any metadata encode to: nothing else was added or lost.
  assert.ok(Buffer.from(r.bytes).equals(animatedGif({ metadata: false })));
  assert.ok(Buffer.from(gifModule.sanitizeGif(r.bytes).bytes).equals(Buffer.from(r.bytes)), 'sanitizing twice changes nothing');
});

test('the thumbnail and the viewer rendition are the FIRST frame, decoded from the sanitized bytes', () => {
  const r = ask(animatedGif());
  assert.deepEqual([r.thumb.width, r.thumb.height], [4, 4]);
  assert.ok(Buffer.from(r.thumb.rgba).equals(framePixels(0)));
  const view = ask(animatedGif(), 'view');
  assert.deepEqual([view.ok, 'bytes' in view, view.view.width], [true, false, 4]);
  assert.ok(Buffer.from(view.view.rgba).equals(framePixels(0)));
});

test('frames: every frame composited at its own delay, the NETSCAPE loop forever as plays 0, no image bytes in the answer', () => {
  const r = ask(animatedGif(), 'frames');
  assert.deepEqual([r.ok, 'bytes' in r, r.frames.width, r.frames.height, r.frames.delays, r.frames.plays], [true, false, 4, 4, [...gifDelays], 0]);
  assert.ok(Buffer.from(r.frames.rgba).equals(Buffer.concat([0, 1, 2].map(framePixels))), 'frame k is colour k, measured');
  assert.equal(checkFramesReply(r, 7).ok, true, 'the main process accepts the worker\'s real answer');
  assert.equal(ask(animatedGif({ loop: 2 }), 'frames').frames.plays, 3, 'a finite count n plays n + 1 times');
  assert.equal(ask(gif({ loop: null, frames: [{ w: 4, h: 4, indices: new Array(16).fill(1) }] }), 'frames').frames.plays, 1, 'no looping block: once');
  assert.equal(ask(stillGif(), 'frames').frames.delays.length, 1);
});

test('decoder: GIF87a without extensions, interlaced rows, transparency over a disposal-to-background frame', () => {
  const still = ask(stillGif(), 'frames').frames;
  assert.deepEqual([still.width, still.height, still.plays], [4, 2, 1]);
  const [red, , blue] = frameColors;
  assert.ok(Buffer.from(still.rgba).equals(rgbaOf([red, red, blue, blue, red, red, blue, blue])));
  const rows = ask(interlacedGif(), 'frames').frames;
  assert.ok(Buffer.from(rows.rgba).equals(rgbaOf(Array.from({ length: 8 }, (_, y) => frameColors[y % 3]))), 'display order, not decode order');
  const c = ask(compositeGif(), 'frames').frames, frame = (k) => Buffer.from(c.rgba).subarray(k * 64, (k + 1) * 64), px = (k, x, y) => [...frame(k).subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];
  assert.deepEqual([px(1, 1, 1), px(1, 2, 1), px(1, 0, 0)], [[...frameColors[1], 255], [...red, 255], [...red, 255]], 'index 0 transparent: frame 1 shows through');
  assert.deepEqual([px(2, 1, 1), px(2, 2, 2), px(2, 0, 0), px(2, 3, 3)], [[0, 0, 0, 0], [0, 0, 0, 0], [...blue, 255], [...red, 255]], 'disposal 2 cleared its rect before frame 3');
  assert.equal(c.plays, 3);
});

test('decoder: a 128 x 128 frame over a 256-colour palette whose LZW table fills and clears many times decodes to exactly its pixels', () => {
  const colors = Array.from({ length: 256 }, (_, i) => [i, 255 - i, (i * 7) & 0xff]);
  let seed = 12345;
  const indices = Array.from({ length: 128 * 128 }, () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % 7 === 0 ? (seed >> 8) & 0xff : (seed >> 16) & 0x0f; });
  const bytes = gif({ width: 128, height: 128, colors, loop: null, frames: [{ w: 128, h: 128, indices, min: 8 }] });
  assert.ok(lzwEncode(indices, 8).length > 255 * 4, 'canary: the data spans many sub-blocks');
  const r = ask(bytes, 'frames').frames;
  assert.ok(Buffer.from(r.rgba).equals(rgbaOf(indices.map((i) => colors[i]))));
});

test('decoder: disposal-to-previous restores the saved canvas before compositing the following frame', () => {
  const f = ask(previousGif(), 'frames').frames, expected = Buffer.concat([framePixels(0), framePixels(0), framePixels(0)]);
  for (const p of [5, 6, 9, 10]) expected.set([...frameColors[1], 255], 64 + p * 4);
  expected.set([...frameColors[2], 255], 128);
  assert.deepEqual([f.width, f.height, f.delays, f.plays], [4, 4, [100, 100, 100], 1]);
  assert.deepEqual(Buffer.from(f.rgba), expected);
});

test('delays: 0 and 10 ms frames play at 100 ms (the browsers\' rule); 20 ms is kept', () => {
  const r = ask(gif({ frames: [0, 1, 2].map((cs) => ({ w: 4, h: 4, indices: new Array(16).fill(1), delayCs: cs })) }), 'frames').frames;
  assert.deepEqual(r.delays, [100, 100, 20]);
});

for (const [name, make] of Object.entries(badGifs)) {
  test(`refused whole in the worker, never the original: ${name}`, () => {
    const { bytes, reason } = make();
    assert.deepEqual(ask(bytes), { v, id: 7, ok: false, reason });
    for (const purpose of ['view', 'frames']) assert.deepEqual(ask(bytes, purpose), { v, id: 7, ok: false, reason });
    assert.deepEqual(gifModule.sanitizeGif(bytes), { ok: false, reason });
  });
}

test('bounds: every answer fits animEdge and the RGBA budget (more frames scale down further), and the main process mirrors the worker\'s bounds', () => {
  assert.deepEqual([animEdge, animBudget, gifMaxFrames, minDelayMs, maxDelayMs, maxPlays],
    [gifModule.animEdge, gifModule.animBudget, gifModule.gifMaxFrames, gifModule.minDelayMs, gifModule.maxDelayMs, gifModule.maxPlays]);
  const tiny = gifModule.gifFrames(ask(animatedGif()).bytes, 160, 48);
  assert.deepEqual([tiny.width, tiny.height, tiny.rgba.length], [2, 2, 48], 'three frames within 48 bytes: 2 x 2 each');
  const wide = gif({ width: 400, height: 100, loop: null, frames: [{ w: 400, h: 100, indices: new Array(40000).fill(2) }] });
  const big = ask(wide, 'frames').frames;
  assert.deepEqual([big.width, big.height], [160, 40], 'box-filtered to the long edge');
});

test('checkReply / checkFramesReply re-derive every GIF answer: off-shape, oversized or mis-signed replies are refused', () => {
  const real = ask(animatedGif()), input = new Uint8Array(animatedGif());
  assert.equal(checkReply(real, 7, input).format, 'gif');
  assert.equal(checkReply({ ...real, bytes: new Uint8Array(Buffer.from('\x89PNG\r\n\x1a\n')) }, 7, input), null, 'a gif answer must carry GIF bytes');
  const frames = ask(animatedGif(), 'frames'), f = frames.frames;
  const bad = [{ ...frames, bytes: new Uint8Array(1) }, { ...frames, id: 8 }, { ...frames, frames: { ...f, rgba: f.rgba.subarray(1) } },
    { ...frames, frames: { ...f, delays: [100, 200, 19] } }, { ...frames, frames: { ...f, width: animEdge + 1 } }, { ...frames, frames: { ...f, plays: -1 } },
    { ...frames, frames: { ...f, delays: new Array(gifMaxFrames + 1).fill(100), rgba: new Uint8Array(4 * 4 * 4 * (gifMaxFrames + 1)) } }, { ...frames, frames: undefined }];
  for (const reply of bad) assert.equal(checkFramesReply(reply, 7), null);
  assert.deepEqual(checkFramesReply({ v, id: 7, ok: true, frames: null }, 7), { ok: true, frames: null });
  assert.deepEqual(ask(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 'frames'), { v, id: 7, ok: false, reason: 'malformed' }, 'a non-GIF is still sanitized first');
});

test('retained evidence: retained/gif-cases.json was written from the CURRENT sources and every case re-derives identically', async () => {
  const record = JSON.parse(await readFile(retainedFile, 'utf8'));
  assert.deepEqual([record.schema, record.ticket], [schema, ticket]);
  assert.equal(record.sourceDigest, await evidenceDigest(), 'a decoder/worker/check/fixture change needs a fresh `npm run gif:evidence`');
  assert.deepEqual(record.cases, JSON.parse(JSON.stringify(gifCases(prepareMedia, checkReply, checkFramesReply))));
  const animated = record.cases.find((c) => c.case === 'animated-3-frames-with-metadata');
  assert.deepEqual([animated.input.metadata.length > 0, animated.sanitized.metadata, animated.frames.count, animated.accepted], [true, [], 3, true]);
  const postEoi = record.cases.filter((c) => c.case.startsWith('post-eoi-'));
  assert.equal(postEoi.length, postEoiCases().length);
  for (const c of postEoi) assert.deepEqual([c.input.postEoiCanary, c.sanitized.postEoiCanary, c.sanitized.matchesExpectedBytes, c.frames.matchesExpectedFrames, c.accepted],
    [true, false, true, true, true], c.case);
  for (const c of record.cases.filter((x) => x.case.startsWith('bad-'))) assert.equal(c.outcome, 'refused', c.case);
});
