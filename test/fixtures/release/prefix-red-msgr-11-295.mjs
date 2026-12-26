// TEST BUILD ONLY (MSGR-11.295-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-11.295 (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/release/prefix-red-msgr-11-295.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays
// ONLY test/release-nits.test.mjs (no production file), builds it with the base sources, runs the suite there and writes
// retained/msgr-11-295-desktop-prefix-red.log (the command, the base, the host, and the node:test output, absolute paths redacted), then removes ./.prefix-red.
// Nothing here is part of `npm run check`; the log is retained once. On base it must be red on N1 (no decline comment), N2 (none), N3 (the publish checkout
// persists its token), N4a-N4c (execFile has no timeout: the node:test timeout fires) and N4d (no verifyStepTimeoutMs export), and green on R1-R4.
// A green base run exits 1: the tests would pin nothing.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/release/prefix-red-msgr-11-295.mjs <base-commit>\n'); process.exit(2); }
const suite = 'test/release-nits.test.mjs';
const overlay = [suite];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
let green = false;
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) await cp(`${root}${file}`, `${work}${file}`);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-11\\.295', suite], { cwd: work, encoding: 'utf8', timeout: 300_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.295-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=MSGR-11\\.295 ${suite}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/release/prefix-red-msgr-11-295.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-295-desktop-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/release/retained/msgr-11-295-desktop-prefix-red.log\n`);
  green = run.status === 0;
} finally {
  await rm(work, { recursive: true, force: true });
}
if (green) { process.stderr.write('the pre-fix run was GREEN: the tests pin nothing\n'); process.exit(1); }
