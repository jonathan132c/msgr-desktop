import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { syntaxFiles } from '../scripts/check-syntax.mjs';

test('npm run lint syntax-checks every shipped .mjs/.cjs/.js file', async () => {
  const root = new URL('../', import.meta.url);
  const { scripts } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  assert.equal(scripts.lint, 'node scripts/check-syntax.mjs');
  const checked = new Set(syntaxFiles());
  const shipped = [];
  for (const dir of ['scripts', 'test', 'src', 'design']) {
    for (const entry of await readdir(new URL(dir + '/', root), { recursive: true })) {
      if (/\.(m|c)?js$/.test(entry)) shipped.push(`${dir}/${entry.split('\\').join('/')}`);
    }
  }
  assert.ok(shipped.includes('test/lint-coverage.test.mjs'), 'the scan saw this file');
  assert.ok(checked.has('src/renderer/ui.js') && checked.has('src/preload/preload.cjs'), 'the checker lists .js and .cjs');
  assert.deepEqual(shipped.filter((file) => !checked.has(file)), []);
});
