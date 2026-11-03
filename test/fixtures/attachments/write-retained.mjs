// TEST BUILD ONLY (MSGR-14.20-DESKTOP AC1/AC4): the retained EXIF/GPS case evidence. `npm run attachments:evidence` runs every
// named fixture case through the media worker's PRODUCTION code (dist/main/media-worker.js prepareMedia: sanitize, then the
// thumbnail from the sanitized bytes) and writes retained/exif-cases.json: per case the input's size, digest and the metadata
// canaries it carries, the outcome (sanitized or refused, with the reason), the output's digest and canaries (none), the
// dimensions and the thumbnail's size and digest; stamped with a digest over every source that decides those outcomes.
// test/image-metadata.test.mjs gates it: the stamp must match the current sources and every case must re-derive identically,
// so a sanitizer/decoder/fixture change without a fresh run goes red. Plain node, no Electron.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { badCrcPng, jpegFixture, metadataIn, pngFixture, tiffImage, truncatedJpeg } from './exif-fixtures.mjs';

export const ticket = 'MSGR-14.20-DESKTOP', schema = 'msgr-exif-cases/1';
export const repoRoot = new URL('../../../', import.meta.url);
export const retainedFile = new URL('retained/exif-cases.json', import.meta.url);
export const evidenceSources = Object.freeze(['src/main/image-metadata.ts', 'src/main/image-decode.ts', 'src/main/media-worker.ts', 'src/main/media-decoder.ts',
  'test/fixtures/attachments/exif-fixtures.mjs', 'test/fixtures/attachments/write-retained.mjs']);
export async function evidenceDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of evidenceSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
/** The named cases: two good images carrying metadata in every container, the failure boundary, and a plain file. */
export const caseInputs = () => [['jpeg-exif-gps-xmp-iptc-icc-comment-trailer', jpegFixture()], ['png-exif-text-ztxt-itxt-time', pngFixture()],
  ['jpeg-truncated', truncatedJpeg()], ['png-bad-crc', badCrcPng()], ['tiff-unsupported', tiffImage()], ['not-an-image', Buffer.from('%PDF-1.7 plain document')]];
/** Every case through `prepareMedia` (the production worker code), as the retained record states it. */
export function exifCases(prepareMedia) {
  return caseInputs().map(([name, input]) => {
    const r = prepareMedia({ v: 'msgr-media-decode/1', id: 1, bytes: input });
    const base = { case: name, input: { bytes: input.length, sha256: sha(input), metadata: metadataIn(input) } };
    if (!r.ok) return { ...base, outcome: 'refused', reason: r.reason };
    return { ...base, outcome: 'sanitized', format: r.format, output: { bytes: r.bytes.length, sha256: sha(r.bytes), metadata: metadataIn(r.bytes) },
      width: r.width, height: r.height, thumb: r.thumb && { width: r.thumb.width, height: r.thumb.height, sha256: sha(r.thumb.rgba), metadata: metadataIn(r.thumb.rgba) } };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { prepareMedia } = await import('../../../dist/main/media-worker.js');
  const record = { schema, ticket, sourceDigest: await evidenceDigest(), generated: 'npm run attachments:evidence (plain node, the production worker code over the controlled fixtures)',
    cases: exifCases(prepareMedia) };
  await writeFile(retainedFile, `${JSON.stringify(record, null, 2)}\n`);
  process.stdout.write(`wrote ${fileURLToPath(retainedFile)} (${record.cases.length} cases)\n`);
}
