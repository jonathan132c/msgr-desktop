// TEST BUILD ONLY (MSGR-14.11-DESKTOP AC4): the retained viewer case evidence. `npm run viewer:evidence` runs every named case
// through the media worker's PRODUCTION code with purpose 'view' (dist/main/media-worker.js prepareMedia: sanitize, then the
// rendition decoded from the sanitized bytes) and the main process's reply check (media-decoder.js checkViewReply), and writes
// retained/viewer-cases.json: per case the input's size and digest, the outcome (a rendition, none, or refused with the
// reason), whether the main process accepts the reply, and the rendition's size and RGBA digest; stamped with a digest over
// every source that decides those outcomes. test/attachments-image.test.mjs gates it (the stamp must match the current sources
// and every case must re-derive identically), so a decoder/worker/check/fixture change without a fresh run goes red.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { jpegFixture, pngFixture, tiffImage, truncatedJpeg } from '../attachments/exif-fixtures.mjs';
import { interlacedPng, widePng } from './images.mjs';

export const ticket = 'MSGR-14.11-DESKTOP', schema = 'msgr-viewer-cases/1';
export const repoRoot = new URL('../../../', import.meta.url);
export const retainedFile = new URL('retained/viewer-cases.json', import.meta.url);
export const evidenceSources = Object.freeze(['src/main/image-metadata.ts', 'src/main/image-decode.ts', 'src/main/media-worker.ts', 'src/main/media-decoder.ts',
  'test/fixtures/attachments/exif-fixtures.mjs', 'test/fixtures/viewer/images.mjs', 'test/fixtures/viewer/write-retained.mjs']);
export async function evidenceDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of evidenceSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
/** The named cases: two good images at their own size, one past viewEdge, the decoder's named gap, and the refusals. */
export const caseInputs = () => [['png-8x4', pngFixture()], ['jpeg-16x16', jpegFixture()], ['png-2000x10-past-view-edge', widePng(2000, 10)],
  ['png-interlaced-named-gap', interlacedPng()], ['jpeg-truncated', truncatedJpeg()], ['tiff-unsupported', tiffImage()], ['not-an-image', Buffer.from('%PDF-1.7 plain document')]];
/** Every case through `prepareMedia` (the production worker code) and `checkViewReply` (the main process's re-check). */
export function viewerCases(prepareMedia, checkViewReply) {
  return caseInputs().map(([name, input]) => {
    const r = prepareMedia({ v: 'msgr-media-decode/1', id: 1, bytes: input, purpose: 'view' }), accepted = checkViewReply(r, 1) !== null;
    const base = { case: name, input: { bytes: input.length, sha256: sha(input) }, accepted, carriesBytes: 'bytes' in r };
    if (!r.ok) return { ...base, outcome: 'refused', reason: r.reason };
    return { ...base, outcome: r.view ? 'rendition' : 'none', view: r.view && { width: r.view.width, height: r.view.height, sha256: sha(r.view.rgba) } };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { prepareMedia } = await import('../../../dist/main/media-worker.js');
  const { checkViewReply } = await import('../../../dist/main/media-decoder.js');
  const record = { schema, ticket, sourceDigest: await evidenceDigest(), generated: 'npm run viewer:evidence (plain node, the production worker code and reply check over the controlled fixtures)',
    cases: viewerCases(prepareMedia, checkViewReply) };
  await writeFile(retainedFile, `${JSON.stringify(record, null, 2)}\n`);
  process.stdout.write(`wrote ${fileURLToPath(retainedFile)} (${record.cases.length} cases)\n`);
}
