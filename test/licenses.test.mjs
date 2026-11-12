// MSGR-16.12-DESKTOP AC2: the open-source license inventory build step (scripts/licenses.mjs) over the REAL package.json and
// package-lock.json: this app and its runtime closure with their licenses (the AGPL ones included, no devDependency), the built
// dist/renderer/licenses.js byte-identical to what those inputs give, and a loud failure (exit 1, nothing written) for a runtime
// dependency the lockfile cannot account for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventory, renderScript } from '../scripts/licenses.mjs';

const repo = new URL('../', import.meta.url);
const json = async (path) => JSON.parse(await readFile(new URL(path, repo), 'utf8'));
const script = fileURLToPath(new URL('scripts/licenses.mjs', repo));

test('MSGR-16.12 AC2: the inventory is this app, then its runtime closure sorted by name, each with its lockfile license', async () => {
  const entries = inventory(await json('package.json'), await json('package-lock.json'));
  assert.deepEqual(entries, [['msgr-desktop', '0.1.0', 'AGPL-3.0-only'], ['@signalapp/libsignal-client', '0.105.0', 'AGPL-3.0-only'],
    ['node-gyp-build', '4.8.4', 'MIT'], ['type-fest', '4.41.0', '(MIT OR CC0-1.0)']]);
  const pkg = await json('package.json');
  for (const dev of Object.keys(pkg.devDependencies)) assert.ok(!entries.some(([name]) => name === dev), `${dev} is a devDependency, not shipped`);
});

test('MSGR-16.12 AC2: npm run build wrote dist/renderer/licenses.js exactly as the inputs give (the build step ran and is deterministic)', async () => {
  const built = await readFile(new URL('dist/renderer/licenses.js', repo), 'utf8');
  const expected = renderScript(inventory(await json('package.json'), await json('package-lock.json')));
  assert.equal(built, expected);
  assert.match(built, /^'use strict';\n/); assert.match(built, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  assert.doesNotMatch(built, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket/);
  assert.equal(renderScript(inventory(await json('package.json'), await json('package-lock.json'))), expected, 'same inputs, same bytes');
});

test('MSGR-16.12 AC2: a runtime dependency with no license, no lock entry or a dev mark fails the step loudly and writes nothing', async () => {
  const pkg = await json('package.json'), lock = await json('package-lock.json');
  const dir = await mkdtemp(join(tmpdir(), 'msgr-licenses-'));
  try {
    const pkgPath = join(dir, 'package.json'), out = join(dir, 'out', 'licenses.js');
    await writeFile(pkgPath, JSON.stringify(pkg));
    const cases = [
      ['missing license', (l) => { delete l.packages['node_modules/type-fest'].license; }, /type-fest has no license/],
      ['empty license', (l) => { l.packages['node_modules/node-gyp-build'].license = ''; }, /node-gyp-build has no license/],
      ['not in the lockfile', (l) => { delete l.packages['node_modules/node-gyp-build']; }, /node-gyp-build is not in package-lock\.json/],
      ['marked dev', (l) => { l.packages['node_modules/@signalapp/libsignal-client'].dev = true; }, /libsignal-client is marked dev/],
    ];
    for (const [name, mutate, message] of cases) {
      const broken = structuredClone(lock); mutate(broken);
      const lockPath = join(dir, `${name.replace(/\s/g, '-')}.json`);
      await writeFile(lockPath, JSON.stringify(broken));
      const run = spawnSync(process.execPath, [script, '--package', pkgPath, '--lock', lockPath, '--out', out], { encoding: 'utf8' });
      assert.equal(run.status, 1, `${name}: exit 1`); assert.match(run.stderr, message, name);
      await assert.rejects(stat(out), { code: 'ENOENT' }, `${name}: nothing written`);
    }
    const good = join(dir, 'good.json');
    await writeFile(good, JSON.stringify(lock));
    const run = spawnSync(process.execPath, [script, '--package', pkgPath, '--lock', good, '--out', out], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(await readFile(out, 'utf8'), renderScript(inventory(pkg, lock)), 'the positive control writes the inventory');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
