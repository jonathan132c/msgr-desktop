// TEST BUILD ONLY (MSGR-30.3-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/typing/prefix-red.mjs. `node test/fixtures/verified-badge/prefix-red.mjs <base-commit> [MSGR-11.243]` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY test inputs (the two MSGR-30.3 suites, the workspace UI suite whose
// header test changed, the fixtures they load, the contract record and the design export the geometry tests read; no production file),
// builds it with the base sources, runs the MSGR-30.3 tests there and writes retained/msgr-30-3-prefix-red.log (the command, the
// base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. The renderer scripts and fixtures
// read the new component through optional chaining / `.catch(() => '')`, so the base fails on assertions, not on load errors.
// MSGR-11.243-DESKTOP: an optional second argument `MSGR-11.243` (default MSGR-30.3, whose behavior and log are unchanged) runs only
// test/verified-badge.test.mjs's MSGR-11.243 tests (the same overlay) and writes retained/msgr-11-243-prefix-red.log.
// Nothing here is part of `npm run check`; the log is retained once (a plain .log under test/**/retained/).
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2], pattern = process.argv[3] ?? 'MSGR-30.3';
if (!/^[0-9a-f]{7,40}$/.test(base ?? '') || !['MSGR-30.3', 'MSGR-11.243'].includes(pattern)) { process.stderr.write('usage: node test/fixtures/verified-badge/prefix-red.mjs <base-commit> [MSGR-30.3 | MSGR-11.243]\n'); process.exit(2); }
export const suites = pattern === 'MSGR-11.243' ? ['test/verified-badge.test.mjs'] : ['test/verified-badge.test.mjs', 'test/verified-badge-ui.test.mjs', 'test/workspace-ui.test.mjs'];
/** The test-only files overlaid on the base. */
const overlay = [...suites, 'test/fixtures/verified-badge/accname.mjs', 'test/fixtures/verified-badge/css.mjs', 'test/fixtures/chats/chats-ui.mjs',
  'test/fixtures/messages/harness.mjs', 'test/fixtures/groups/groups-ui.mjs', 'test/fixtures/settings/dom.mjs', 'contracts/msgr-30-3-desktop.yaml',
  'design/exports/DesktopContactInfo.dc.html'];
const log = pattern === 'MSGR-11.243' ? 'msgr-11-243-prefix-red.log' : 'msgr-30-3-prefix-red.log';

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
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/verified-badge/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/verified-badge/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
