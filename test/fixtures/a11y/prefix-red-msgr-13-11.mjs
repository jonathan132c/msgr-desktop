// TEST BUILD ONLY (MSGR-13.11-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-13.11 (the fix-cause rubric: the signal before the
// diff). `node test/fixtures/a11y/prefix-red-msgr-13-11.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY the new test and harness files (no production file), builds it with the base sources, runs the suites there and
// writes retained/msgr-13-11-prefix-red.log (the command, the base, the host, and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once. On base there is no focus-trap.js, no a11y.css and the story
// menu is unnamed, so it must be red on, at least: every modal trap test (Tab walks out of the dialog), the unnamed story menu, the
// #typing[data-out] reduce stop, the a11y.css link order and the focus-ring baseline. PRESERVATION controls, green on base and proving nothing
// about the fix: the typing row's single phrase (#typing-live / aria-hidden #typing), the numbered columns' labels, the contrast and hit-target
// token checks, the owners' Escape proofs named in the inventory, and the negative controls of the analyses themselves.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/a11y/prefix-red-msgr-13-11.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/workspace-a11y-ui.test.mjs', 'test/workspace-a11y-motion.test.mjs', 'test/workspace-a11y-contrast.test.mjs'];
const overlay = [...suites, 'test/fixtures/a11y/dom.mjs', 'test/fixtures/a11y/inventory.mjs'];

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
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-13\\.11', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-13.11-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=MSGR-13\\.11 ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    '# Preservation controls (green on base, proving nothing about the fix): the typing row single phrase, the numbered columns labels, the contrast and hit-target token checks,',
    '# the inventory (owners Escape proofs) and the negative controls of the analyses themselves.',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/a11y/prefix-red-msgr-13-11.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-13-11-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/a11y/retained/msgr-13-11-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
