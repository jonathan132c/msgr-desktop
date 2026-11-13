// Controller-owned baseline run: only baseline-compatible test files are overlaid, never production code.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), base = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(base ?? '')) throw new Error('a full baseline commit is required');
const work = `${await mkdtemp(`${root}.profiles-prefix-red-`)}/`;
const overlay = ['test/profiles-regression.test.mjs', 'test/fixtures/chats/chats-ui.mjs'];
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]); await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 300000 });
  if (build.status !== 0) throw new Error('baseline build failed; no semantic red evidence retained');
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', overlay[0]], { cwd: work, encoding: 'utf8', timeout: 300000 });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`.split(work).join('<base>/').split(root).join('<repo>/');
  if (run.status === 0 || run.error || /ERR_MODULE_NOT_FOUND|SyntaxError|Cannot find module/.test(output)
    || [...output.matchAll(/^not ok \d+ - /gm)].length !== 3) throw new Error('baseline did not exhibit the three named behavioral failures');
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/prefix-red-profiles.log', import.meta.url), `# Baseline ${base}; test-only overlay: ${overlay.join(', ')}\n${output}`);
  process.stdout.write('retained three semantic baseline failures\n');
} finally { await rm(work, { recursive: true, force: true }); }
