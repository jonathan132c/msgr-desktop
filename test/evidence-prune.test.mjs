// Digest-keyed evidence (test/evidence-dir.mjs): producers only add <base>/<digest16>/, and scripts/evidence-prune.mjs deletes
// ONLY stale 16-lowercase-hex directories, never static inputs, files or other names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { currentSets, pruneStale } from '../scripts/evidence-prune.mjs';
import { digestDir, digestName, finishProbe, makeDigestDir } from './evidence-dir.mjs';

test('prune deletes only stale 16-hex digest directories; a producer adding a digest dir keeps its siblings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'msgr-evidence-prune-'));
  try {
    const base = pathToFileURL(`${root}/`), current = 'a'.repeat(64), stale = 'b'.repeat(64);
    await writeFile(new URL('report.json', await makeDigestDir(base, stale)), '{}');
    await writeFile(new URL('report.json', await makeDigestDir(base, current)), '{}');
    assert.deepEqual((await readdir(base)).sort(), ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'], 'the producer only added');
    const kept = ['ABCDEF0123456789', '0123456789abcdef0', 'notes'];
    for (const name of kept) await mkdir(new URL(`${name}/`, base));
    await writeFile(new URL('0123456789abcdef', base), 'a static file whose name is 16 hex');
    await writeFile(new URL('static.log', base), '');
    assert.deepEqual(await pruneStale(base, ['aaaaaaaaaaaaaaaa']), ['bbbbbbbbbbbbbbbb']);
    assert.deepEqual((await readdir(base)).sort(), [...kept, '0123456789abcdef', 'aaaaaaaaaaaaaaaa', 'static.log'].sort());
    assert.deepEqual(await readdir(digestDir(base, current)), ['report.json']);
    assert.deepEqual(await pruneStale(new URL('missing/', base), []), [], 'an absent base prunes nothing');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a digest directory is never named from a missing or non-hex digest', () => {
  for (const digest of [null, undefined, '', '0123', 'G'.repeat(64)]) assert.throws(() => digestDir(new URL('file:///x/'), digest));
});

// A branch cut before the digest-dir move can merge its regenerated outputs back to the old flat paths, where no test reads
// them and stale evidence would sit unnoticed. Producer output belongs only inside <base>/<digest16>/.
test('no producer output sits directly in a converted evidence base', async () => {
  for (const [base, digests] of await currentSets()) {
    const top = (await readdir(base, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
    const produced = new Set((await Promise.all(digests.map((d) => readdir(digestDir(base, d)).catch(() => [])))).flat());
    const strays = top.filter((name) => produced.has(name) || /\.(png|tap)$/.test(name)
      || (/\/(probe|layout)\/reports\/$/.test(base.href)));
    assert.deepEqual(strays, [], `${base.href}: move or delete; current sets are ${digests.map(digestName).join(', ')}`);
  }
});

const enotempty = () => Promise.reject(Object.assign(new Error('ENOTEMPTY: directory not empty'), { code: 'ENOTEMPTY' }));

test('MSGR-660: a cleanup that races Electron still leaves the report and keeps the probe outcome', async () => {
  const steps = [];
  let exited;
  await finishProbe({ write: async () => { steps.push('write'); }, cleanup: async () => { steps.push('cleanup'); return enotempty(); },
    exit: (code) => { exited = code; }, code: 0 });
  assert.deepEqual(steps, ['write', 'cleanup']);
  assert.equal(exited, 0);
});

test('MSGR-660: a report that was not written exits non-zero, even when the probe passed', async () => {
  let exited, cleaned = false;
  await finishProbe({ write: () => Promise.reject(new Error('EACCES')), cleanup: async () => { cleaned = true; },
    exit: (code) => { exited = code; }, code: 0 });
  assert.equal(exited, 1);
  assert.equal(cleaned, true, 'cleanup still runs');
});

test('MSGR-660: a failing probe keeps its failing code', async () => {
  let exited;
  await finishProbe({ write: async () => {}, cleanup: enotempty, exit: (code) => { exited = code; }, code: 1 });
  assert.equal(exited, 1);
});

test('MSGR-660: the profile probe finishes through finishProbe with its temp profile outside the repository', async () => {
  const source = await readFile(new URL('./probe/profile.mjs', import.meta.url), 'utf8');
  assert.match(source, /await finishProbe\(\{/);
  assert.doesNotMatch(source, /\.profile-ui-/);
  assert.match(source, /mkdtemp\(join\(tmpdir\(\), 'msgr-profile-ui-'\)\)/);
});
