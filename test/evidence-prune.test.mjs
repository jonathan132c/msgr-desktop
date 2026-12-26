// Digest-keyed evidence (test/evidence-dir.mjs): producers only add <base>/<digest16>/, and scripts/evidence-prune.mjs deletes
// ONLY stale 16-lowercase-hex directories, never static inputs, files or other names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { currentSets, pruneStale } from '../scripts/evidence-prune.mjs';
import { dropBranchLocalStale, evidenceDirt, evidenceSets, heal, healClean, heldOutsideBranch, restoreEvidence, staleProducers } from '../scripts/source-evidence.mjs';
import * as edit from './fixtures/profile-edit/evidence.mjs';
import { digestDir, digestName, finishProbe, heldByMain, makeDigestDir, reportFailed, writeEvidence } from './evidence-dir.mjs';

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
    'profile edit', 'transcript bench', 'search bench', 'messages latency', 'protection capability', 'startup bench', 'memory bench', 'performance report', 'release gate'],
  'every converted set (scripts/evidence-prune.mjs) is healed, the aggregate performance report after its benches (its digest folds in the upstream digests) and the release gate set last');
  const all = await staleProducers(sets, { exists: () => false, fresh: async () => false, failed: () => false });
  assert.deepEqual(all, ['probe', 'layout', 'voice:evidence', 'voice:ui-evidence', 'voice:record-ui-evidence', 'profile:evidence',
    'profile:ui-evidence', 'profile:edit-evidence', 'bench:transcript', 'bench:search', 'messages:evidence', 'protection:report', 'bench:startup', 'bench:memory', 'perf:report', 'release:evidence'],
  'each producer once, voice:evidence deduplicated, perf:report after both benches it aggregates, release:evidence last');
  assert.deepEqual(await staleProducers(sets, { exists: () => true, fresh: async () => true, failed: () => false }), [], 'nothing stale, nothing runs');
  assert.deepEqual(await staleProducers(sets, { exists: () => true, fresh: async () => false, failed: () => false }), ['probe'], 'an unfresh probe report re-runs the probe');
  const missingUi = (url) => !url.href.endsWith(`/record-ui-${process.platform}-${process.arch}.json`);
  assert.deepEqual(await staleProducers(sets, { exists: missingUi, fresh: async () => true, failed: () => false }), ['voice:record-ui-evidence']);
  const failedLayout = (url) => url.href.includes('/layout/reports/');
  assert.deepEqual(await staleProducers(sets, { exists: () => true, fresh: async () => true, failed: failedLayout }), ['layout'],
    'a sentinel recording a failed run (written by this branch) is stale, so a re-run regenerates instead of reading it as fresh');
});

// The heal loop itself (scripts/source-evidence.mjs heal): build once, each stale producer at most twice, done only when its
// sentinel is no longer stale; a producer that fails twice has its branch-local sentinels dropped and fails the phase.
test('heal retries a producer once, counts exit 0 without a fresh sentinel as failure, and drops sentinels on giving up', async () => {
  const sets = [['set', new URL('file:///x/'), 'a'.repeat(64), [['p', 'p.json'], ['q', 'q.json']]]];
  const scenario = async (outcomes, staleAfter) => {
    const calls = [], dropped = [], pending = new Set(['p', 'q']);
    const result = await heal(sets, {
      run: (script) => { calls.push(script); if (script === 'build') return true; const ok = outcomes[script].shift(); if (ok && !staleAfter.has(script)) pending.delete(script); return ok; },
      stale: async () => [...pending], drop: (_, script) => dropped.push(script), log: () => {} });
    return { result, calls, dropped };
  };
  let r = await scenario({ p: [true], q: [true] }, new Set());
  assert.deepEqual([r.result, r.calls, r.dropped], [{ ok: true, healed: ['p', 'q'] }, ['build', 'p', 'q'], []]);
  r = await scenario({ p: [false, true], q: [true] }, new Set());
  assert.deepEqual([r.result.ok, r.calls], [true, ['build', 'p', 'p', 'q']], 'a failed first run is retried once');
  r = await scenario({ p: [true, true], q: [true] }, new Set(['p']));
  assert.deepEqual([r.result, r.calls, r.dropped], [{ ok: false, failed: 'p' }, ['build', 'p', 'p'], ['p']],
    'exit 0 that leaves the sentinel stale is a failure; after the retry its sentinels are dropped and the phase fails');
  const none = await heal(sets, { run: () => assert.fail('nothing to run'), stale: async () => [], drop: () => {}, log: () => {} });
  assert.deepEqual(none, { ok: true, healed: [] });
  const noBuild = await heal(sets, { run: (s) => s !== 'build' && assert.fail('no producer without a build'), stale: async () => ['p'], drop: () => {}, log: () => {} });
  assert.deepEqual(noBuild, { ok: false, failed: 'build' });
});

test('reportFailed reads a failed or incomplete run; heldByMain is false for a file only this branch has', async () => {
  const root = await mkdtemp(join(tmpdir(), 'msgr-evidence-report-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  try {
    const at = (name) => pathToFileURL(join(root, name));
    const cases = { 'a.json': { result: 'fail' }, 'b.json': { status: 'incomplete' }, 'c.json': { code: 1 }, 'd.json': { result: 'pass', code: 0 },
      'e.json': { status: 'observed-controlled' } };
    for (const [name, body] of Object.entries(cases)) await writeFile(join(root, name), JSON.stringify(body));
    assert.deepEqual(Object.keys(cases).map((n) => reportFailed(at(n))), [true, true, true, false, false]);
    assert.equal(reportFailed(at('missing.json')), false);
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    git('add', 'a.json'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    assert.equal(heldByMain(at('a.json'), root), true); assert.equal(heldByMain(at('b.json'), root), false);
    assert.equal(heldByMain(at('missing.json'), root), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// voice:evidence writes TWO sets; a ticket that changes only recording sources leaves playback current and main-held, so the
// producer must skip a held set before running its suites (rewriting it would be refused and the recording set never written).
test('voice:evidence skips a set whose report main already holds, before running that set', async () => {
  const src = await readFile(new URL('fixtures/voice-notes/write-retained.mjs', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async function retain('));
  assert.ok(body.indexOf('heldByMain(') > 0 && body.indexOf('heldByMain(') < body.indexOf('spawn('), 'the held check runs before the suites');
  const guard = body.slice(body.indexOf('heldByMain('), body.indexOf('spawn('));
  assert.match(guard, /^heldByMain\(new URL\(reportName, digestDir\(retained, sourceDigest\)\)\)/); assert.match(guard, /\breturn;/);
});

// MSGR-11.234-DESKTOP: the profile editor's proof set is digest-keyed (test/fixtures/profile-edit/evidence.mjs), so BOTH scripts
// must list it with its CURRENT digest: the setup phase heals it, the weekly prune keeps it and deletes only its stale directories.
test('MSGR-11.234 N1: evidenceSets() and currentSets() register the profile-edit set at its current digest', async () => {
  const d = await edit.digest(), current = digestDir(edit.retained, d);
  const rows = (await evidenceSets()).filter(([, base]) => base.href === edit.retained.href);
  assert.equal(rows.length, 1, 'exactly one healed set under the editor\'s base');
  assert.equal(rows[0][0], 'profile edit'); assert.equal(rows[0][2], d);
  assert.deepEqual(rows[0][3], [['profile:edit-evidence', 'evidence.json']]);
  assert.deepEqual(await staleProducers(await evidenceSets(), { exists: (u) => !u.href.startsWith(current.href), fresh: async () => true, failed: () => false }),
    ['profile:edit-evidence'], 'with only the editor\'s sentinel missing the setup phase heals exactly it');
  const keep = (await currentSets()).filter(([base]) => base.href === edit.retained.href);
  assert.deepEqual(keep.map(([, digests]) => digests), [[d]], 'the prune keeps the editor\'s current digest');
  const root = await mkdtemp(join(tmpdir(), 'msgr-profile-edit-prune-'));
  try {
    const base = pathToFileURL(`${root}/`);
    await makeDigestDir(base, d); await makeDigestDir(base, 'e'.repeat(64)); await writeFile(new URL('static.log', base), '');
    assert.deepEqual(await pruneStale(base, keep[0][1].map(digestName)), ['eeeeeeeeeeeeeeee'], 'only the stale 16-hex directory goes');
    assert.deepEqual((await readdir(base)).sort(), [digestName(d), 'static.log'].sort());
  } finally { await rm(root, { recursive: true, force: true }); }
  const own = fileURLToPath(edit.retained), dir = (name) => ({ name, isDirectory: () => true }), removed = [];
  const out = dropBranchLocalStale(await evidenceSets(), { list: (p) => (p === own ? [dir(digestName(d)), dir('eeeeeeeeeeeeeeee')] : []),
    held: () => false, restore: () => assert.fail('nothing main holds'), remove: (p) => removed.push(p) });
  assert.deepEqual(removed, [`${own}eeeeeeeeeeeeeeee`], 'a branch-local stale editor directory is dropped, never the current one');
  assert.deepEqual(out.restored, []);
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

// A ticket that regenerates and then changes sources again (a repair round, a merge of main) left its first set behind, so
// every such PR carried two copies of each set. The heal drops a stale directory only this branch ever had; one main holds is
// never deleted (MSGR-11.233: it is restored to its merge-base copy, test/evidence-heal-restore.test.mjs); the current one and
// anything that is not a 16-hex directory are never touched.
test('the heal drops stale digest directories only this branch had, restores main\'s, and never touches the current one or other names', () => {
  const base = new URL('file:///repo/test/layout/reports/'), other = new URL('file:///repo/test/probe/reports/');
  const cur = 'c'.repeat(64), cur2 = 'd'.repeat(64);
  const sets = [['layout', base, cur, []], ['probe', other, cur2, []]];
  const dir = (name) => ({ name, isDirectory: () => true }), file = (name) => ({ name, isDirectory: () => false });
  const tree = { '/repo/test/layout/reports/': [dir('cccccccccccccccc'), dir('1111111111111111'), dir('2222222222222222'), dir('notes'), file('3333333333333333')],
    '/repo/test/probe/reports/': [dir('dddddddddddddddd'), dir('4444444444444444')] };
  const onMain = new Set(['/repo/test/layout/reports/2222222222222222']), removed = [], asked = [];
  const answer = (verdict) => (d) => { asked.push(d); return verdict; };
  const out = dropBranchLocalStale(sets, { cwd: '/repo/', list: (d) => tree[d], held: (d) => onMain.has(d), restore: answer('restored'), remove: (d) => removed.push(d) });
  assert.deepEqual(removed, ['/repo/test/layout/reports/1111111111111111', '/repo/test/probe/reports/4444444444444444']);
  assert.deepEqual(out, { dropped: ['test/layout/reports/1111111111111111', 'test/probe/reports/4444444444444444'], restored: ['test/layout/reports/2222222222222222'] });
  assert.deepEqual(asked, ['/repo/test/layout/reports/2222222222222222'], 'only the held stale directory is restored: not the current sets, 1111, notes or a file');
  const held = (verdict) => dropBranchLocalStale(sets, { cwd: '/repo/', list: (d) => tree[d], held: () => true, restore: answer(verdict), remove: () => assert.fail('held dirs stay') });
  assert.deepEqual(held('restored').restored, ['test/layout/reports/1111111111111111', 'test/layout/reports/2222222222222222', 'test/probe/reports/4444444444444444']);
  for (const verdict of ['none', 'unchanged', 'refused']) assert.deepEqual(held(verdict), { dropped: [], restored: [] }, `${verdict}: the directory is kept and not listed`);
  assert.deepEqual(dropBranchLocalStale(sets, { cwd: '/repo/', list: () => { throw new Error('ENOENT'); }, held: () => false, restore: () => assert.fail(), remove: () => assert.fail() }),
    { dropped: [], restored: [] }, 'a missing base drops and restores nothing');
});

// The real predicate behind the drop, on a temp repo: only a directory this branch alone ever had may go. Deleting one main
// held at the fork (and pruned since) or one a merge of main brought in would make the branch's net diff "delete + add",
// which git reads as rename/rename against main.
test('heldOutsideBranch keeps every directory but one this branch alone added', async () => {
  const root = await mkdtemp(join(tmpdir(), 'msgr-evidence-held-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  const put = async (dir) => { await mkdir(join(root, dir), { recursive: true }); await writeFile(join(root, dir, 'r.json'), dir); };
  const held = (dir) => heldOutsideBranch(join(root, dir), root);
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    await put('ev/d0'); git('add', '-A'); git('commit', '-qm', 'base: main holds d0');
    git('checkout', '-qb', 'ticket'); await put('ev/db'); git('add', '-A'); git('commit', '-qm', 'ticket adds db');
    git('checkout', '-q', 'main'); git('rm', '-rq', 'ev/d0'); await put('ev/d2'); git('add', '-A'); git('commit', '-qm', 'prune d0, add d2');
    git('update-ref', 'refs/remotes/origin/main', 'main'); git('checkout', '-q', 'ticket');
    assert.equal(held('ev/db'), false, 'added only on this branch: droppable');
    assert.equal(held('ev/d0'), true, 'main held it at the fork and pruned it since: keep (deleting it is the rename/rename case)');
    await put('ev/untracked'); assert.equal(held('ev/untracked'), false, 'never committed anywhere: droppable');
    git('update-ref', 'refs/remotes/origin/main', 'main~1');
    git('merge', '-q', '--no-edit', 'main');
    assert.equal(held('ev/d2'), true, 'brought in by a merge of main, even past a stale origin/main: keep');
    git('update-ref', '-d', 'refs/remotes/origin/main');
    assert.equal(held('ev/db'), true, 'without origin/main nothing is provably branch-only');
  } finally { await rm(root, { recursive: true, force: true }); }
});

// A heal that fails part-way must leave the evidence roots as it found them: the lane treats a tracked file differing from the
// index, or a new untracked file, as a candidate changed after its readiness review, and records a red run as INCOMPLETE, so
// the repair round never sees the failing producer (MSGR-15.5/15.6 parked on exactly that, 2026-12-10).
test('restoreEvidence undoes only the failed run\'s own evidence writes and keeps prior dirt and other paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'msgr-evidence-restore-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  const put = async (path, body) => { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), body); };
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    for (const p of ['ev/d1/rewritten.tap', 'ev/d1/sentinel.json', 'ev/d1/dirty-before.tap', 'ev/d1/staged.tap', 'src/app.ts']) await put(p, `committed ${p}`);
    git('add', '-A'); git('commit', '-qm', 'base');
    await put('ev/d1/staged.tap', 'the staged candidate'); git('add', 'ev/d1/staged.tap');
    await put('ev/d1/dirty-before.tap', 'an edit that predates the heal'); await put('ev/d1/new-before.json', 'untracked before');
    const before = evidenceDirt(['ev'], root);
    assert.deepEqual(before, { changed: ['ev/d1/dirty-before.tap'], added: ['ev/d1/new-before.json'] });
    // The failed run: rewrites a tracked file, drops a tracked sentinel, writes a new set; a source edit is outside the roots.
    await put('ev/d1/rewritten.tap', 'partial rerun'); await rm(join(root, 'ev/d1/sentinel.json')); await put('ev/d1/staged.tap', 'partial rerun');
    await put('ev/d2/report.json', '{"pass":false}'); await put('src/app.ts', 'not evidence');
    const undone = restoreEvidence(['ev'], before, root);
    assert.deepEqual(undone.sort(), ['ev/d1/rewritten.tap', 'ev/d1/sentinel.json', 'ev/d1/staged.tap', 'ev/d2/report.json']);
    assert.equal(await readFile(join(root, 'ev/d1/staged.tap'), 'utf8'), 'the staged candidate', 'restored from the index, not HEAD');
    assert.equal(await readFile(join(root, 'ev/d1/rewritten.tap'), 'utf8'), 'committed ev/d1/rewritten.tap');
    assert.equal(await readFile(join(root, 'ev/d1/sentinel.json'), 'utf8'), 'committed ev/d1/sentinel.json');
    assert.deepEqual(evidenceDirt(['ev'], root), before, 'exactly the pre-heal dirt remains under the roots');
    assert.equal(await readFile(join(root, 'src/app.ts'), 'utf8'), 'not evidence', 'paths outside the roots are never touched');
    assert.deepEqual(restoreEvidence(['ev'], before, root), [], 'a second call has nothing to undo');
  } finally { await rm(root, { recursive: true, force: true }); }
});

// The entrypoint's wiring (healClean): a failing heal ends on the pre-run evidence roots, a passing one keeps what it wrote,
// and a git error never swallows the heal's own result.
test('healClean undoes a failed heal\'s writes, keeps a passing heal\'s, and survives git errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'msgr-evidence-healclean-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  const write = (path, body) => async () => { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), body); };
  const logs = [], log = (line) => logs.push(line);
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    await write('ev/d1/cases.json', 'committed')(); git('add', '-A'); git('commit', '-qm', 'base');
    const failing = async () => { await write('ev/d1/cases.json', 'partial')(); await write('ev/d2/report.json', '{}')(); return { ok: false, failed: 'p' }; };
    assert.deepEqual(await healClean([], { run: failing, roots: ['ev'], cwd: root, log }), { ok: false, failed: 'p' });
    assert.deepEqual(evidenceDirt(['ev'], root), { changed: [], added: [] }, 'the failed run left nothing behind');
    assert.match(logs.at(-1), /undid 2 evidence write/);
    const passing = async () => { await write('ev/d3/report.json', '{}')(); return { ok: true, healed: ['p'] }; };
    assert.deepEqual(await healClean([], { run: passing, roots: ['ev'], cwd: root, log }), { ok: true, healed: ['p'] });
    assert.deepEqual(evidenceDirt(['ev'], root).added, ['ev/d3/report.json'], 'a passing heal keeps its new evidence');
    const notRepo = await mkdtemp(join(tmpdir(), 'msgr-evidence-norepo-'));
    try {
      const result = await healClean([], { run: async () => ({ ok: false, still: ['q'] }), roots: ['ev'], cwd: notRepo, log });
      assert.deepEqual(result, { ok: false, still: ['q'] }, 'outside a repo the heal result still stands');
      assert.match(logs.at(-1), /cannot measure the evidence roots/);
    } finally { await rm(notRepo, { recursive: true, force: true }); }
  } finally { await rm(root, { recursive: true, force: true }); }
});
