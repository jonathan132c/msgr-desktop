// TEST BUILD ONLY (MSGR-11.163-DESKTOP): the retained PRE-FIX red run of the fast-follow regressions (the fix-cause rubric:
// the signal before the diff), the same procedure as prefix-red-msgr-11-76.mjs. `node test/fixtures/search/prefix-red-msgr-11-163.mjs
// <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY test/search.test.mjs
// and test/toasts-ui.test.mjs (no production file), builds it with the base sources, runs the tests named MSGR-11.163 there and
// writes retained/msgr-11-163-prefix-red.log (the command, base, host and node:test output, absolute paths redacted), then
// removes ./.prefix-red. Expected red, each on its own assertion: N3 (the base derive gives a chat the 4-entry LRU evicted a new
// revision although nothing it shows changed), N4 (the base #toasts rule has no max-height / overflow) and N5 (the base
// .toast-avatar default is the accent-soft pair, not the row's neutral --color-raised). Nit 2 is a comment (no red exists) and
// nit 1's memory effect has no test-reachable object (its observable half is N3). A timeout, an import failure or a green test
// is not reproduction evidence. Not part of `npm run check`.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/search/prefix-red-msgr-11-163.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/search.test.mjs', 'test/toasts-ui.test.mjs'];
const pattern = '^MSGR-11\\.163 ', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = ['MSGR-11.163 N3 ', 'MSGR-11.163 N4: ', 'MSGR-11.163 N5: '];
const reasons = ['evicted, then re-derived unchanged', 'capped at the viewport minus the inset', 'color-raised'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of suites) await cp(`${root}${file}`, `${work}${file}`);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 120_000 });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8', timeout: 300_000 });
  if (run.error || run.signal || run.status !== 1) throw new Error(`expected the pre-fix assertions to fail; got exit ${run.status}, signal ${run.signal}, error ${run.error?.code ?? 'none'}`);
  const failures = [...run.stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  const passes = [...run.stdout.matchAll(/^ok \d+ - (MSGR-11\.163 .+)$/gm)].map((m) => m[1]);
  if (passes.length || failures.length !== expected.length || !expected.every((name) => failures.some((f) => f.startsWith(name)))
    || !reasons.every((reason) => run.stdout.includes(reason))) {
    throw new Error(`pre-fix run did not reproduce the regression on its own assertions; retained evidence was not overwritten\n${run.stdout}`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.163-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${suites.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/search/prefix-red-msgr-11-163.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-163-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/search/retained/msgr-11-163-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
