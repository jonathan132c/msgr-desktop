// TEST BUILD ONLY (MSGR-13.9-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-13.9 (the fix-cause rubric: the signal before the
// diff). `node test/fixtures/shortcuts/prefix-red-msgr-13-9.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY the new and changed test and harness files (no production file), builds it with the base sources, runs the suites there
// and writes retained/msgr-13-9-prefix-red.log (the command, the base, the host, and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once. On base there is no shortcuts.js, no shortcut-keys.ts, no
// member menu and no Save item, so it must be red on, at least: N, F, comma, Cmd/Ctrl+Alt+arrows, Cmd/Ctrl+1..4, Cmd/Ctrl+Enter and Cmd/Ctrl+W
// do nothing; Cmd/Ctrl+K moves focus behind an open picker; on macOS Ctrl+K / Ctrl+F in the composer are taken; a right-click on a member or on a
// captionless attachment opens nothing; the main-process chord list does not exist (an import failure, a weaker red). Enter, Shift+Enter, Up,
// K, R and L are PRESERVATION controls: their assertions inside the same tests are green on base and prove nothing about the fix.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/shortcuts/prefix-red-msgr-13-9.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/shortcuts-ui.test.mjs', 'test/shortcuts-gate-ui.test.mjs', 'test/context-menus-ui.test.mjs', 'test/shortcut-keys.test.mjs', 'test/shortcuts-layout.test.mjs'];
const overlay = [...suites, 'test/fixtures/chats/chats-ui.mjs', 'test/fixtures/multichat/multichat-ui.mjs', 'test/fixtures/groups/groups-ui.mjs',
  'test/fixtures/groups/groups-members-ui.mjs', 'test/layout/shortcuts.mjs'];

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
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-13\\.9', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-13.9-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=MSGR-13\\.9 ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/shortcuts/prefix-red-msgr-13-9.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-13-9-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/shortcuts/retained/msgr-13-9-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
