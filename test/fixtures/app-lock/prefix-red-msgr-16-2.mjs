// TEST BUILD ONLY (MSGR-16.2-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-16.2 (the fix-cause rubric: the signal before the
// diff). `node test/fixtures/app-lock/prefix-red-msgr-16-2.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY the test files (the four suites, the app-lock harness and the layout module the layout suite imports; no production
// file), builds it with the base sources, runs the suites there and writes retained/msgr-16-2-prefix-red.log (the command, the base, the host,
// and the node:test output, absolute paths redacted), then removes ./.prefix-red. Nothing here is part of `npm run check`; the log is retained
// once. On base there is no app lock, so it must be red on, at least: Cmd/Ctrl+L does not lock; idle time at N does not lock; no content
// channel is refused while "locked"; lock.status / lock.unlock / lock.now / lock.set are unknown channels; the cover never appears.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/app-lock/prefix-red-msgr-16-2.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/app-lock.test.mjs', 'test/app-lock-capability.test.mjs', 'test/app-lock-ui.test.mjs', 'test/app-lock-layout.test.mjs'];
const overlay = [...suites, 'test/fixtures/app-lock/harness.mjs', 'test/layout/app-lock.mjs'];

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
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-16\\.2', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-16.2-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=MSGR-16\\.2 ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/app-lock/prefix-red-msgr-16-2.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-16-2-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/app-lock/retained/msgr-16-2-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
