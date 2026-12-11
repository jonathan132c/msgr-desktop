// TEST BUILD ONLY (MSGR-34.4-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as prefix-red-msgr-11-71.mjs. `node test/fixtures/chats/prefix-red-msgr-34-4.mjs <base-commit>` exports the base
// tree (git archive) into ./.prefix-red-msgr-34-4 inside this checkout, overlays ONLY the three suites carrying the MSGR-34.4
// tests (no production file, no fixture), builds it with the base sources, runs them there and writes
// retained/msgr-34-4-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then
// removes the scratch directory.
// Expected RED: chats.test.mjs 'MSGR-34.4 AC1 timeLabel 7+ days ...' ('3 Dec' / '6 Dec 2025'), 'MSGR-34.4 AC3 the chats boundary ...'
// (Jonas '3 Dec'; Mara 'Mon' already holds), the 'chats modules log nothing' scan (calendar-days.ts does not exist at the base),
// chats-capability.test.mjs 'MSGR-34.4 AC3 the production chat list ...', and calendar-days.test.mjs as a whole at load
// (ERR_MODULE_NOT_FOUND, a red by ABSENCE, the weakest of the reds). Expected GREEN: 'MSGR-34.4 AC1 timeLabel cutoffs ...' (a
// control: the cutoffs are preserved, not introduced) and every other pre-existing test in the overlaid suites.
// Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red-msgr-34-4/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/chats/prefix-red-msgr-34-4.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/chats.test.mjs', 'test/chats-capability.test.mjs', 'test/calendar-days.test.mjs'];
const overlay = [...suites];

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
  const header = ['# MSGR-34.4-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    '# Expected RED: the 7+ days date-form test, the AC3 boundary test, the AC3 production chat-list test, the logs-nothing scan (no calendar-days.ts at the base)',
    '# and calendar-days.test.mjs at load (ERR_MODULE_NOT_FOUND: a red by absence). Expected GREEN: the cutoffs control test and every other existing test.',
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/chats/prefix-red-msgr-34-4.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-34-4-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/chats/retained/msgr-34-4-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
