// TEST BUILD ONLY (MSGR-11.101-DESKTOP): the retained PRE-FIX red run for the GIF control regressions (fix-cause rubric: the
// signal before the diff). `node test/fixtures/gif/prefix-red-controls.mjs <base-commit> [name-pattern]` exports the base tree (git archive)
// into ./.prefix-red inside this checkout, overlays ONLY test/gif-ui.test.mjs (no production file), builds it with the base
// sources, runs the tests named "MSGR-11.101 R1".."R4" there (R1 / R2: pause intent lost when the player is recreated; R3: a
// single-frame GIF gets Play / Pause and a frame timer; R4: the duplicated button rules; the "R1 control" passes on the base
// by design) and writes retained/prefix-red-controls.log (the command, the base, the host and the node:test output, absolute
// paths redacted), then removes ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/gif/prefix-red-controls.mjs <base-commit>\n'); process.exit(2); }
const suites = ['test/gif-ui.test.mjs'], pattern = process.argv[3] ?? 'MSGR-11.101 R[1-4]', overlay = [...suites];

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
  const run = spawnSync(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.101-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern="${pattern}" ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/gif/prefix-red-controls.mjs.`, ''];
  await writeFile(new URL('retained/prefix-red-controls.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/gif/retained/prefix-red-controls.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
