// TEST BUILD ONLY (MSGR-15.18-DESKTOP): the retained PRE-FIX red run of the display-fallback regression (the fix-cause rubric:
// the signal before the diff), the procedure of fixtures/appearance/prefix-red.mjs. `node test/fixtures/profile/prefix-red.mjs
// <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY
// test/profile-fallback.test.mjs (no production file, no fixture: it imports base modules only), builds it with the base
// sources, runs it there and writes retained/prefix-red-fallback.log (command, base, host and node:test output, absolute paths
// redacted), then removes ./.prefix-red. On the base the suite reaches its assertion (sync.js shows "Unknown" for an untitled
// chat whose contact has a username) rather than failing to import a new module. Not part of `npm run check`.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/profile/prefix-red.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/profile-fallback.test.mjs'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of suites) await cp(`${root}${file}`, `${work}${file}`);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 300_000 });
  const out = `${run.stdout}${run.stderr}`;
  if (run.status !== 1 || !out.includes('the username names the untitled chat') || !out.includes('Unknown') || /ERR_MODULE_NOT_FOUND/.test(out)) {
    throw new Error(`pre-fix proof did not reach the expected fallback assertion:\n${out}`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-15.18-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY ${suites.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/profile/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/prefix-red-fallback.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/profile/retained/prefix-red-fallback.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
