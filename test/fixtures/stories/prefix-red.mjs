// TEST BUILD ONLY (MSGR-23.4): controller-owned pre-fix proof, following fixtures/backups/prefix-red.mjs.
// Exports a specified base INSIDE this worktree, overlays tests only, builds that base and retains its red output.
// No production source or contract is overlaid; no receipt is written unless the build succeeded and the tests failed.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) {
  process.stderr.write('usage: node test/fixtures/stories/prefix-red.mjs <base-commit>\n'); process.exit(2);
}
const suites = ['test/stories.test.mjs', 'test/stories-capability.test.mjs', 'test/stories-ui.test.mjs', 'test/story-contract.test.mjs', 'test/settings-nav-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/stories/state.mjs', 'test/fixtures/stories/stories-ui.mjs', 'test/fixtures/settings/dom.mjs',
  'test/fixtures/settings/settings-ui.mjs', 'test/fixtures/messages/harness.mjs'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root, timeout: 60_000 });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work], { timeout: 60_000 });
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) {
    await mkdir(new URL('.', `file://${work}${file}`), { recursive: true });
    await cp(`${root}${file}`, `${work}${file}`);
  }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (build.status !== 0) throw new Error('pre-fix base build did not complete successfully');
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (run.error || run.signal || run.status === null || run.status === 0) throw new Error('pre-fix proof did not produce a completed failing test run');
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-23.4-DESKTOP pre-fix red run.',
    `# Base: ${base} (git archive); overlaid tests only: ${overlay.join(', ')}.`,
    `# Command: node --test ${suites.join(' ')} (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/prefix-red-stories.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/stories/retained/prefix-red-stories.log\n`);
} finally { await rm(work, { recursive: true, force: true }); }
