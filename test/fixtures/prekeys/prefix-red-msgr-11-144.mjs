// TEST BUILD ONLY (MSGR-11.144-DESKTOP): the retained PRE-FIX red run of the three review-nit regressions (the fix-cause
// rubric: the signal before the diff), the same procedure as fixtures/unlink/prefix-red-msgr-11-136.mjs. `node
// test/fixtures/prekeys/prefix-red-msgr-11-144.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red
// inside this checkout, overlays ONLY the test files below (no production file, no fixture), builds it with the base
// sources, runs the tests named MSGR-11.144 N1..N3 there and writes retained/msgr-11-144-prefix-red.log (the command,
// base, host and node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red, each on its own
// signal: N1 (counts and upload) a session job never runs while the tick's request is held (the whole tick holds the
// session queue: its bounded wait times out), N2 stop() never resolves while an unrelated session job holds the queue
// (its bounded wait times out), N3 a one-time EC consumption makes two protocol writes (the marker, then the deletion).
// A timeout of the whole run, an import failure or a green test is not reproduction evidence. Not part of
// `npm run check`; only the controller runs this reproduction.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/prekeys/prefix-red-msgr-11-144.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/prekey-composition.test.mjs', 'test/session-writes.test.mjs'];
const pattern = '^MSGR-11\\.144 N[123]', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = [
  ['MSGR-11.144 N1: a session job runs while a prekey tick\'s counts request is held', 'timed out waiting for: MSGR-11.144 N1 session job beside the held counts request'],
  ['MSGR-11.144 N1: a session job runs while a prekey tick\'s upload request is held', 'timed out waiting for: MSGR-11.144 N1 session job beside the held upload request'],
  ['MSGR-11.144 N2: stop() resolves', 'timed out waiting for: MSGR-11.144 N2 stop() resolved with the unrelated job still holding the queue'],
  ['MSGR-11.144 N3: a one-time EC consumption', 'one sealed protocol write per consumption'],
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
  const passes = [...run.stdout.matchAll(/^ok \d+ - (MSGR-11\.144 .+)$/gm)].map((m) => m[1]);
  if (passes.length || failures.length !== expected.length || !expected.every(([name]) => failures.some((f) => f.startsWith(name)))
    || !expected.every(([, signal]) => run.stdout.includes(signal))) {
    throw new Error(`pre-fix run did not reproduce the regressions on their own signals; retained evidence was not overwritten\n${run.stdout}`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.144-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${suites.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/prekeys/prefix-red-msgr-11-144.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-144-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/prekeys/retained/msgr-11-144-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
