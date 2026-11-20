import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

test('npm run lint syntax-checks every shipped .mjs/.cjs file', async () => {
  const root = new URL('../', import.meta.url);
  const { scripts } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  const checked = new Set([...scripts.lint.matchAll(/node --check (\S+)/g)].map((m) => m[1]));
  const shipped = [];
  for (const dir of ['scripts', 'test', 'src']) {
    for (const entry of await readdir(new URL(dir + '/', root), { recursive: true })) {
      if (/\.(mjs|cjs)$/.test(entry)) shipped.push(`${dir}/${entry.split('\\').join('/')}`);
    }
  }
  assert.ok(shipped.includes('test/lint-coverage.test.mjs'), 'the scan saw this file');
  assert.deepEqual(shipped.filter((file) => !checked.has(file)), []);
});
