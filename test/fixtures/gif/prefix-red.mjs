// TEST BUILD ONLY (MSGR-14.12-DESKTOP): the retained PRE-FIX red run, recorded AFTER the suites were written but against the
// base production code (the fix-cause rubric: the signal before the diff). It shows the two named regressions red without the
// fix: R1 imageKind() of a GIF is null (a GIF goes around the worker), R2 a sent GIF reaches the peer with its comment / XMP /
// ICC / plain-text blocks and trailing bytes (the original file sealed as it came).
// `node test/fixtures/gif/prefix-red.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY the new GIF suites and test fixtures (no production file), builds it with the base sources, runs the
// two suites there and writes retained/prefix-red-gif.log (the command, the base, the host, and the node:test output, absolute
// paths redacted), then removes ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/gif/prefix-red.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/image-gif.test.mjs', 'test/attachments-gif.test.mjs'];
/** The test-only files overlaid on the base (the suites, the GIF fixtures and the evidence writer the first suite imports). */
const overlay = [...suites, 'test/fixtures/attachments/gif-fixtures.mjs', 'test/fixtures/gif/write-retained.mjs'];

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
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-14.12-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/gif/prefix-red.mjs.`, ''];
  await writeFile(new URL('retained/prefix-red-gif.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/gif/retained/prefix-red-gif.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
