// TEST BUILD ONLY (MSGR-14.22-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/cleanup/prefix-red.mjs` (after `npm run build`) runs test/fixture-cleanup.test.mjs with
// MSGR_CLEANUP_SETTLE=off, which keeps the pre-fix cleanup order in fixtures/sync/harness.mjs (stop, then close the store at
// once, then remove its directory: no settle), the MSGR_SAFETY_GATE=off precedent of fixtures/safety. It writes
// retained/prefix-red-cleanup.log (the command, the host, the exit and the node:test output, absolute paths redacted) and
// exits non-zero unless that run was red. Nothing here is part of `npm run check`; the log is retained once.
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const suite = 'test/fixture-cleanup.test.mjs';
const run = spawnSync(process.execPath, ['--test', suite], { cwd: root, encoding: 'utf8', timeout: 600_000,
  env: { ...process.env, MSGR_CLEANUP_SETTLE: 'off' } });
const redact = (s) => (s ?? '').split(root).join('<repo>/');
const header = ['# MSGR-14.22-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
  '# MSGR_CLEANUP_SETTLE=off = the pre-fix cleanup order of fixtures/sync/harness.mjs (stop + store.close() at once, then rm; no settle).',
  `# Command: env MSGR_CLEANUP_SETTLE=off node --test ${suite}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
  `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/cleanup/prefix-red.mjs.`, ''];
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/prefix-red-cleanup.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/cleanup/retained/prefix-red-cleanup.log\n`);
if (run.status === 0) { process.stderr.write('the pre-fix run was GREEN: the self-test pins nothing\n'); process.exit(1); }
