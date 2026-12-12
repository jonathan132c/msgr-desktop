// TEST BUILD ONLY (MSGR-11.237-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/press/prefix-red-msgr-27-3.mjs. `node test/fixtures/press/prefix-red-msgr-11-237.mjs <base-commit>`
// exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY the new tests and the measurement
// modules they import (test/press.test.mjs with its vm harness, test/neutral-fade.test.mjs with test/layout/neutral-fade.mjs,
// evidence.mjs and press.mjs; no production file), runs them there (they read sources and the retained layout report only, so
// nothing is built) and writes retained/msgr-11-237-prefix-red.log (the command, the base, the host and the node:test output,
// absolute paths redacted), then removes ./.prefix-red. Expected red on the base: the held layer and chip rings still exclude only
// :disabled, press.js holds and measures an aria-disabled="true" button, the --raised list still names .username-copy and
// .msg-actions, there is no decline comment, and the base's retained layout report carries no ariaDisabledPress measurement.
// Expected green (the tests are not vacuous): the aria-disabled="false" / absent controls, the disabled-attribute cases and the
// contrast reading behind the decline. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/press/prefix-red-msgr-11-237.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/press.test.mjs', 'test/neutral-fade.test.mjs'];
const overlay = [...suites, 'test/fixtures/press/press-ui.mjs', 'test/layout/press.mjs', 'test/layout/neutral-fade.mjs', 'test/layout/evidence.mjs'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 300_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.237-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; sources only, nothing built.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/press/prefix-red-msgr-11-237.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-237-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/press/retained/msgr-11-237-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
