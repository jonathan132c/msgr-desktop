// TEST BUILD ONLY (MSGR-11.291-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-11.291 (the fix-cause rubric: the signal before the
// diff). `node test/fixtures/notifications/prefix-red-msgr-11-291.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY the test files (test/notification-nits.test.mjs, test/fixtures/messages/harness.mjs, test/fixtures/notifications/peers.mjs and
// settings-dom.mjs; no production file), builds it with the base sources, runs the suite there and writes retained/msgr-11-291-prefix-red.log (the
// command, the base, the host, and the node:test output, absolute paths redacted), then removes ./.prefix-red. Nothing here is part of `npm run check`;
// the log is retained once. EXPECTED on base: RED on N1a, N1b, N1d, N2a, N2b, N2c, N3a, N3b, N3c, N4, N5a, N5b, N6a and N7a (a lowered level closes nothing,
// a deleted message's notification stays, the notifier builds members() per message, no decline comments, one OS lock closes twice, the tab stop stays on
// the previously checked radio, focus drops to <body>); GREEN on N1c, N6b, N7b and R1-R9 (the harness additions use optional chaining, so the base still runs).
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/notifications/prefix-red-msgr-11-291.mjs <base-commit>\n'); process.exit(2); }
const suite = 'test/notification-nits.test.mjs';
const overlay = [suite, 'test/fixtures/messages/harness.mjs', 'test/fixtures/notifications/peers.mjs', 'test/fixtures/notifications/settings-dom.mjs'];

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
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-11\\.291', suite], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.291-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=MSGR-11\\.291 ${suite}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/notifications/prefix-red-msgr-11-291.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-291-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/notifications/retained/msgr-11-291-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
