// TEST BUILD ONLY (MSGR-11.146-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/delivery/prefix-red-msgr-11-146.mjs <base-commit>` writes retained/msgr-11-146-prefix-red.log: the
// base tree (git archive into ./.prefix-red inside this checkout) overlaid with ONLY test/outbox.test.mjs (no production
// file, no other fixture change), built with the base sources, and its MSGR-11.146 tests run there. On the base every
// /^segment-\d+$/ inbox id counted toward the contiguity bound, so one stray non-canonical id made the mailbox unreadable:
// the stray-id tests must go red there, or they pin nothing. It exits non-zero unless that run was red, then removes
// ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once (absolute paths redacted). Mechanics
// as fixtures/delivery/prefix-red-msgr-11-120.mjs (MSGR-11.120).
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/delivery/prefix-red-msgr-11-146.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/outbox.test.mjs'];
const pattern = 'MSGR-11.146';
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
  for (const file of suites) await cp(`${root}${file}`, `${work}${file}`);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  status = run.status;
  const header = ['# MSGR-11.146-DESKTOP pre-fix red run on the BASE (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these files: ${suites.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern="${pattern}" ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/delivery/prefix-red-msgr-11-146.mjs.`, ''];
  await writeFile(new URL('retained/msgr-11-146-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
process.stdout.write(`base run exit ${status}; wrote test/fixtures/delivery/retained/msgr-11-146-prefix-red.log\n`);
if (status === 0) { process.stderr.write('the pre-fix run was GREEN: it pins nothing\n'); process.exit(1); }
