// Digest-keyed evidence (test/evidence-dir.mjs): producers only add <base>/<digest16>/, and scripts/evidence-prune.mjs deletes
// ONLY stale 16-lowercase-hex directories, never static inputs, files or other names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { currentSets, pruneStale } from '../scripts/evidence-prune.mjs';
import { evidenceSets, staleProducers } from '../scripts/source-evidence.mjs';
import { digestDir, digestName, makeDigestDir, writeEvidence } from './evidence-dir.mjs';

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

// Write-once against main: a producer re-run must never rewrite evidence main already holds (MSGR-618 rewrote a PNG in
// main's existing recording directory and the next PR conflicted on that binary); a branch-local file may be retried.
test('writeEvidence refuses to rewrite a file main holds, allows new and branch-local files, and honors the override', async () => {
  const root = await mkdtemp(join(tmpdir(), 'msgr-evidence-once-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  try {
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    await mkdir(join(root, 'set'));
    await writeFile(join(root, 'set', 'main.png'), 'main bytes');
    git('add', '-A'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const url = (name) => pathToFileURL(join(root, 'set', name)), opts = { cwd: root, env: {} };
    await assert.rejects(writeEvidence(url('main.png'), 'rewrite', opts), /refusing to rewrite set\/main\.png/);
    assert.equal(await readFile(join(root, 'set', 'main.png'), 'utf8'), 'main bytes', 'main\'s file is untouched');
    await writeEvidence(url('new.png'), 'first', opts);
    git('add', '-A'); git('commit', '-qm', 'branch');
    await writeEvidence(url('new.png'), 'retry', opts);
    assert.equal(await readFile(join(root, 'set', 'new.png'), 'utf8'), 'retry', 'a branch-local file is retried');
    await writeEvidence(url('main.png'), 'forced', { cwd: root, env: { EVIDENCE_OVERWRITE: '1' } });
    assert.equal(await readFile(join(root, 'set', 'main.png'), 'utf8'), 'forced');
    git('update-ref', '-d', 'refs/remotes/origin/main');
    await assert.rejects(writeEvidence(url('new.png'), 'again', opts), /refusing/, 'without origin/main, anything HEAD tracks is refused');
  } finally { await rm(root, { recursive: true, force: true }); }
});

// The gate's setup phase heals every stale set (scripts/source-evidence.mjs): each producer whose sentinel is missing from the
// current digest directory runs, once, even when several sets name it; the probe also re-runs when its report is not fresh.
test('the gate heals exactly the producers whose current-digest sentinel is missing', async () => {
  const sets = await evidenceSets();
  assert.deepEqual(sets.map(([label]) => label), ['launch probe', 'layout', 'voice playback', 'voice recording', 'profile',
    'transcript bench', 'search bench', 'messages latency'], 'every converted set (scripts/evidence-prune.mjs) is healed');
  const all = await staleProducers(sets, { exists: () => false, fresh: async () => false });
  assert.deepEqual(all, ['probe', 'layout', 'voice:evidence', 'voice:ui-evidence', 'voice:record-ui-evidence', 'profile:evidence',
    'profile:ui-evidence', 'bench:transcript', 'bench:search', 'messages:evidence'], 'each producer once, voice:evidence deduplicated');
  assert.deepEqual(await staleProducers(sets, { exists: () => true, fresh: async () => true }), [], 'nothing stale, nothing runs');
  assert.deepEqual(await staleProducers(sets, { exists: () => true, fresh: async () => false }), ['probe'], 'an unfresh probe report re-runs the probe');
  const missingUi = (url) => !url.href.endsWith(`/record-ui-${process.platform}-${process.arch}.json`);
  assert.deepEqual(await staleProducers(sets, { exists: missingUi, fresh: async () => true }), ['voice:record-ui-evidence']);
});
