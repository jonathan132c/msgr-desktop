// MSGR-11.234-DESKTOP: the profile editor's retained proof set is digest-keyed (test/fixtures/profile-edit/evidence.mjs), so two
// branches that both edit src/renderer/index.html and regenerate it merge without a conflict under retained/. N1 (the set is
// registered in scripts/source-evidence.mjs and scripts/evidence-prune.mjs) is in test/evidence-prune.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as edit from './fixtures/profile-edit/evidence.mjs';
import { digestDir, makeDigestDir, readEvidence, writeEvidence } from './evidence-dir.mjs';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const producer = 'npm run profile:edit-evidence';

// N2 (AC3): the real digest with an injected index.html, the real makeDigestDir + writeEvidence, a real git merge. The CONTROL
// writes the pre-fix fixed paths and must conflict, which proves the scenario discriminates.
test('MSGR-11.234 N2: two branches that edit index.html and regenerate merge cleanly under retained/; fixed paths conflict', async () => {
  const lines = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'];
  const variant = { A: [lines[0], 'edit A', ...lines.slice(1)], B: [...lines.slice(0, -1), 'edit B', lines.at(-1)] };
  const reader = (html) => (path) => (path === 'src/renderer/index.html' ? Promise.resolve(html) : readFile(new URL(path, edit.root), 'utf8'));
  const scenario = async (write) => {
    const dir = await mkdtemp(join(tmpdir(), 'msgr-profile-edit-merge-'));
    const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    const run = (...args) => { const r = git(...args); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r; };
    try {
      run('init', '-q', '-b', 'main'); run('config', 'user.email', 't@t'); run('config', 'user.name', 't');
      await mkdir(join(dir, 'src/renderer'), { recursive: true }); await mkdir(join(dir, 'retained'));
      await writeFile(join(dir, 'src/renderer/index.html'), `${lines.join('\n')}\n`);
      await writeFile(join(dir, 'retained/msgr-15-1-prefix-red.log'), 'a static log\n');
      run('add', '-A'); run('commit', '-qm', 'main');
      const base = pathToFileURL(join(dir, 'retained/')), digests = {};
      for (const name of ['A', 'B']) {
        run('checkout', '-q', '-b', name, 'main');
        const html = `${variant[name].join('\n')}\n`;
        await writeFile(join(dir, 'src/renderer/index.html'), html);
        digests[name] = await edit.digest(reader(html));
        await write(base, digests[name], dir);
        run('add', '-A'); run('commit', '-qm', `branch ${name}`);
      }
      run('checkout', '-q', 'main'); const first = run('merge', '-q', '--no-edit', 'A');
      run('checkout', '-q', 'B'); const second = git('merge', '-q', '--no-edit', 'main');
      const unmerged = git('diff', '--name-only', '--diff-filter=U').stdout.split('\n').filter(Boolean);
      const html = await readFile(join(dir, 'src/renderer/index.html'), 'utf8');
      return { digests, first: first.status, second: second.status, unmerged, html, retained: (await readdir(join(dir, 'retained'))).sort() };
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  // Post-fix scheme: the writer's own write path, a content that differs per run (the real timings do).
  const keyed = await scenario(async (base, digest, cwd) => {
    const out = await makeDigestDir(base, digest);
    for (const name of edit.files) await writeEvidence(new URL(name, out), `${name} duration_ms ${Math.random()}\n`, { cwd, env: {} });
  });
  assert.notEqual(keyed.digests.A, keyed.digests.B, 'an index.html edit moves the digest');
  assert.deepEqual([keyed.first, keyed.second, keyed.unmerged], [0, 0, []], 'both merges are clean');
  assert.deepEqual(keyed.retained, ['msgr-15-1-prefix-red.log', keyed.digests.A.slice(0, 16), keyed.digests.B.slice(0, 16)].sort(), 'both digest directories are present');
  assert.match(keyed.html, /edit A/); assert.match(keyed.html, /edit B/);
  // Control: the pre-fix fixed paths.
  const fixed = await scenario(async (base, _digest, cwd) => {
    for (const name of edit.files) await writeEvidence(new URL(name, base), `${name} duration_ms ${Math.random()}\n`, { cwd, env: {} });
  });
  assert.equal(fixed.second, 1, 'the control merge conflicts');
  assert.deepEqual(fixed.unmerged.sort(), edit.files.map((name) => `retained/${name}`).sort(), 'on every fixed-path file');
});

// N3 (AC1 clause a): the retained set for the CURRENT sources is present, whole and green.
test('MSGR-11.234 N3: retained/<digest16>/ holds the current sources\' passing editor proof', async () => {
  const current = await edit.digest(), dir = digestDir(edit.retained, current);
  const summary = JSON.parse(await readEvidence(dir, 'evidence.json', producer));
  assert.equal(summary.schema, 'msgr-profile-edit-evidence/2');
  assert.equal(summary.sourceDigest, current);
  assert.deepEqual(Object.keys(summary.sourceDigests).sort(), [...edit.sources]);
  for (const [path, recorded] of Object.entries(summary.sourceDigests)) {
    assert.equal(recorded, sha((await readFile(new URL(path, edit.root), 'utf8')).replace(/\r\n/g, '\n')), `${path} changed since the run: re-run \`${producer}\``);
  }
  assert.deepEqual(Object.keys(summary.groups).sort(), Object.keys(edit.suites).sort());
  for (const [name, path] of Object.entries(edit.suites)) {
    const group = summary.groups[name], tap = await readEvidence(dir, `${name}.tap`, producer);
    assert.deepEqual(group.command, ['node', '--test', '--test-reporter=tap', path]);
    assert.equal(group.exitCode, 0);
    assert.equal(group.tapDigest, sha(tap), `${name}.tap matches its recorded digest`);
    assert.match(tap, /^# fail 0$/m); assert.doesNotMatch(tap, /^not ok /m); assert.doesNotMatch(tap, /\/Users\//);
    assert.ok(group.cases.length > 0 && group.cases.every((c) => c.ok === true), `${name} has green cases`);
  }
  assert.equal(summary.result, undefined, 'no top-level result/status/code: reportFailed() would read the set as a failed run');
  assert.equal(summary.status, undefined); assert.equal(summary.code, undefined);
});

// N4 (AC1 clause b): the writer's only write path is writeEvidence under makeDigestDir; nothing runs after a red suite.
test('MSGR-11.234 N4: the writer writes only through writeEvidence under the digest directory, after every suite passed', async () => {
  const src = await readFile(new URL('./fixtures/profile-edit/write-retained.mjs', import.meta.url), 'utf8');
  assert.match(src, /import \{[^}]*\bmakeDigestDir\b[^}]*\} from '\.\.\/\.\.\/evidence-dir\.mjs'/);
  assert.match(src, /import \{[^}]*\bwriteEvidence\b[^}]*\} from '\.\.\/\.\.\/evidence-dir\.mjs'/);
  assert.doesNotMatch(src, /\bwriteFile\b|\bmkdir\(/, 'no write that bypasses writeEvidence');
  const calls = src.match(/writeEvidence\(/g).length, underDir = src.match(/writeEvidence\(new URL\([^\n]*?, dir\)[,)]/g).length;
  assert.ok(calls >= 2 && calls === underDir, `every write is under the digest dir (${underDir} of ${calls})`);
  assert.match(src, /dir = await makeDigestDir\(retained, /);
  assert.ok(src.lastIndexOf('spawnSync(') < src.indexOf('makeDigestDir('), 'every suite runs before the directory is made');
  assert.ok(src.indexOf("'evidence.json'") > src.indexOf('.tap`'), 'evidence.json is written last, as the sentinel');
});

// N5 (AC1 clause c): nothing at the old fixed paths.
test('MSGR-11.234 N5: retained/ holds only static logs and digest directories, none of the old fixed-path outputs', async () => {
  const top = await readdir(edit.retained, { withFileTypes: true });
  const files = top.filter((e) => e.isFile()).map((e) => e.name);
  assert.deepEqual(files.filter((name) => !name.endsWith('.log')), [], 'only .log files sit directly in retained/');
  for (const name of edit.files) assert.ok(!files.includes(name), `${name} is not at the old fixed path`);
  for (const log of ['msgr-15-1-prefix-red.log', 'msgr-11-206-prefix-red.log']) assert.ok(files.includes(log), `${log} stays`);
});
