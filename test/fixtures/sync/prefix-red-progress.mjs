// TEST BUILD ONLY (MSGR-11.125-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/sync/prefix-red-progress.mjs <base-commit>` writes retained/prefix-red-progress-writes.log: the base tree
// (git archive into ./.prefix-red inside this checkout) overlaid with ONLY the new suite test/sync-progress-writes.test.mjs and
// its retained measurement (no production file, no other fixture change), built with the base sources and run there. On the
// base every accepted chunk re-puts profile/linked-state-sync with the whole processed-guid window (up to 1024 guids), and
// each such put re-seals the whole `profile` namespace, applied snapshot included, so the write assertions must go red there,
// or they pin nothing. It exits non-zero unless that run was red, then removes ./.prefix-red. Nothing here is part of
// `npm run check`; the log is retained once (absolute paths redacted). Mechanics as fixtures/sync/prefix-red.mjs (MSGR-11.123).
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/sync/prefix-red-progress.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/sync-progress-writes.test.mjs'];
const overlay = [...suites, 'test/fixtures/sync/retained/progress-writes.json'];
const redact = (s) => (s ?? '').split(work).join('<base>/').split(root).join('<repo>/');
await mkdir(new URL('retained/', import.meta.url), { recursive: true });

let status = null;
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
  status = run.status;
  const header = ['# MSGR-11.125-DESKTOP pre-fix red run on the BASE (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/sync/prefix-red-progress.mjs.`, ''];
  await writeFile(new URL('retained/prefix-red-progress-writes.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
process.stdout.write(`base run exit ${status}; wrote test/fixtures/sync/retained/prefix-red-progress-writes.log\n`);
if (status === 0) { process.stderr.write('the pre-fix run was GREEN: it pins nothing\n'); process.exit(1); }
