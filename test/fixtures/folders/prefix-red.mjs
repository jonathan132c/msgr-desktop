// TEST BUILD ONLY (MSGR-13.5-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the
// same procedure as fixtures/viewer/prefix-red.mjs. `node test/fixtures/folders/prefix-red.mjs <base-commit>` exports the base
// tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY the folder suites and their test fixtures (no
// production file), builds it with the base sources, runs the MSGR-13.5 tests of the three suites there and writes
// retained/prefix-red-folders.log (the command, the base, the host, and the node:test output, absolute paths redacted), then
// removes ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once. MSGR-11.98-DESKTOP: an optional
// second argument names another ticket's tests (`... <base-commit> MSGR-11.98`), written to retained/prefix-red-msgr-11-98.log.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/folders/prefix-red.mjs <base-commit> [MSGR-<n.n>]\n'); process.exit(2); }
export const suites = ['test/chat-folders.test.mjs', 'test/chat-folders-capability.test.mjs', 'test/folders-ui.test.mjs'];
/** The test-only files overlaid on the base: the suites and the fixtures they load (the chats-ui confirm / Undo markup). */
const overlay = [...suites, 'test/fixtures/folders/folders-ui.mjs', 'test/fixtures/folders/state.mjs', 'test/fixtures/chats/chats-ui.mjs'];
const pattern = process.argv[3] ?? 'MSGR-13.5';
if (!/^MSGR-\d+\.\d+$/.test(pattern)) { process.stderr.write('the ticket argument is MSGR-<n.n>\n'); process.exit(2); }
const log = pattern === 'MSGR-13.5' ? 'prefix-red-folders.log' : `prefix-red-${pattern.toLowerCase().replace('.', '-')}.log`;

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
  const header = [`# ${pattern}-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).`,
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/folders/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/folders/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
