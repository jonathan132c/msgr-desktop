// Regenerates the retained per-case update transcripts (MSGR-16.17-DESKTOP): `npm run build` first, then
// `node test/fixtures/update/write-retained.mjs`. Prints each file's SHA-256 for contracts/msgr-16-17-desktop.yaml.
// test/updater.test.mjs fails if a retained transcript no longer matches what the production updater does.
import { mkdir, writeFile } from 'node:fs/promises';
import { updateCases, sha256 } from './make-fixtures.mjs';
import { runCase } from './run-case.mjs';

const dir = new URL('retained/', import.meta.url);
await mkdir(dir, { recursive: true });
for (const updateCase of updateCases()) {
  const text = JSON.stringify(await runCase(updateCase), null, 2) + '\n';
  await writeFile(new URL(`${updateCase.name}.json`, dir), text);
  process.stdout.write(`${updateCase.name}.json ${sha256(text)}\n`);
}
