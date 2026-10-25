// `npm run tokens`: re-render src/renderer/tokens.css from the canonical design/tokens/msgr-tokens.json
// (MSGR-12.3-DESKTOP). test/design-tokens.test.mjs fails if the committed CSS drifts from this rendering.
import { readFile, writeFile } from 'node:fs/promises';
import { parseArtifact, renderThemeCss } from '../design/tokens/validate.mjs';
import { assertReleaseReady } from '../design/tokens/source.mjs';

const artifact = parseArtifact(await readFile(new URL('../design/tokens/msgr-tokens.json', import.meta.url), 'utf8'));
const exportsText = Object.fromEntries(await Promise.all(Object.entries(artifact.exports).map(async ([id, e]) =>
  [id, await readFile(new URL('../' + e.file, import.meta.url), 'utf8')])));
assertReleaseReady(artifact, exportsText);
await writeFile(new URL('../src/renderer/tokens.css', import.meta.url), renderThemeCss(artifact));
