// TEST BUILD ONLY (MSGR-34.3-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/chats/prefix-red-msgr-34-4.mjs. `node test/fixtures/transcript/prefix-red-msgr-34-3.mjs <base-commit>` exports
// the base tree (git archive) into ./.prefix-red-msgr-34-3 inside this checkout, overlays ONLY test files (the four suites carrying the
// MSGR-34.3 tests, the two harness fixtures that load time-gaps.js and model the separator, and the layout measurement module the
// layout gate imports; no production file), builds it with the base sources, runs the suites there and writes
// retained/msgr-34-3-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes
// the scratch directory.
// Expected RED (assertions): search-capability.test.mjs 'MSGR-34.3 AC1 the dispatcher ACCEPTS ...' (the widened row is an unknown field),
// 'MSGR-34.3 AC1 the gap rule gives the same answer ...' (no gapAbove on any row) and 'a 200-row window ...' (no gapAbove), the registry
// shape test (the two fields are not in the spec), time-gaps-ui.test.mjs as a whole (zero separators), time-gaps-layout.test.mjs (the
// base digest has no time-gaps section: no report, or none with the time-gaps checks). RED by ABSENCE, the weakest kind: time-gaps.test.mjs
// at load (dist/main/time-gaps.js does not exist at the base, ERR_MODULE_NOT_FOUND). Expected GREEN (controls): the refusal cases are not
// separate tests; every other pre-existing test in search-capability.test.mjs and the 12 px default row-gap clause of the layout gate
// where a base report exists.
// Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red-msgr-34-3/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/transcript/prefix-red-msgr-34-3.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/time-gaps.test.mjs', 'test/time-gaps-ui.test.mjs', 'test/search-capability.test.mjs', 'test/time-gaps-layout.test.mjs'];
const overlay = [...suites, 'test/fixtures/chats/chats-ui.mjs', 'test/fixtures/transcript/transcript-ui.mjs', 'test/layout/time-gaps.mjs'];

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
  const header = ['# MSGR-34.3-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    '# Expected RED (assertions): the widened-row ACCEPT, the kinds x directions matrix, the 200-row window, the registry shape, every time-gaps-ui test (zero separators), the layout gate (no time-gaps section).',
    '# RED by absence (the weakest kind): time-gaps.test.mjs at load (ERR_MODULE_NOT_FOUND). Expected GREEN: every other existing test of search-capability.test.mjs.',
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/transcript/prefix-red-msgr-34-3.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-34-3-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/transcript/retained/msgr-34-3-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
