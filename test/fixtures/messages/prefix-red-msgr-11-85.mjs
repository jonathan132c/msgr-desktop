// TEST BUILD ONLY (MSGR-11.85-DESKTOP): the retained PRE-FIX red run of the fast-follow regressions (the fix-cause rubric:
// the signal before the diff), the same procedure as fixtures/messages/prefix-red-msgr-11-140.mjs. `node
// test/fixtures/messages/prefix-red-msgr-11-85.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside
// this checkout, overlays ONLY test/search-edit-scope.test.mjs and test/message-edit-ui.test.mjs (no production file), builds it with the
// base sources, runs the tests named MSGR-11.85 there and writes retained/msgr-11-85-prefix-red.log (the command, base, host and
// node:test output, absolute paths redacted), then removes ./.prefix-red. Expected: N1 red (a second forged edit id re-reads
// every history segment), N2 red (the trigger is an in-flow flex item of the bubble), N3 red (the menu stays open on a row that
// stopped being editable); the N1 control green on the base too (arrival order is not time order: no age bound may stop the
// walk). A timeout of the whole run, an import failure or a green run is not reproduction evidence. Not part of `npm run check`.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/messages/prefix-red-msgr-11-85.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/search-edit-scope.test.mjs', 'test/message-edit-ui.test.mjs'];
const overlay = [...suites];
const pattern = '^MSGR-11\\.85 ', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = [['MSGR-11.85 N1 a forged edit target id', 'a second forged id reads no history segment'],
  ['MSGR-11.85 N2 the 44 px message actions trigger', 'out of the flex column flow'],
  ['MSGR-11.85 N3 the message menu closes', 'closed, focus on the field, never left in the hidden menu']];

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
  const control = /^ok \d+ - MSGR-11\.85 N1 control/m.test(run.stdout);
  if (!control || failures.length !== expected.length || !expected.every(([name, why]) => failures.some((f) => f.startsWith(name)) && run.stdout.includes(why))) {
    throw new Error('pre-fix run did not reproduce the regressions on their own assertions (with the control green); retained evidence was not overwritten');
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.85-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/messages/prefix-red-msgr-11-85.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-85-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/messages/retained/msgr-11-85-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
