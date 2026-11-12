// TEST BUILD ONLY (MSGR-16.9-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/settings/prefix-red.mjs. `node test/fixtures/backups/prefix-red.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY this ticket's suites and their test fixtures (no
// production file), builds it with the base sources, runs the suites there and writes retained/prefix-red-backups.log (the
// command, the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red: the
// base has no backups.ts / backups-boundary.ts and no backupStatusSync kind (the sync, capability, UI and contract suites fail at
// module load), no contracts/msgr-16-9-desktop.yaml, and its #backups section is the static unavailable markup with no
// #backups-key line (the updated MSGR-16.12 pin in settings-nav-ui.test.mjs). Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/backups/prefix-red.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/backup-sync.test.mjs', 'test/backups-capability.test.mjs', 'test/backups-ui.test.mjs', 'test/backup-contract.test.mjs',
  'test/settings-nav-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/backups/state.mjs', 'test/fixtures/settings/dom.mjs', 'test/fixtures/settings/settings-ui.mjs'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-16.9-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/backups/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/prefix-red-backups.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/backups/retained/prefix-red-backups.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
