// TEST BUILD ONLY (MSGR-11.183-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/ci/prefix-red-msgr-11-183-desktop.mjs [<base>]` (default origin/main) reads the base tree's
// .github/workflows/nightly.yml with `git show` and runs test/nightly-workflow.test.mjs against it through
// MSGR_NIGHTLY_WORKFLOW (a temp copy; origin/main's has no timeout-minutes and cancel-in-progress: true, so the
// MSGR-11.183 N1/N2 checks go red). It writes retained/msgr-11-183-desktop-prefix-red.log (the command, the host, the
// exit and the node:test output, absolute paths redacted) and exits non-zero unless that run was red. Not part of
// `npm run check`.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { arch, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const base = process.argv[2] ?? 'origin/main';
const suite = 'test/nightly-workflow.test.mjs';
const dir = mkdtempSync(join(tmpdir(), 'msgr-nightly-'));
const workflow = join(dir, 'nightly.yml');
const shown = spawnSync('git', ['show', `${base}:.github/workflows/nightly.yml`], { cwd: root, encoding: 'utf8' });
if (shown.status === 0) writeFileSync(workflow, shown.stdout);
const run = spawnSync(process.execPath, ['--test', suite], { cwd: root, encoding: 'utf8', timeout: 120_000,
  env: { ...process.env, MSGR_NIGHTLY_WORKFLOW: workflow } });
await rm(dir, { recursive: true, force: true });
const redact = (s) => (s ?? '').split(root).join('<repo>/').split(dir).join('<tmp>');
const header = ['# MSGR-11.183-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
  `# Base tree: ${base}; its .github/workflows/nightly.yml ${shown.status === 0 ? 'copied to <tmp>/nightly.yml' : 'is absent (git show failed)'}.`,
  `# Command: env MSGR_NIGHTLY_WORKFLOW=<tmp>/nightly.yml node --test ${suite}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
  `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/ci/prefix-red-msgr-11-183-desktop.mjs.`, ''];
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/msgr-11-183-desktop-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/ci/retained/msgr-11-183-desktop-prefix-red.log\n`);
if (run.status === 0) { process.stderr.write('the pre-fix run was GREEN: the test pins nothing\n'); process.exit(1); }
