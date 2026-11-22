// TEST BUILD ONLY (MSGR-11.89-DESKTOP): the retained PRE-FIX red run of the fast-follow regressions (the fix-cause rubric:
// the signal before the diff), the same procedure as fixtures/messages/prefix-red-msgr-11-82.mjs. `node
// test/fixtures/messages/prefix-red-msgr-11-89.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside
// this checkout, overlays ONLY test/quotes.test.mjs, test/quote-ui.test.mjs and test/fixtures/chats/chats-ui.mjs (its
// #quote-live element; no production file), builds it with the base sources, runs the tests named MSGR-11.89 there and writes
// retained/msgr-11-89-prefix-red.log (the command, base, host and node:test output, absolute paths redacted), then removes
// ./.prefix-red. Expected, each on its own assertion: N2 one messages.open building the chat list more than once; N3a an
// IME-ending Escape dropping the quote; N3b the edit-cancelling Escape dropping it too; N4 the quote block last in the bubble;
// N5 nothing said when a reply attaches. Nit 1 (contract record wording) has no runtime behavior and no test. A timeout of the
// whole run, an import failure or a green run is not reproduction evidence. Not part of `npm run check`; only the controller runs it.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/messages/prefix-red-msgr-11-89.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/quotes.test.mjs', 'test/quote-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/chats/chats-ui.mjs'];
const pattern = '^MSGR-11\\.89 N', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = [['MSGR-11.89 N2 one messages.open', 'built the chat list'], ['MSGR-11.89 N3a an Escape', 'kept:'],
  ['MSGR-11.89 N3b in edit mode', 'the quote survived that Escape'], ['MSGR-11.89 N4 the quote block', 'a received reply: quote, then its text and meta'],
  ['MSGR-11.89 N5 a reply attaching', 'the production pick is announced once']];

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
  const run = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (run.error || run.signal || run.status !== 1) throw new Error(`expected the pre-fix assertions to fail; got exit ${run.status}, signal ${run.signal}, error ${run.error?.code ?? 'none'}`);
  const failures = [...run.stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  if (failures.length !== expected.length || !expected.every(([name, why]) => failures.some((f) => f.startsWith(name)) && run.stdout.includes(why))) {
    throw new Error(`pre-fix run did not reproduce every regression on its own assertion; retained evidence was not overwritten\n${run.stdout}`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.89-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/messages/prefix-red-msgr-11-89.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-89-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/messages/retained/msgr-11-89-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
