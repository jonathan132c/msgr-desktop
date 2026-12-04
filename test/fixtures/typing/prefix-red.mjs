// TEST BUILD ONLY (MSGR-14.18-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the
// same procedure as fixtures/folders/prefix-red.mjs. `node test/fixtures/typing/prefix-red.mjs <base-commit>` exports the base
// tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY the typing suite and the message harness it loads
// (holdLane / laneQueued; no production file), builds it with the base sources, runs the MSGR-14.18 tests there and writes
// retained/prefix-red-typing.log (the command, the base, the host, and the node:test output, absolute paths redacted), then
// removes ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once.
// MSGR-14.17-DESKTOP: an optional second argument names the test tag (default MSGR-14.18, its log name unchanged);
// `... <base-commit> MSGR-14.17` runs the MSGR-14.17 tests (holdNextSendNow) and writes retained/prefix-red-typing-msgr-14-17.log.
// MSGR-11.134-DESKTOP: `... <base-commit> MSGR-11.134` runs the typing round-trip deadline tests (the harness's sendDeadlines)
// and writes retained/prefix-red-typing-msgr-11-134.log.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
const pattern = process.argv[3] ?? 'MSGR-14.18';
if (!/^[0-9a-f]{7,40}$/.test(base ?? '') || !['MSGR-14.18', 'MSGR-14.17', 'MSGR-11.134', 'MSGR-22.5', 'MSGR-11.213', 'MSGR-22.3', 'MSGR-11.215'].includes(pattern)) {
  process.stderr.write('usage: node test/fixtures/typing/prefix-red.mjs <base-commit> [MSGR-14.18 | MSGR-14.17 | MSGR-11.134 | MSGR-22.5 | MSGR-11.213 | MSGR-22.3 | MSGR-11.215]\n'); process.exit(2);
}
// MSGR-22.3-DESKTOP: `... <base-commit> MSGR-22.3` runs the group typing tests (chat-list receive + renderer, the group send
// path, the typing.groupId vectors) with the vector doc and the contract record overlaid too (test inputs, not production
// code), so a red is the base's code, and writes retained/msgr-22-3-desktop-prefix-red.log.
const group = pattern === 'MSGR-22.3';
// MSGR-22.5-DESKTOP: `... <base-commit> MSGR-22.5` runs the chat-list typing suites (main process + renderer, with the chat-list
// UI fixture's IntersectionObserver seam overlaid) and writes retained/msgr-22-5-desktop-prefix-red.log.
// MSGR-11.213-DESKTOP: `... <base-commit> MSGR-11.213` runs the same two suites' N1 / N2 / N3 tests (batched eligibility, one list
// build per poll, the row's scoped dots pad) and writes retained/msgr-11-213-desktop-prefix-red.log.
// MSGR-11.215-DESKTOP: `... <base-commit> MSGR-11.215` runs the same two suites' N1 / N2 tests (one names read per rowViews())
// and writes retained/msgr-11-215-desktop-prefix-red.log.
const chatList = pattern === 'MSGR-22.5' || pattern === 'MSGR-11.213' || pattern === 'MSGR-11.215' || group;
export const suites = chatList ? ['test/chat-list-typing.test.mjs', 'test/chat-list-typing-ui.test.mjs',
  ...(group ? ['test/group-typing-send.test.mjs', 'test/message-contract.test.mjs'] : [])] : ['test/typing.test.mjs'];
/** The test-only files overlaid on the base: the suite and the message harness holding the lane / the next relay round trip. */
const overlay = [...suites, 'test/fixtures/messages/harness.mjs', ...(chatList ? ['test/fixtures/chats/chats-ui.mjs'] : []),
  ...(group ? ['docs/content-schema.md', 'contracts/msgr-22-3-desktop.yaml'] : [])];
const ticket = `${pattern}-DESKTOP`, log = pattern === 'MSGR-14.18' ? 'prefix-red-typing.log'
  : chatList ? `${pattern.toLowerCase().replace('.', '-')}-desktop-prefix-red.log` : `prefix-red-typing-${pattern.toLowerCase().replace('.', '-')}.log`;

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
  const run = spawnSync(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = [`# ${ticket} pre-fix red run (fix-cause rubric: the signal before the diff).`,
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/typing/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/typing/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
