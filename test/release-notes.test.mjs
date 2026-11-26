// MSGR-16.12-DESKTOP AC2: the installed version's release-notes build step (scripts/release-notes.mjs) over the REAL package.json
// and release-notes.json: the running version has notes, the built dist/renderer/release-notes.js is byte-identical to what those
// inputs give, and a loud failure (exit 1, nothing written) for an off-schema file, a duplicate version or no entry for the version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseNotes, renderScript } from '../scripts/release-notes.mjs';

const repo = new URL('../', import.meta.url);
const json = async (path) => JSON.parse(await readFile(new URL(path, repo), 'utf8'));
const script = fileURLToPath(new URL('scripts/release-notes.mjs', repo));

test('MSGR-16.12 AC2: release-notes.json carries non-empty notes for package.json\'s version', async () => {
  const pkg = await json('package.json'), release = releaseNotes(pkg, await json('release-notes.json'));
  assert.equal(release.version, pkg.version);
  assert.ok(release.notes.trim().length > 0);
  assert.doesNotMatch(release.notes, /https?:\/\//, 'no URL in the notes');
});

test('MSGR-16.12 AC2: npm run build wrote dist/renderer/release-notes.js exactly as the inputs give (the build step ran and is deterministic)', async () => {
  const built = await readFile(new URL('dist/renderer/release-notes.js', repo), 'utf8');
  const expected = renderScript(releaseNotes(await json('package.json'), await json('release-notes.json')));
  assert.equal(built, expected);
  assert.match(built, /^'use strict';\n/); assert.match(built, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  assert.doesNotMatch(built, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket/);
});

test('MSGR-16.12 AC2: an off-schema file, a duplicate version, empty notes or no entry for the version fail the step loudly and write nothing', async () => {
  const pkg = await json('package.json'), doc = await json('release-notes.json');
  const dir = await mkdtemp(join(tmpdir(), 'msgr-release-notes-'));
  try {
    const pkgPath = join(dir, 'package.json'), out = join(dir, 'out', 'release-notes.js');
    await writeFile(pkgPath, JSON.stringify(pkg));
    const cases = [
      ['no entry for the version', (d) => { d.releases = d.releases.filter((r) => r.version !== pkg.version); }, new RegExp(`no notes for version ${pkg.version.replace(/\./g, '\\.')}`)],
      ['empty notes', (d) => { d.releases.find((r) => r.version === pkg.version).notes = '  '; }, /has no notes/],
      ['duplicate version', (d) => { d.releases.push({ ...d.releases[0] }); }, /listed twice/],
      ['wrong format', (d) => { d.format = 'msgr-release-notes/0'; }, /is not msgr-release-notes\/1/],
      ['extra field', (d) => { d.releases[0].url = 'x'; }, /off-schema release/],
    ];
    for (const [name, mutate, message] of cases) {
      const broken = structuredClone(doc); mutate(broken);
      const notesPath = join(dir, `${name.replace(/\s/g, '-')}.json`);
      await writeFile(notesPath, JSON.stringify(broken));
      const run = spawnSync(process.execPath, [script, '--package', pkgPath, '--notes', notesPath, '--out', out], { encoding: 'utf8' });
      assert.equal(run.status, 1, `${name}: exit 1`); assert.match(run.stderr, message, name);
      await assert.rejects(stat(out), { code: 'ENOENT' }, `${name}: nothing written`);
    }
    const good = join(dir, 'good.json');
    await writeFile(good, JSON.stringify(doc));
    const run = spawnSync(process.execPath, [script, '--package', pkgPath, '--notes', good, '--out', out], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(await readFile(out, 'utf8'), renderScript(releaseNotes(pkg, doc)), 'the positive control writes the notes');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('MSGR-11.171 AC1: the build step accepts a hyphenated pre-release version (1.2.0-rc-1) and stamps it; a malformed one fails loudly, nothing written', async () => {
  const doc = { format: 'msgr-release-notes/1', releases: [{ version: '1.2.0-rc-1', notes: 'Release candidate notes.' }] };
  assert.deepEqual(releaseNotes({ version: '1.2.0-rc-1' }, doc), { version: '1.2.0-rc-1', notes: 'Release candidate notes.' });
  const dir = await mkdtemp(join(tmpdir(), 'msgr-release-notes-rc-'));
  try {
    const notesPath = join(dir, 'release-notes.json'), pkgPath = join(dir, 'package.json');
    await writeFile(notesPath, JSON.stringify(doc));
    const build = async (version) => {
      const out = join(dir, `out-${encodeURIComponent(version)}`, 'release-notes.js');
      await writeFile(pkgPath, JSON.stringify({ version }));
      return { out, run: spawnSync(process.execPath, [script, '--package', pkgPath, '--notes', notesPath, '--out', out], { encoding: 'utf8' }) };
    };
    const good = await build('1.2.0-rc-1');
    assert.equal(good.run.status, 0, good.run.stderr);
    const built = await readFile(good.out, 'utf8');
    assert.equal(built, renderScript({ version: '1.2.0-rc-1', notes: 'Release candidate notes.' }));
    assert.match(built, /const version = "1\.2\.0-rc-1";\n[\s\S]*notes\.dataset\.version = version;/, 'stamped data-version 1.2.0-rc-1');
    for (const version of ['1.2.0-rc~1', '1.2.0-rc_1', '1.2.0-rc 1', '1.2.0-']) {
      const bad = await build(version);
      assert.equal(bad.run.status, 1, `${version}: exit 1`); assert.match(bad.run.stderr, /package\.json has no valid version/, version);
      await assert.rejects(stat(bad.out), { code: 'ENOENT' }, `${version}: nothing written`);
      assert.throws(() => releaseNotes({ version }, doc), /package\.json has no valid version/, version);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('MSGR-11.171 AC1: ONE shared version grammar: the build step imports about-boundary\'s versionGrammar and holds no copy of its own', async () => {
  const source = await readFile(new URL('scripts/release-notes.mjs', repo), 'utf8');
  assert.match(source, /^import \{ versionGrammar \} from '\.\.\/dist\/main\/about-boundary\.js';$/m, 'imports the about.status grammar');
  assert.doesNotMatch(source, /versionGrammar\s*=/, 'no second definition');
  assert.doesNotMatch(source, /\\d\{1,9\}/, 'no copy of the pattern');
});
