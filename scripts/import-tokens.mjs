// Deterministic import of the committed authored canvas exports. No prototype code is executed.
import { readFile, writeFile } from 'node:fs/promises';
import { artifactFromCanvas, assertReleaseReady } from '../design/tokens/source.mjs';
const root = new URL('../', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('design/exports/provenance.json', root), 'utf8'));
const exportsText = Object.fromEntries(await Promise.all(Object.entries(manifest).map(async ([id, e]) =>
  [id, await readFile(new URL(e.file, root), 'utf8')])));
const artifact = assertReleaseReady(artifactFromCanvas(exportsText, manifest), exportsText);
await writeFile(new URL('design/tokens/msgr-tokens.json', root), '{\n' + Object.entries(artifact).map(([key, value]) => key === 'color'
  ? '  \"color\": {\n' + Object.entries(value).map(([name, token]) => '    ' + JSON.stringify(name) + ': ' + JSON.stringify(token)).join(',\n') + '\n  }'
  : '  ' + JSON.stringify(key) + ': ' + JSON.stringify(value, null, 2).replaceAll('\n', '\n  ')).join(',\n') + '\n}\n');
