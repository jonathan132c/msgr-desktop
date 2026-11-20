// TEST BUILD ONLY (MSGR-11.113-DESKTOP): the retained PRE-FIX red run of the fast-follow regressions (the fix-cause rubric:
// the signal before the diff), the same procedure as fixtures/messages/prefix-red-nits.mjs. `node
// test/fixtures/username/prefix-red.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY the two suites below and the username fixtures they import (no production file), builds it with the
// base sources, runs the tests named MSGR-11.113 there and writes retained/msgr-11-113-prefix-red.log (the command, base, host
// and node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red, each on its own assertion: N1 a
// status poll mints over the link another computer is syncing (and its control: minted at once, not after linkRetryMs); N3
// two account-state reads per poll; N4 a rejected poll hides the section; N5 no link note; N6 no focus rule; N7 the suffix
// outside the description; N8 raw gaps. The own-change retry control stays green. A timeout of the whole run, an import
// failure or a green run is not reproduction evidence. Not part of `npm run check`; only the controller runs this reproduction.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/username/prefix-red.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/username.test.mjs', 'test/username-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/username/state.mjs', 'test/fixtures/username/username-ui.mjs'];
const pattern = '^MSGR-11\\.113 N', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = [
  ['MSGR-11.113 N1 status()', 'B shows the new name and no link yet'],
  ['MSGR-11.113 N1 control: a usernameLinkSync', 'still waiting for the other computer\'s link'],
  ['MSGR-11.113 N3', 'ONE account-state read for the name and the link'],
  ['MSGR-11.113 N4', 'measured: the section still shows'],
  ['MSGR-11.113 N5', 'the card carries #username-link-note'],
  ['MSGR-11.113 N6', 'a .username-field:focus-within rule exists'],
  ['MSGR-11.113 N7', 'the suffix, then the hint'],
  ['MSGR-11.113 N8', 'username-group-gap'],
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
    throw new Error(`pre-fix run did not reproduce the regressions on their own assertions (failed: ${failures.join(' | ')}); retained evidence was not overwritten`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.113-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/username/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-113-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/username/retained/msgr-11-113-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
