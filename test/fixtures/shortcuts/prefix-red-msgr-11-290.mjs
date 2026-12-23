// TEST BUILD ONLY (MSGR-11.290-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-11.290 (the fix-cause rubric: the signal before the
// diff). `node test/fixtures/shortcuts/prefix-red-msgr-11-290.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY test/shortcuts-nits.test.mjs (no production file, and NOT test/layout/shortcuts.mjs: nit 1's fixed path is that harness
// file, so overlaying it would make N1 pass on base and prove nothing), builds it with the base sources, runs the suite there and writes
// retained/msgr-11-290-prefix-red.log (the command, the base, the host, and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once. On base it must be red on N1 (the probe leaves its production
// before-input-event listener on the window: count 1, not 0) and N2 (Escape after a keyboard open from Remove focuses Make admin). R1, R2 and R3
// are PRESERVATION controls: their assertions are green on base and prove nothing about the fix. The measured clause (the layout report's
// shortcutBinding, MSGR-11.290 N1 in shortcuts-layout.test.mjs) has no behavioral pre-fix red: a base report simply lacks the field.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/shortcuts/prefix-red-msgr-11-290.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/shortcuts-nits.test.mjs'];
const overlay = [...suites];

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
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-11\\.290', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.290-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=MSGR-11\\.290 ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/shortcuts/prefix-red-msgr-11-290.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-290-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/shortcuts/retained/msgr-11-290-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
