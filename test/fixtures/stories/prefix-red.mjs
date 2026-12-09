// TEST BUILD ONLY (MSGR-23.4): controller-owned pre-fix proof, following fixtures/backups/prefix-red.mjs.
// Exports a specified base INSIDE this worktree, overlays tests only, builds that base and retains its red output.
// No production source or contract is overlaid; no receipt is written unless the build succeeded and the tests failed.
// MSGR-23.20-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-23.20` runs the posting suites instead (the
// receive suites' overlay plus the post / compose fixtures) and retains retained/msgr-23-20-desktop-prefix-red.log.
// MSGR-23.22-DESKTOP: `node test/fixtures/stories/prefix-red.mjs <base> MSGR-23.22` runs the four custom-list suites (their fixtures
// and the stored-record golden overlaid) and retains retained/msgr-23-22-desktop-prefix-red.log ONLY when every acceptance test named
// below appears as a FAILING test of that run (a green run, a timeout, an import-only failure or an unrelated failure is not a
// reproduction: the receipt is not written, and the run exits non-zero naming what did not fail).
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const [base, ticket = 'MSGR-23.4'] = process.argv.slice(2);
if (!/^[0-9a-f]{7,40}$/.test(base ?? '') || !['MSGR-23.4', 'MSGR-23.20', 'MSGR-23.22'].includes(ticket)) {
  process.stderr.write('usage: node test/fixtures/stories/prefix-red.mjs <base-commit> [MSGR-23.4 | MSGR-23.20 | MSGR-23.22]\n'); process.exit(2);
}
const posting = ticket === 'MSGR-23.20', custom = ticket === 'MSGR-23.22';
const suites = custom
  ? ['test/story-lists-post.test.mjs', 'test/story-lists.test.mjs', 'test/story-lists-ui.test.mjs', 'test/story-lists-contract.test.mjs']
  : posting
    ? ['test/stories-post.test.mjs', 'test/story-compose-ui.test.mjs', 'test/story-contract.test.mjs', 'test/stories-capability.test.mjs', 'test/stories-ui.test.mjs',
      'test/stories.test.mjs', 'test/architecture-record.test.mjs']
    : ['test/stories.test.mjs', 'test/stories-capability.test.mjs', 'test/stories-ui.test.mjs', 'test/story-contract.test.mjs', 'test/settings-nav-ui.test.mjs'];
const overlay = [...suites, ...(custom ? [] : ['test/fixtures/stories/state.mjs', 'test/fixtures/stories/stories-ui.mjs']), 'test/fixtures/settings/dom.mjs',
  'test/fixtures/settings/settings-ui.mjs', 'test/fixtures/messages/harness.mjs',
  ...(posting || custom ? ['test/fixtures/stories/post-harness.mjs', 'test/fixtures/stories/story-compose-ui.mjs'] : []),
  ...(custom ? ['test/fixtures/stories/list-harness.mjs', 'test/fixtures/stories/story-lists-v1.json'] : [])];
/** The acceptance tests that must FAIL on the base (each matched by the start of its name), from the ticket's testStrategy. */
const required = custom ? [
  'MSGR-23.22 AC1: Close friends / Custom list · 2 people is listed and a post to it reaches only those two',
  'MSGR-23.22 AC1 (renderer): Send to shows Close friends / Custom list · 2 people and posts to it',
  'MSGR-23.22 AC2: the New custom list candidates are only accepted direct conversations',
  'MSGR-23.22 AC2: a trusted click on New custom list opens the dialog and its checkbox rows are exactly the main-process candidates',
  'MSGR-23.22 AC2: a member blocked after saving is not reached',
  'MSGR-23.22 AC2: a member whose chat became pending after saving is not reached',
  'MSGR-23.22 AC3: a saved list persists across a relaunch; the store bytes hold no plaintext name or aci',
  'MSGR-23.22 AC3: the renderer receives the list only through the main process',
  'MSGR-23.22 AC4: the custom-list stored format round-trips its producer and consumers',
  'MSGR-23.22 AC4: every off-schema variant fails closed',
  'MSGR-23.22 AC4: no log line carries a list name',
] : [];
const receipt = custom ? 'retained/msgr-23-22-desktop-prefix-red.log' : posting ? 'retained/msgr-23-20-desktop-prefix-red.log' : 'retained/prefix-red-stories.log';

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root, timeout: 60_000 });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work], { timeout: 60_000 });
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) {
    await mkdir(new URL('.', `file://${work}${file}`), { recursive: true });
    await cp(`${root}${file}`, `${work}${file}`);
  }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (build.status !== 0) throw new Error('pre-fix base build did not complete successfully');
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 600_000, maxBuffer: 256 * 1024 * 1024 });
  if (run.error || run.signal || run.status === null || run.status === 0) throw new Error('pre-fix proof did not produce a completed failing test run');
  if (custom) {
    // A failing test is a `not ok N - name` (TAP) or a `✖ name (Nms)` (spec) line; every required name must be one of them.
    const failing = [...`${run.stdout}\n${run.stderr}`.matchAll(/^\s*(?:not ok \d+ - |✖ )(.+?)(?: \(\d+(?:\.\d+)?ms\))?$/gm)].map((m) => m[1]);
    const missing = required.filter((prefix) => !failing.some((name) => name.startsWith(prefix)));
    if (missing.length > 0) throw new Error(`not a reproduction: these named acceptance tests did not fail on the base:\n  ${missing.join('\n  ')}`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = [`# ${ticket}-DESKTOP pre-fix red run.`,
    `# Base: ${base} (git archive); overlaid tests only: ${overlay.join(', ')}.`,
    `# Command: node --test ${suites.join(' ')} (exit ${run.status})`,
    ...(custom ? [`# Receipt rule: written only because the base build succeeded AND each of these ${required.length} named acceptance tests failed on it (assertion or refusal, not an import):`,
      ...required.map((name) => `#   ${name}`)] : []),
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(receipt, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/stories/${receipt}\n`);
} finally { await rm(work, { recursive: true, force: true }); }
