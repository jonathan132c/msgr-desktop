// TEST BUILD ONLY (MSGR-14.5-DESKTOP): the retained PRE-FIX red run, recorded AFTER the suites were written but against the
// base production code (the fix-cause rubric: the signal before the diff). On the base there is no reaction path at all: the
// codec reads a `reaction` document as `other`, no history slot holds reactions, messages.react is no capability and the
// renderer has no React action, so every new guarantee (add / change / remove, convergence, the deleted / expired / pending-
// request refusals with their positive controls, the keyboard picker) is red there.
// `node test/fixtures/reactions/prefix-red.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY the new reaction suites and the test fixtures they load (no production file), builds it with the base
// sources, runs the suites there and writes retained/prefix-red-reactions.log (the command, the base, the host and the node:test
// output, absolute paths redacted), then removes ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/reactions/prefix-red.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/reactions.test.mjs', 'test/reactions-capability.test.mjs', 'test/reactions-ui.test.mjs', 'test/message-reaction-contract.test.mjs'];
/** The test-only files overlaid on the base (the suites and the fixtures this ticket changed). */
const overlay = [...suites, 'test/fixtures/messages/harness.mjs', 'test/fixtures/chats/chats-ui.mjs', 'test/fixtures/contracts/reaction-receipts.json'];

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
  const header = ['# MSGR-14.5-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/reactions/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/prefix-red-reactions.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/reactions/retained/prefix-red-reactions.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
