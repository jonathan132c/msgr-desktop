// TEST BUILD ONLY (MSGR-11.76-DESKTOP): the retained PRE-FIX red run of the transcript-cache release regression (the
// fix-cause rubric: the signal before the diff), the same procedure as fixtures/unlink/prefix-red-msgr-11-136.mjs. `node
// test/fixtures/search/prefix-red-msgr-11-76.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside
// this checkout, overlays ONLY test/search-release.test.mjs and test/transcript-ui.test.mjs (no production file), builds it
// with the base sources, runs the tests named MSGR-11.76 there and writes retained/msgr-11-76-prefix-red.log (the command, base, host and node:test output,
// absolute paths redacted), then removes ./.prefix-red. Expected red, each on its own assertion: N1 (with the store closed
// as main.ts's closeStore does, the base search cache still pins the closed store handle: no release exists, and derive()
// purges only when something derives again), N2 (the base closeStore never releases the search cache) and N5 (the base
// transcript.js re-anchors on what shows after a receive evicted the anchored message, so the next shown one jumps). A timeout of the
// whole run, an import failure or a green test is not reproduction evidence. Not part of `npm run check`.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/search/prefix-red-msgr-11-76.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/search-release.test.mjs', 'test/transcript-ui.test.mjs'];
const pattern = '^MSGR-11\\.76 ', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = ['MSGR-11.76 N1: ', 'MSGR-11.76 N2: ', 'MSGR-11.76 N5 '];
const reasons = ['the search cache still pins the closed store', 'closeStore must call search.release()', 'the next shown message did not move'];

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
  const passes = [...run.stdout.matchAll(/^ok \d+ - (MSGR-11\.76 .+)$/gm)].map((m) => m[1]);
  if (passes.length || failures.length !== expected.length || !expected.every((name) => failures.some((f) => f.startsWith(name)))
    || !reasons.every((reason) => run.stdout.includes(reason))) {
    throw new Error('pre-fix run did not reproduce the regression on its own assertions; retained evidence was not overwritten');
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.76-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${suites.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/search/prefix-red-msgr-11-76.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-76-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/search/retained/msgr-11-76-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
