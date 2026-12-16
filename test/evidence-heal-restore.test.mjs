// MSGR-11.233-DESKTOP: the setup phase's heal (scripts/source-evidence.mjs dropBranchLocalStale) puts a stale evidence set that
// main holds (or held at the fork) back to its merge-base copy, file by file, instead of leaving the branch's rewrite of it.
// Left alone, the branch's net diff modified a file inside a directory the weekly prune PR deletes, and merging that prune
// failed with modify/delete conflicts (MSGR-15.9, PR #194). Every case runs on a temp repo with the production git predicate
// (heldOutsideBranch) and the production restore, with only `cwd` injected. Pre-fix red run:
// fixtures/ci/prefix-red-msgr-11-233-desktop.mjs <base> (retained/msgr-11-233-desktop-prefix-red.log).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { dropBranchLocalStale, heldOutsideBranch } from '../scripts/source-evidence.mjs';

const STALE = 'b'.repeat(16), CURRENT = 'c'.repeat(16), BRANCH_ONLY = 'd'.repeat(16), CURRENT_DIGEST = 'c'.repeat(64);

/** Deterministic binary bytes (every byte value, CR/LF included), `size` long: a PNG-sized file, never valid text. */
const bytes = (size, seed) => { const b = Buffer.alloc(size); for (let i = 0; i < size; i++) b[i] = (i * 131 + seed) & 255; return b; };
const BIG = 1.5 * 1024 * 1024; // past execFileSync's 1 MiB default buffer: a restore that forgot maxBuffer would quietly do nothing

async function withRepo(run) {
  const box = await mkdtemp(join(tmpdir(), 'msgr-evidence-heal-'));
  const root = join(box, 'repo');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const show = (rev, path) => execFileSync('git', ['show', `${rev}:${path}`], { cwd: root, maxBuffer: 1 << 28 });
  const put = async (path, body) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), body); };
  const commit = (message) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  try {
    await mkdir(root);
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    git('config', 'core.autocrlf', 'false'); git('config', 'commit.gpgsign', 'false');
    await run({ box, root, git, show, put, commit });
  } finally { await rm(box, { recursive: true, force: true }); }
}

/** The production heal on `root`: its real held predicate and restore; the pre-fix function answers an array (all dropped). */
function runHeal(root) {
  const sets = [['t', pathToFileURL(`${root}/ev/`), CURRENT_DIGEST, []]];
  const out = dropBranchLocalStale(sets, { cwd: root, held: (d) => heldOutsideBranch(d, root) });
  return Array.isArray(out) ? { dropped: out, restored: [] } : out;
}
const names = (paths) => paths.map((p) => p.split('/').at(-1));

async function files(dir, prefix = '') {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...await files(join(dir, e.name), `${prefix}${e.name}/`)); else out.push(`${prefix}${e.name}`);
  }
  return out.sort();
}
const exists = (path) => stat(path).then(() => true, () => false);

/** The set directory equals `rev`'s copy: the same file names and, per file, the same bytes. */
async function assertEqualsTree(r, rev, name) {
  const want = r.git('ls-tree', '-r', '--name-only', rev, '--', `ev/${name}/`).split('\n').filter(Boolean).map((p) => p.slice(`ev/${name}/`.length)).sort();
  assert.deepEqual(await files(join(r.root, 'ev', name)), want, 'the same file names as the source copy');
  for (const file of want) {
    assert.ok((await readFile(join(r.root, 'ev', name, file))).equals(r.show(rev, `ev/${name}/${file}`)), `${file} is byte-identical to ${rev}`);
  }
}

/** The weekly prune PR on main (it deletes the set), then the ticket merges origin/main: no conflict, and the set is gone. */
async function mergePrune(r, { gone }) {
  r.git('checkout', '-q', 'main'); r.git('rm', '-rq', `ev/${STALE}`); r.commit('prune the stale set');
  r.git('update-ref', 'refs/remotes/origin/main', 'main'); r.git('checkout', '-q', 'ticket');
  r.git('merge', '--no-edit', 'origin/main'); // throws on a conflict
  assert.equal(r.git('ls-files', '-u'), '', 'no unmerged path');
  if (gone) assert.equal(await exists(join(r.root, 'ev', STALE)), false, 'the pruned set is gone');
}

test('MSGR-11.233 N1: the MSGR-15.9 shape: a rewritten file of a main-held stale set is restored, so the prune merges clean', async () => {
  await withRepo(async (r) => {
    await r.put(`ev/${STALE}/a.png`, bytes(BIG, 1)); await r.put(`ev/${STALE}/b.png`, bytes(2048, 2)); await r.put(`ev/${STALE}/report.json`, '{"main":true}\n');
    const c1 = r.commit('main holds the set');
    r.git('update-ref', 'refs/remotes/origin/main', 'main'); r.git('checkout', '-qb', 'ticket');
    await r.put(`ev/${CURRENT}/report.json`, '{"current":true}\n'); await r.put(`ev/${STALE}/a.png`, bytes(BIG, 9));
    r.commit('ticket regenerates and rewrites a.png');
    const out = runHeal(r.root);
    assert.deepEqual([out.restored, out.dropped], [[`ev/${STALE}`], []]);
    await assertEqualsTree(r, c1, STALE);
    assert.equal(await readFile(join(r.root, 'ev', CURRENT, 'report.json'), 'utf8'), '{"current":true}\n', 'the current set is untouched');
    r.commit('the heal');
    assert.equal(r.git('diff', '--name-only', '--diff-filter=MD', `${c1}...HEAD`, '--', `ev/${STALE}/`), '', 'nothing modified or deleted in the set');
    await mergePrune(r, { gone: true });
    assert.equal(await exists(join(r.root, 'ev', CURRENT, 'report.json')), true, 'the current set survives the prune merge');
  });
});

test('MSGR-11.233 N2: a deleted file comes back and a branch-added file, committed or not, goes', async () => {
  await withRepo(async (r) => {
    await r.put(`ev/${STALE}/a.png`, bytes(4096, 3)); await r.put(`ev/${STALE}/b.png`, bytes(4096, 4));
    const c1 = r.commit('main holds the set');
    r.git('update-ref', 'refs/remotes/origin/main', 'main'); r.git('checkout', '-qb', 'ticket');
    r.git('rm', '-q', `ev/${STALE}/b.png`);
    await r.put(`ev/${STALE}/extra.png`, bytes(512, 5)); await r.put(`ev/${STALE}/sub/deep.png`, bytes(512, 6));
    r.commit('ticket deletes b.png and adds files inside the held set');
    await r.put(`ev/${STALE}/stray.json`, '{}'); await r.put(`ev/${STALE}/scratch/x.png`, bytes(64, 7)); // untracked
    const out = runHeal(r.root);
    assert.deepEqual(out.restored, [`ev/${STALE}`]);
    await assertEqualsTree(r, c1, STALE);
    for (const gone of ['sub', 'scratch']) assert.equal(await exists(join(r.root, 'ev', STALE, gone)), false, `the emptied ${gone}/ directory is removed`);
    r.commit('the heal');
    assert.equal(r.git('diff', '--name-only', '--diff-filter=MD', `${c1}...HEAD`, '--', `ev/${STALE}/`), '');
  });
});

test('MSGR-11.233 N3: a merge-base without the set falls back to origin/main\'s copy', async () => {
  await withRepo(async (r) => {
    await r.put('README.md', 'base\n'); const c0 = r.commit('base');
    r.git('checkout', '-qb', 'ticket');
    r.git('checkout', '-q', 'main');
    await r.put(`ev/${STALE}/a.png`, bytes(8192, 11)); await r.put(`ev/${STALE}/b.png`, bytes(8192, 12));
    r.commit('main adds the set after the fork');
    r.git('update-ref', 'refs/remotes/origin/main', 'main'); r.git('checkout', '-q', 'ticket');
    await r.put(`ev/${STALE}/a.png`, bytes(8192, 21)); await r.put(`ev/${STALE}/extra.png`, bytes(256, 22));
    r.commit('ticket adds the same digest directory on its own, with other bytes');
    assert.equal(r.git('merge-base', 'HEAD', 'origin/main'), c0);
    assert.equal(r.git('ls-tree', '-r', '--name-only', c0, '--', `ev/${STALE}/`), '', 'the merge-base has no such path');
    const out = runHeal(r.root);
    assert.deepEqual(out.restored, [`ev/${STALE}`]);
    await assertEqualsTree(r, 'origin/main', STALE);
    r.commit('the heal');
    await mergePrune(r, { gone: false }); // identical to main's adds, then main deletes: nothing to conflict
  });
});

test('MSGR-11.233 N4: the merged-in shape: a main merge resolved to the branch\'s bytes is restored to the merge-base copy', async () => {
  await withRepo(async (r) => {
    await r.put('README.md', 'base\n'); r.commit('base');
    r.git('checkout', '-qb', 'ticket');
    await r.put(`ev/${STALE}/a.png`, bytes(8192, 31)); r.commit('ticket adds the set on its own');
    r.git('checkout', '-q', 'main');
    await r.put(`ev/${STALE}/a.png`, bytes(8192, 32)); await r.put(`ev/${STALE}/b.png`, bytes(8192, 33));
    const c1 = r.commit('main adds the set after the fork');
    r.git('update-ref', 'refs/remotes/origin/main', 'main'); r.git('checkout', '-q', 'ticket');
    assert.throws(() => r.git('merge', '--no-edit', 'main'), (e) => /CONFLICT/.test(e.stdout), 'both added a.png with other bytes');
    r.git('checkout', '--ours', '--', `ev/${STALE}/a.png`); r.commit('merge main, a.png resolved to the branch\'s own bytes');
    assert.equal(r.git('merge-base', 'HEAD', 'origin/main'), c1, 'the merge made main\'s commit the merge-base');
    const out = runHeal(r.root);
    assert.deepEqual(out.restored, [`ev/${STALE}`]);
    await assertEqualsTree(r, c1, STALE);
    r.commit('the heal');
    assert.equal(r.git('diff', '--name-only', '--diff-filter=MD', `${c1}...HEAD`, '--', `ev/${STALE}/`), '');
    await mergePrune(r, { gone: true });
  });
});

test('MSGR-11.233 control: current and branch-added sets are untouched, a branch-only stale set is still dropped', async () => {
  await withRepo(async (r) => {
    await r.put('README.md', 'base\n'); r.commit('base');
    r.git('update-ref', 'refs/remotes/origin/main', 'main'); r.git('checkout', '-qb', 'ticket');
    await r.put(`ev/${CURRENT}/report.json`, '{"current":true}\n'); await r.put(`ev/${CURRENT}/a.png`, bytes(1024, 41));
    await r.put(`ev/${BRANCH_ONLY}/report.json`, '{"old":true}\n');
    r.commit('ticket adds a current and an older set');
    const old = new Date(1_000_000_000_000);
    const before = {};
    for (const file of ['report.json', 'a.png']) { await utimes(join(r.root, 'ev', CURRENT, file), old, old); before[file] = (await stat(join(r.root, 'ev', CURRENT, file))).mtimeMs; }
    const out = runHeal(r.root);
    assert.deepEqual([names(out.dropped), out.restored], [[BRANCH_ONLY], []]);
    assert.equal(await exists(join(r.root, 'ev', BRANCH_ONLY)), false);
    for (const file of ['report.json', 'a.png']) assert.equal((await stat(join(r.root, 'ev', CURRENT, file))).mtimeMs, before[file], `${file} was not rewritten`);
    assert.equal(r.git('status', '--porcelain', '--', `ev/${CURRENT}/`), '');
  });
});

test('MSGR-11.233 control: a main-held stale set the branch did not modify gets zero writes', async () => {
  await withRepo(async (r) => {
    await r.put(`ev/${STALE}/a.png`, bytes(2048, 51)); await r.put(`ev/${STALE}/report.json`, '{}\n');
    r.commit('main holds the set');
    r.git('update-ref', 'refs/remotes/origin/main', 'main'); r.git('checkout', '-qb', 'ticket');
    await r.put(`ev/${CURRENT}/report.json`, '{}\n'); r.commit('ticket adds the current set');
    const old = new Date(1_000_000_000_000), before = {};
    for (const file of ['a.png', 'report.json']) { await utimes(join(r.root, 'ev', STALE, file), old, old); before[file] = (await stat(join(r.root, 'ev', STALE, file))).mtimeMs; }
    const out = runHeal(r.root);
    assert.deepEqual([out.dropped, out.restored], [[], []]);
    for (const file of ['a.png', 'report.json']) assert.equal((await stat(join(r.root, 'ev', STALE, file))).mtimeMs, before[file], `${file} was not rewritten`);
    assert.equal(r.git('status', '--porcelain', '--', `ev/${STALE}/`), '');
  });
});

test('MSGR-11.233 control: without an origin/main ref nothing is restored or dropped', async () => {
  await withRepo(async (r) => {
    await r.put(`ev/${STALE}/a.png`, bytes(2048, 61)); r.commit('the set');
    r.git('checkout', '-qb', 'ticket');
    await r.put(`ev/${STALE}/a.png`, bytes(2048, 62)); await r.put(`ev/${BRANCH_ONLY}/report.json`, '{}\n'); r.commit('ticket rewrites and adds');
    const out = runHeal(r.root);
    assert.deepEqual([out.dropped, out.restored], [[], []]);
    assert.ok((await readFile(join(r.root, 'ev', STALE, 'a.png'))).equals(bytes(2048, 62)), 'the branch bytes stay: nothing is provably main\'s');
    assert.equal(await exists(join(r.root, 'ev', BRANCH_ONLY)), true);
  });
});

test('MSGR-11.233 control: a shallow clone restores nothing', async () => {
  await withRepo(async (r) => {
    await r.put('README.md', 'base\n'); r.commit('base');
    await r.put(`ev/${STALE}/a.png`, bytes(2048, 71)); r.commit('main holds the set');
    const clone = join(r.box, 'clone');
    execFileSync('git', ['clone', '-q', '--depth', '1', `file://${r.root}`, clone], { stdio: 'ignore' });
    const git = (...args) => execFileSync('git', args, { cwd: clone, encoding: 'utf8' }).trim();
    assert.equal(git('rev-parse', '--is-shallow-repository'), 'true');
    await writeFile(join(clone, 'ev', STALE, 'a.png'), bytes(2048, 72));
    const out = runHeal(clone);
    assert.deepEqual([out.dropped, out.restored], [[], []]);
    assert.ok((await readFile(join(clone, 'ev', STALE, 'a.png'))).equals(bytes(2048, 72)), 'the working bytes stay');
  });
});
