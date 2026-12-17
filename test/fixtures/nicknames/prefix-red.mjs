// TEST BUILD ONLY (MSGR-18.6-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/contact-profile/prefix-red.mjs. `node test/fixtures/nicknames/prefix-red.mjs <base-commit>` exports the base
// tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY the test files below (the suites, the chat-list UI
// fixture and this ticket's fixtures; no production file), builds it with the base sources, runs the suites there whole and writes
// retained/msgr-18-6-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then
// removes ./.prefix-red. On the base: the codec has no nicknameSync (an own-device nicknameSync is refused `unsupported`, and the
// sorted canonical encoder cannot write the vectors' v, kind, timestamp, peerAci, nickname order), there is no nickname service,
// boundary or registry entry, and the contact profile has no Nickname row or sheet. Not part of `npm run check`.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/nicknames/prefix-red.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/nickname-sync.test.mjs', 'test/nickname-privacy.test.mjs', 'test/nickname-capability.test.mjs', 'test/nickname-ui.test.mjs',
  'test/contact-profile-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/chats/chats-ui.mjs', 'test/fixtures/contact-profile/dom.mjs', 'test/fixtures/nicknames/state.mjs',
  'test/fixtures/nicknames/vectors.json'];
const log = 'msgr-18-6-prefix-red.log';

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
  const header = ['# MSGR-18.6-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/nicknames/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/nicknames/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
