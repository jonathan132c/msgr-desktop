// Regenerates the retained per-case protocol-compatibility transcripts (MSGR-16.13-DESKTOP): `npm run build` first, then
// `node test/fixtures/delivery/write-retained.mjs` (or `npm run compat:evidence`). Prints each file's SHA-256 for
// contracts/msgr-16-13-desktop.yaml. test/delivery-update.test.mjs fails if a retained transcript no longer matches what the
// production composition does, or if the contract's digests no longer match the retained bytes.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { compatCases, runCompatCase } from './compat-cases.mjs';

const dir = new URL('retained/', import.meta.url);
await mkdir(dir, { recursive: true });
for (const c of compatCases) {
  const text = JSON.stringify(await runCompatCase(c), null, 2) + '\n';
  await writeFile(new URL(`${c.name}.json`, dir), text);
  process.stdout.write(`${c.name}.json ${createHash('sha256').update(text).digest('hex')}\n`);
}
