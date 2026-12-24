// TEST BUILD ONLY (MSGR-16.8-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-16.8 (the fix-cause rubric: the signal before the
// diff). `node test/fixtures/background/prefix-red-msgr-16-8.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside
// this checkout, overlays ONLY the test files (the eight suites, the background fixtures and the sync harness that carries the `chatsChanged` hook;
// no production file), builds it with the base sources, runs the suites there and writes retained/msgr-16-8-prefix-red.log (the command, the base,
// the host, and the node:test output, absolute paths redacted), then removes ./.prefix-red. Nothing here is part of `npm run check`; the log is
// retained once. On base there is no background presence, so it must be red on, at least: the background modules do not exist (the suites'
// imports fail); background.status / background.set are unknown channels; the chats service has no `changed` port, so no activity write ever moves a
// badge (background-signal); window-all-closed still quits on Windows / Linux whatever the user chose; and Settings has no #background-card.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/background/prefix-red-msgr-16-8.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/background-state.test.mjs', 'test/background-presence.test.mjs', 'test/background-chats-signal.test.mjs', 'test/background-signal.test.mjs', 'test/unread-badge.test.mjs', 'test/login-item.test.mjs',
  'test/background-capability.test.mjs', 'test/background-ui.test.mjs', 'test/background-regressions.test.mjs'];
const overlay = [...suites, 'test/fixtures/background/harness.mjs', 'test/fixtures/background/fake-electron.mjs', 'test/fixtures/sync/harness.mjs'];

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
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-16\\.8', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-16.8-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=MSGR-16\\.8 ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/background/prefix-red-msgr-16-8.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-16-8-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/background/retained/msgr-16-8-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
