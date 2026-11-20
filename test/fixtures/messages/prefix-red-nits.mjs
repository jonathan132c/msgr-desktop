// TEST BUILD ONLY (MSGR-11.161-DESKTOP): the retained PRE-FIX red run of the four fast-follow regressions (the fix-cause
// rubric: the signal before the diff), the same procedure as fixtures/messages/prefix-red.mjs. `node
// test/fixtures/messages/prefix-red-nits.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY the four suites below and the composer helpers compose-ui imports (no production file and not test/probe/evidence.mjs, whose list is nit 1's
// fix), builds it with the base sources, runs the tests named MSGR-11.161 there and writes retained/msgr-11-161-prefix-red.log
// (the command, base, host and node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red, each on
// its own assertion: N1 the launch digest omits message-send-state.ts; N2 another chat's write makes the next absent receipt
// rescan the whole chat; N3 the retained group text never reaches the relay while the text's history ack is held (named
// bounded wait); N4 a burst of taken answers costs one forced re-derive each. A timeout of the whole run, an import failure or
// a green run is not reproduction evidence. Not part of `npm run check`; only the controller runs this reproduction.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/messages/prefix-red-nits.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/probe-evidence.test.mjs', 'test/search.test.mjs', 'test/messages.test.mjs', 'test/compose-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/messages/compose-ui.mjs'];
const pattern = '^MSGR-11\\.161 N', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = [
  ['MSGR-11.161 N1', 'src/main/message-send-state.ts is digested'],
  ['MSGR-11.161 N2', 'no history segment re-read'],
  ['MSGR-11.161 N3', 'timed out waiting for: the retained group text reached the relay while the acknowledgement is held'],
  ['MSGR-11.161 N4', 'taken answers in one poll period cost ONE immediate re-derive'],
];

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
  if (failures.length !== expected.length || !expected.every(([name, why]) => failures.some((f) => f.startsWith(name)) && run.stdout.includes(why))) {
    throw new Error('pre-fix run did not reproduce the four regressions on their own assertions; retained evidence was not overwritten');
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.161-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/messages/prefix-red-nits.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-161-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/messages/retained/msgr-11-161-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
