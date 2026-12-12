// TEST BUILD ONLY (MSGR-11.234-DESKTOP): the REAL-producer proof that two branches which both edit src/renderer/index.html and
// regenerate the editor's retained proof merge without a conflict under retained/. `node test/fixtures/profile-edit/merge-proof-msgr-11-234.mjs
// <base-commit>` runs two modes, each in a temp repository OUTSIDE this checkout: `post-fix` (the working-tree candidate, from
// `git ls-files -co`) and `pre-fix` (`git archive <base>`). In each: commit a main, cut branches A and B from it, make a
// non-overlapping index.html edit on each (A after the first line, B before the last), run the real `npm run profile:edit-evidence`
// on each (a build, then the three editor suites) and commit, then merge A into main and main into B. Expected: post-fix merges
// clean with the two branches' own <digest16>/ directories; pre-fix conflicts on the four fixed-path files. Writes
// retained/msgr-11-234-merge-proof.log (paths redacted) and exits 1 on any other outcome. Not part of `npm run check`.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { arch, platform, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/profile-edit/merge-proof-msgr-11-234.mjs <base-commit>\n'); process.exit(2); }
const fixed = ['capability.tap', 'evidence.json', 'service.tap', 'ui.tap'].map((name) => `test/fixtures/profile-edit/retained/${name}`);
const html = 'src/renderer/index.html', retained = 'test/fixtures/profile-edit/retained';
const lines = [`# MSGR-11.234-DESKTOP real-producer merge proof. Base ${base}; host ${platform()}-${arch()}, node ${process.version}. Paths redacted.`];
let failed = false;

async function mode(name) {
  const dir = await mkdtemp(join(tmpdir(), `msgr-11-234-${name}-`)), repo = join(dir, 'repo'), out = [];
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  const must = (...args) => { const r = git(...args); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout; };
  try {
    await mkdir(repo);
    if (name === 'pre-fix') {
      execFileSync('git', ['archive', '--format=tar', '-o', join(dir, 'base.tar'), base], { cwd: root });
      execFileSync('tar', ['-xf', join(dir, 'base.tar'), '-C', repo]);
    } else {
      const listed = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
      for (const file of listed) {
        if (!existsSync(join(root, file)) || file.startsWith('.prefix-red/')) continue;
        await mkdir(dirname(join(repo, file)), { recursive: true });
        await cp(join(root, file), join(repo, file));
      }
    }
    must('init', '-q', '-b', 'main'); must('config', 'user.email', 't@t'); must('config', 'user.name', 't');
    await writeFile(join(repo, '.git/info/exclude'), 'node_modules\ndist\n');
    must('add', '-A'); must('commit', '-qm', 'main');
    await symlink(`${root}node_modules`, join(repo, 'node_modules'), 'dir');
    const before = new Set(await readdir(join(repo, retained)));
    const source = (await readFile(join(repo, html), 'utf8')).split('\n');
    const edits = { A: [source[0], '<!-- msgr-11.234 merge proof A -->', ...source.slice(1)],
      B: [...source.slice(0, -2), '<!-- msgr-11.234 merge proof B -->', ...source.slice(-2)] };
    for (const branch of ['A', 'B']) {
      must('checkout', '-q', '-b', branch, 'main');
      await writeFile(join(repo, html), edits[branch].join('\n'));
      const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
      const run = spawnSync('npm', ['run', 'profile:edit-evidence'], { cwd: repo, env, encoding: 'utf8', timeout: 1_500_000, maxBuffer: 64 * 1024 * 1024 });
      out.push(`${name} branch ${branch}: npm run profile:edit-evidence exit ${run.status}`);
      if (run.status !== 0) throw new Error(`producer failed on ${branch}:\n${run.stdout}${run.stderr}`);
      must('add', '-A'); must('commit', '-qm', `branch ${branch}`);
    }
    must('checkout', '-q', 'main'); const first = git('merge', '-q', '--no-edit', 'A');
    must('checkout', '-q', 'B'); const second = git('merge', '-q', '--no-edit', 'main');
    const unmerged = must('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean).sort();
    const added = (await readdir(join(repo, retained))).filter((n) => /^[0-9a-f]{16}$/.test(n) && !before.has(n)).sort();
    out.push(`${name}: merge A into main exit ${first.status}; merge main into B exit ${second.status}`,
      `${name}: unmerged paths: ${unmerged.length ? unmerged.join(', ') : '(none)'}`, `${name}: <digest16>/ directories added by the branches: ${added.join(', ') || '(none)'}`);
    const bothEdits = second.status === 0 && (await readFile(join(repo, html), 'utf8')).includes('merge proof A') && (await readFile(join(repo, html), 'utf8')).includes('merge proof B');
    const ok = name === 'post-fix'
      ? second.status === 0 && first.status === 0 && unmerged.length === 0 && added.length === 2 && bothEdits
      : second.status !== 0 && fixed.every((path) => unmerged.includes(path));
    out.push(`${name}: ${ok ? 'as expected' : 'UNEXPECTED'} (want ${name === 'post-fix' ? 'a clean merge with two digest directories' : 'a conflict on the four fixed-path files'})`);
    if (!ok) failed = true;
  } catch (error) {
    failed = true; out.push(`${name}: UNEXPECTED error: ${error.message}`);
  } finally { await rm(dir, { recursive: true, force: true }); }
  lines.push(...out.map((line) => line.split(dir).join('<tmp>')));
}

await mode('post-fix');
await mode('pre-fix');
const text = `${lines.join('\n')}\n`.split(root).join('<repo>/');
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/msgr-11-234-merge-proof.log', import.meta.url), text);
process.stdout.write(`${text}wrote test/fixtures/profile-edit/retained/msgr-11-234-merge-proof.log\n`);
if (failed) process.exit(1);
