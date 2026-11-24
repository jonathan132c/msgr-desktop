// TEST BUILD ONLY (MSGR-14.25-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/transcript/prefix-red.mjs. `node test/fixtures/messages/prefix-red.mjs <base-commit>` exports the base
// tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY compose-ui.test.mjs and its DOM + composer fixtures
// (fixtures/chats/chats-ui.mjs; no production file), builds it with the base sources,
// runs the three MSGR-14.25 AC tests there and writes retained/msgr-14-25-prefix-red.log (the command, base, host and node:test output,
// absolute paths redacted), then removes ./.prefix-red. Expected red: the tests named MSGR-14.25 (the base compose.js clears the
// field only after messages.send answered and blocks the field meanwhile, and the bubble shows only through search.js's 1 s
// re-derive after the answer, so no bubble exists before the answer and no node is pending). A timeout, import failure or a
// green run is not reproduction evidence. The original retained log predates this narrowed command and the race regressions.
// Not part of `npm run check`; only the controller runs this reproduction.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/messages/prefix-red.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/compose-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/chats/chats-ui.mjs', 'test/fixtures/messages/compose-ui.mjs'];
const pattern = '^MSGR-14\\.25 AC:', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 120_000 });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8', timeout: 120_000 });
  if (run.error || run.signal || run.status !== 1) throw new Error(`expected the pre-fix assertions to fail; got exit ${run.status}, signal ${run.signal}, error ${run.error?.code ?? 'none'}`);
  const failures = [...run.stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  if (failures.length !== 3 || !failures.every((name) => name.startsWith('MSGR-14.25 AC:'))
    || !run.stdout.includes('the bubble shows before the send is answered (transcript: [])')) {
    throw new Error('pre-fix run did not reproduce the three optimistic-send assertions; retained evidence was not overwritten');
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-14.25-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/messages/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-14-25-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/messages/retained/msgr-14-25-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
