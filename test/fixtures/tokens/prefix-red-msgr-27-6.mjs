// TEST BUILD ONLY (MSGR-27.6-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as prefix-red-msgr-27-16.mjs. `node test/fixtures/tokens/prefix-red-msgr-27-6.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY test/neutral-fade.test.mjs and its stylesheet reader
// test/fixtures/tokens/css-cascade.mjs (no production file, and not test/layout/neutral-fade.mjs), runs the test there (it reads
// sources only, so nothing is built) and writes retained/msgr-27-6-prefix-red.log (the command, the base, the host and the
// node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red: the artifact has no gradient.neutral-fade
// and tokens.css no --color-neutral-fade, the Multi button, an unselected chip and a received bubble resolve to transparent / none /
// --color-raised, the rows are missing from press.css's host and no-fill lists, and the measured verdict module is absent. The AC2
// matrix is red only through its gradient-stops assertion (the colours already exist). AC4 cannot be red on the base (it is a
// no-regression guard); its red proof is the in-test broken candidate with the :disabled rule removed. Not part of `npm run check`;
// the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/tokens/prefix-red-msgr-27-6.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/neutral-fade.test.mjs'];
const overlay = [...suites, 'test/fixtures/tokens/css-cascade.mjs'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 300_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-27.6-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; sources only, nothing built.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/tokens/prefix-red-msgr-27-6.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-27-6-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/tokens/retained/msgr-27-6-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
