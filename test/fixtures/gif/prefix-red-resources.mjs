// TEST BUILD ONLY (MSGR-11.130-DESKTOP): the retained PRE-FIX red run for the GIF resource regressions (fix-cause rubric: the
// signal before the diff). `node test/fixtures/gif/prefix-red-resources.mjs <base-commit>` exports the base tree (git archive)
// into ./.prefix-red inside this checkout, overlays ONLY the MSGR-11.130 test files and fixtures (no production file), builds it
// with the base sources, runs the tests named "MSGR-11.130 R1".."R4" there and writes retained/prefix-red-resources.log (the
// command, the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. The renderer
// suite drives the base gif.js through the base dispatcher (its failures are excess loads / retention / no cancellation); the
// dispatcher suite speaks the new {messageRef, requestRef, cancel} request, which the base refuses whole (recorded as such).
// Nothing here is part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/gif/prefix-red-resources.mjs <base-commit>\n'); process.exit(2); }
const suites = ['test/gif-ui.test.mjs', 'test/attachments-gif.test.mjs'], pattern = 'MSGR-11.130 R[1-4]';
const overlay = [...suites, 'test/fixtures/attachments/harness.mjs', 'test/fixtures/attachments/gif-fixtures.mjs', 'test/fixtures/chats/chats-ui.mjs',
  'test/fixtures/gif/write-retained.mjs'];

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
  const header = ['# MSGR-11.130-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern="${pattern}" ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/gif/prefix-red-resources.mjs.`, ''];
  await writeFile(new URL('retained/prefix-red-resources.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/gif/retained/prefix-red-resources.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
