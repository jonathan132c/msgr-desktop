// TEST BUILD ONLY (MSGR-33.14-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// fixtures/groups/prefix-red-msgr-11-235.mjs. `node test/fixtures/groups/prefix-red-msgr-33-14.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY this ticket's five new suites and the test fixtures they share
// (no production file, no doc, no contract record), builds it with the base sources, runs the suites there and writes
// retained/msgr-33-14-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. The shared fixtures load the new modules through dynamic import(...).catch, so the base build loads.
// Expected on the base (no groupDisband handling at all: the document reads as `other` -> `unsupported`, a group 404 maps to missing /
// offline and nothing is wiped): every named test below is RED except the controls, which are GREEN: a groupDisband for a group not
// held or from a non-member makes no request (nothing asks the relay on the base either), a route-not-found or bare 404 wipes nothing
// (nothing wipes on the base), and a row moved in place keeps its chat open (the base has no observer to close it). The AC4 runtime log
// capture goes red on the base only because the wipe it scans never happens there (nothing logs on the base: no signal either way).
// The AC3 sibling-parity test (msgr-android / msgr-ios vector lines) is SKIPPED there, not run: ./.prefix-red sits one directory deeper than
// a worktree, so no sibling checkout is beside it ("unproven here, not passed"); it is not named below. Its clauses are pinned by the
// other AC3 tests, which are red.
// Exits 1 when a named red test passes on the base (it would pin nothing) or a control fails. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/groups/prefix-red-msgr-33-14.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/group-disband-contract.test.mjs', 'test/group-disband.test.mjs', 'test/group-route-404.test.mjs', 'test/group-wipe-ui.test.mjs', 'test/group-wipe-capability.test.mjs'];
const fixtures = ['test/fixtures/groups/disband.mjs', 'test/fixtures/groups/state.mjs', 'test/fixtures/groups/relay.mjs', 'test/fixtures/messages/harness.mjs', 'test/fixtures/sync/harness.mjs'];
const green = ['MSGR-33.14 AC1 a groupDisband for a group not held', 'MSGR-33.14 AC2 a router route-not-found 404 and a bare 404', 'MSGR-33.14 AC2 controls: a row that only moves in place'];
const red = ['MSGR-33.14 AC3 docs/content-schema.md lists', 'MSGR-33.14 AC3 the codec decodes', 'MSGR-33.14 AC3 the codec encodes', 'MSGR-33.14 AC3 refusals', 'MSGR-33.14 AC3 the contract record pins',
  'MSGR-33.14 AC1 a groupDisband whose GET answers 200', 'MSGR-33.14 AC1 a groupDisband whose GET answers 403', 'MSGR-33.14 AC1 a network error is retried',
  'MSGR-33.14 AC1 the pending check survives', 'MSGR-33.14 AC1 a groupDisband whose GET answers 404', 'MSGR-33.14 AC1 a duplicate groupDisband',
  'MSGR-33.14 AC1 refusals before any request', 'MSGR-33.14 AC1 the own phone', 'MSGR-33.14 AC2 GET 404 (groups.info)', 'MSGR-33.14 AC2 GET 404 (the member service',
  'MSGR-33.14 AC2 PATCH 404 (groups.edit)', 'MSGR-33.14 AC2 PATCH 404 (groups.setRole)', 'MSGR-33.14 AC2 a group send answered 404', 'MSGR-33.14 AC2 a 404 for a group this computer does not hold',
  'MSGR-33.14 AC2 the wiped group', 'MSGR-33.14 AC2 an OPEN group chat closes', 'MSGR-33.14 AC2 controls: another open chat',
  'MSGR-33.14 reaction-notify cancel()', 'MSGR-33.14 outbox discardGroup()', 'MSGR-33.14 AC4 no file the ticket touched', 'MSGR-33.14 wiring', 'MSGR-33.14 AC4 runtime'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
let failed = false;
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of [...suites, ...fixtures]) await cp(`${root}${file}`, `${work}${file}`);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...suites], { cwd: work, encoding: 'utf8', timeout: 1_500_000 });
  const outcome = (prefix) => {
    const line = run.stdout.split('\n').find((l) => /^(not )?ok \d+ - /.test(l) && l.replace(/^(not )?ok \d+ - /, '').startsWith(prefix));
    return line === undefined ? 'missing' : line.startsWith('not ok') ? 'red' : 'green';
  };
  const verdicts = [...red.map((name) => [name, 'red']), ...green.map((name) => [name, 'green'])]
    .map(([name, want]) => { const got = outcome(name); if (got !== want) failed = true; return `# ${got === want ? 'as expected' : 'UNEXPECTED'}: ${name} is ${got} (want ${want})`; });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-33.14-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY: ${[...suites, ...fixtures].join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/groups/prefix-red-msgr-33-14.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-33-14-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/groups/retained/msgr-33-14-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
