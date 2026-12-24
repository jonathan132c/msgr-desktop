// TEST BUILD ONLY (MSGR-11.292-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-11.292 (the fix-cause rubric: the signal before the
// diff). `node test/fixtures/background/prefix-red-msgr-11-292.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY the test files (test/background-nits.test.mjs and the background fixtures; no production file), builds it with the base
// sources, runs the suite there and writes retained/msgr-11-292-prefix-red.log (the command, the base, the host, and the node:test output, absolute
// paths redacted), then removes ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once. On base it must be red on N1a, N1b,
// N1d, N3a, N3b, N2a, N4a, N4b, N4d, N5a, N5b and N5c (the chats service signals every write, once each; the badge is written on every refresh; the
// unavailable card has no labels and no decline; the tray ignores the OS appearance; the Exec line skips the string escape and accepts a newline) and
// green on N1c, N2b-d, N3c, N4c and R1-R6.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/background/prefix-red-msgr-11-292.mjs <base-commit>\n'); process.exit(2); }
const suite = 'test/background-nits.test.mjs';
const overlay = [suite, 'test/fixtures/background/harness.mjs', 'test/fixtures/background/fake-electron.mjs'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-11\\.292', suite], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.292-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=MSGR-11\\.292 ${suite}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/background/prefix-red-msgr-11-292.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-292-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/background/retained/msgr-11-292-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
