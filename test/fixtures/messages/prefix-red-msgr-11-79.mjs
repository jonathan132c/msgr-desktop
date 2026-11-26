// TEST BUILD ONLY (MSGR-11.79-DESKTOP): the retained PRE-FIX red run of the fast-follow regressions (the fix-cause rubric:
// the signal before the diff), the same procedure as fixtures/messages/prefix-red-msgr-11-140.mjs. `node
// test/fixtures/messages/prefix-red-msgr-11-79.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside
// this checkout, overlays ONLY test files (the two suites and fixtures/messages/harness.mjs; no production file), builds it with
// the base sources, runs the tests named MSGR-11.79 there and writes retained/msgr-11-79-prefix-red.log (the command, base, host
// and node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red on the base: N1 (progress put into the
// profile namespace; no inbox record or migration; an off-schema inbox record ignored, the send queued), N2 (a 200 inside the
// cool-down retries the `other` failure), N3 (no bounded wait is armed: the send stays held on the stalled fetch), N5 (no
// re-measure on a width change), N6 (the old copy). The N3 control is green on the base too. A timeout of the whole run, an import
// failure or a green run is not reproduction evidence. Not part of `npm run check`; only the controller runs this reproduction.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/messages/prefix-red-msgr-11-79.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/messages-fast-follow.test.mjs', 'test/compose-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/messages/harness.mjs'];
const pattern = '^MSGR-11\\.79 ', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = ['MSGR-11.79 N1 a received text', 'MSGR-11.79 N1 a progress record only in the legacy', 'MSGR-11.79 N1 an off-schema', 'MSGR-11.79 N2 ',
  'MSGR-11.79 N3 a send whose', 'MSGR-11.79 N5 ', 'MSGR-11.79 N6 '];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) await cp(`${root}${file}`, `${work}${file}`);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 120_000 });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8', timeout: 300_000 });
  if (run.error || run.signal || run.status !== 1) throw new Error(`expected the pre-fix assertions to fail; got exit ${run.status}, signal ${run.signal}, error ${run.error?.code ?? 'none'}`);
  const failures = [...run.stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  const control = /^ok \d+ - MSGR-11\.79 N3 control/m.test(run.stdout);
  if (!control || failures.length !== expected.length || !expected.every((name) => failures.some((f) => f.startsWith(name)))) {
    throw new Error('pre-fix run did not reproduce every regression on its own assertion (with the control green); retained evidence was not overwritten');
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.79-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/messages/prefix-red-msgr-11-79.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-79-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/messages/retained/msgr-11-79-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
