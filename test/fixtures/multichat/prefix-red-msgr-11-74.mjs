// TEST BUILD ONLY (MSGR-11.74-DESKTOP): the retained PRE-FIX red run of the fast-follow regressions (the fix-cause rubric:
// the signal before the diff), the same procedure as fixtures/messages/prefix-red-nits.mjs. `node
// test/fixtures/multichat/prefix-red-msgr-11-74.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red
// inside this checkout, overlays ONLY the two suites below (no production file, no contract), builds it with the base
// sources, runs the tests named MSGR-11.74 there and writes retained/msgr-11-74-prefix-red.log (the command, base, host and
// node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red, each on its own assertion: N1 the
// contract says namespace session; N2 the active 4th column is never scrolled into view; N3 / N4 the preview-header and
// active-row rules are absent. A timeout, an import failure or a green run is not reproduction evidence. Not part of
// `npm run check`; only the controller runs this reproduction.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/multichat/prefix-red-msgr-11-74.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/chat-layout.test.mjs', 'test/multichat-ui.test.mjs'];
const pattern = '^MSGR-11\\.74 N', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = [
  ['MSGR-11.74 N1', 'localState.layout names the namespace the code writes'],
  ['MSGR-11.74 N2', 'the active 4th column was scrolled into view'],
  ['MSGR-11.74 N3', 'the named reference value of the pane header end padding'],
  ['MSGR-11.74 N4', 'the named reference value of the active row ring'],
];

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
  if (failures.length !== expected.length || !expected.every(([name, why]) => failures.some((f) => f.startsWith(name)) && run.stdout.includes(why))) {
    throw new Error(`pre-fix run did not reproduce the four regressions on their own assertions; retained evidence was not overwritten\n${run.stdout}`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.74-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${suites.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/multichat/prefix-red-msgr-11-74.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-74-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/multichat/retained/msgr-11-74-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
