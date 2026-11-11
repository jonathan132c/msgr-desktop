// TEST BUILD ONLY (MSGR-14.12-DESKTOP): the retained GIF case evidence. `npm run gif:evidence` runs every named case through the
// media worker's PRODUCTION code (dist/main/media-worker.js prepareMedia: sanitize, thumbnail, and purpose 'frames') and the
// main process's reply checks (media-decoder.js checkReply / checkFramesReply), and writes retained/gif-cases.json: per case
// the input's size, digest and the metadata blocks it carries, the outcome (sanitized or refused with the reason), the
// metadata left in the sanitized bytes, whether the main process accepts both replies, and the frames (size, delays, plays,
// RGBA digest); stamped with a digest over every source that decides those outcomes. test/image-gif.test.mjs gates it (the
// stamp must match the current sources and every case must re-derive identically), so a decoder/worker/check/fixture change
// without a fresh run goes red.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { animatedGif, badGifs, compositeGif, gifMetadataIn, hasPostEoi, interlacedGif, noEoiGif, postEoiCases, previousGif, stillGif } from '../attachments/gif-fixtures.mjs';

export const ticket = 'MSGR-14.12-DESKTOP', schema = 'msgr-gif-cases/1';
export const repoRoot = new URL('../../../', import.meta.url);
export const retainedFile = new URL('retained/gif-cases.json', import.meta.url);
export const evidenceSources = Object.freeze(['src/main/image-gif.ts', 'src/main/media-worker.ts', 'src/main/media-decoder.ts',
  'test/fixtures/attachments/gif-fixtures.mjs', 'test/fixtures/gif/write-retained.mjs']);
export async function evidenceDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of evidenceSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
/** The named cases: the animated GIF with every metadata block, the decoder's shapes, and the failure boundary. */
export const caseInputs = () => [['animated-3-frames-with-metadata', animatedGif()], ['animated-loop-2', animatedGif({ metadata: false, loop: 2 })],
  ['gif87a-still', stillGif()], ['interlaced', interlacedGif()], ['transparency-and-disposal', compositeGif()],
  ['disposal-to-previous', previousGif()], ['complete-pixels-without-eoi', noEoiGif()],
  ...postEoiCases().map((c) => [`post-eoi-${c.name}`, c.input, c]),
  ...Object.entries(badGifs).map(([name, make]) => [`bad-${name}`, make().bytes])];
/** Every case through `prepareMedia` (the production worker code) and the main process's re-checks. */
export function gifCases(prepareMedia, checkReply, checkFramesReply) {
  return caseInputs().map(([name, input, expected]) => {
    const bytes = new Uint8Array(input), r = prepareMedia({ v: 'msgr-media-decode/1', id: 1, bytes }), f = prepareMedia({ v: 'msgr-media-decode/1', id: 2, bytes, purpose: 'frames' });
    const base = { case: name, input: { bytes: input.length, sha256: sha(input), metadata: gifMetadataIn(input), postEoiCanary: hasPostEoi(input) },
      accepted: checkReply(r, 1, bytes) !== null && checkFramesReply(f, 2) !== null };
    if (!r.ok) return { ...base, outcome: 'refused', reason: r.reason, framesReason: f.ok ? null : f.reason };
    return { ...base, outcome: 'sanitized', sanitized: { bytes: r.bytes.length, sha256: sha(r.bytes), metadata: gifMetadataIn(r.bytes), postEoiCanary: hasPostEoi(r.bytes),
      ...(expected ? { matchesExpectedBytes: Buffer.from(r.bytes).equals(expected.expected) } : {}) },
      thumb: r.thumb && { width: r.thumb.width, height: r.thumb.height, sha256: sha(r.thumb.rgba) },
      frames: f.frames && { width: f.frames.width, height: f.frames.height, count: f.frames.delays.length, delays: f.frames.delays, plays: f.frames.plays, sha256: sha(f.frames.rgba),
        ...(expected ? { matchesExpectedFrames: f.frames.width === expected.width && f.frames.height === expected.height && f.frames.plays === expected.plays
          && JSON.stringify(f.frames.delays) === JSON.stringify(expected.delays) && Buffer.from(f.frames.rgba).equals(expected.rgba) } : {}) } };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { prepareMedia } = await import('../../../dist/main/media-worker.js');
  const { checkReply, checkFramesReply } = await import('../../../dist/main/media-decoder.js');
  const record = { schema, ticket, sourceDigest: await evidenceDigest(), generated: 'npm run gif:evidence (plain node, the production worker code and reply checks over the controlled fixtures)',
    cases: gifCases(prepareMedia, checkReply, checkFramesReply) };
  await writeFile(retainedFile, `${JSON.stringify(record, null, 2)}\n`);
  process.stdout.write(`wrote ${fileURLToPath(retainedFile)} (${record.cases.length} cases)\n`);
}
