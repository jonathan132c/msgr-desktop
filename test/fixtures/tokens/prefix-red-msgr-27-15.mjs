// TEST BUILD ONLY (MSGR-27.15-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as prefix-red-msgr-27-6.mjs. `node test/fixtures/tokens/prefix-red-msgr-27-15.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY test/received-bubble.test.mjs and its stylesheet reader
// test/fixtures/tokens/css-cascade.mjs (no production file), runs the test there (it reads sources only, so nothing is built) and
// writes retained/msgr-27-15-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted),
// then removes ./.prefix-red. Expected red: the base has no gradient.recv-fade and no --color-recv-fade, so AC1 fails (the received
// bubble resolves to the neutral fade and its timestamp to --color-muted) and AC2 fails only through its recv-fade gradient-stops
// assertion (the recv colours already exist and pass). AC3 cannot be red on the base (MSGR-30.3 already styled the badge) and the
// accent-surface test is a no-regression pin: their red proof is the in-test broken candidates. Not part of `npm run check`; the
// log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/tokens/prefix-red-msgr-27-15.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/received-bubble.test.mjs'];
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
  const header = ['# MSGR-27.15-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; sources only, nothing built.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/tokens/prefix-red-msgr-27-15.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-27-15-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/tokens/retained/msgr-27-15-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
