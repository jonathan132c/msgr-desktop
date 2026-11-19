import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

test('npm run check syntax-checks every shipped .mjs/.cjs file through its lint scripts', async () => {
  const root = new URL('../', import.meta.url);
  const { scripts } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  const checked = new Set();
  for (const name of ['lint', 'lint:voice']) {
    assert.ok(scripts.check.split(' && ').includes(`npm run ${name}`), `the gate runs ${name}`);
    for (const match of scripts[name].matchAll(/node --check (\S+)/g)) checked.add(match[1]);
  }
  const shipped = [];
  for (const dir of ['scripts', 'test', 'src']) {
    for (const entry of await readdir(new URL(dir + '/', root), { recursive: true })) {
      if (/\.(mjs|cjs)$/.test(entry)) shipped.push(`${dir}/${entry.split('\\').join('/')}`);
    }
  }
  assert.ok(shipped.includes('test/lint-coverage.test.mjs'), 'the scan saw this file');
  assert.deepEqual(shipped.filter((file) => !checked.has(file)), []);
});
