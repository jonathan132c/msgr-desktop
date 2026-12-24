// TEST BUILD ONLY (MSGR-16.7-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-16.7 (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/notifications/prefix-red-msgr-16-7.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this checkout,
// overlays ONLY the test files (the new suites, the extended messages harness and notification senders, the mentions vector, the layout module the layout
// suite imports and the chat-list UI fixture; no production file), builds it with the base sources, runs the suites there and writes
// retained/msgr-16-7-prefix-red.log (the command, the base, the host, and the node:test output, absolute paths redacted), then removes ./.prefix-red.
// Nothing here is part of `npm run check`; the log is retained once. On base there is no chat mute and no mention signal, so it must be red on, at least:
// a muted chat still alerts; chats.mute / chats.setMute are unknown channels; chats.list has no `notify`; a group text whose `mentions` names this
// account leaves the row's `mentioned` false; mentions-only is absent (every group text alerts).
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/notifications/prefix-red-msgr-16-7.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/chat-mute.test.mjs', 'test/chat-mute-notify.test.mjs', 'test/message-mentions.test.mjs', 'test/chat-mute-capability.test.mjs', 'test/chat-mute-ui.test.mjs', 'test/chat-mute-layout.test.mjs'];
const overlay = [...suites, 'test/fixtures/messages/harness.mjs', 'test/fixtures/notifications/peers.mjs', 'test/fixtures/notifications/mentions-vector.json', 'test/fixtures/chats/chats-ui.mjs',
  'test/layout/chat-mute.mjs', 'contracts/msgr-16-7-desktop.yaml'];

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
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-16\\.7', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-16.7-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=MSGR-16\\.7 ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/notifications/prefix-red-msgr-16-7.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-16-7-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/notifications/retained/msgr-16-7-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
