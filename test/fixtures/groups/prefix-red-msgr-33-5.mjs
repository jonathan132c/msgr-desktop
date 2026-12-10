// TEST BUILD ONLY (MSGR-33.5-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// fixtures/groups/prefix-red-msgr-33-14.mjs. `node test/fixtures/groups/prefix-red-msgr-33-5.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY this ticket's four new suites and the test fixtures they share
// (no production file, no doc, no contract record), builds it with the base sources, runs the suites there and writes
// retained/msgr-33-5-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. The shared fixtures load the new modules through dynamic import(...).catch, so the base build loads.
// Expected on the base (no groups.disband channel, no DELETE client, no #group-disband, no disband service): every named test below is RED
// except the one control, which is GREEN: the whole-call refusals (the base refuses every groups.disband payload as an unknown channel, and
// sends nothing, as the production dispatcher does for these payloads too). The Cancel / Escape / forged-IPC "no network call" clauses are
// asserted inside tests that also assert what the base cannot do, so they cannot be told apart per clause there; each is pinned on the
// fixed tree by its own assertion and by the broken-candidate proof (fixtures/groups/broken-candidate-msgr-33-5.mjs).
// Exits 1 when a named red test passes on the base (it would pin nothing) or the control fails. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/groups/prefix-red-msgr-33-5.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/group-disband-capability.test.mjs', 'test/group-disband-ui.test.mjs', 'test/group-disband-send.test.mjs', 'test/group-disband-failures.test.mjs'];
const fixtures = ['test/fixtures/groups/disband.mjs', 'test/fixtures/groups/state.mjs', 'test/fixtures/groups/relay.mjs', 'test/fixtures/groups/groups-ui.mjs',
  'test/fixtures/groups/broken-candidate-msgr-33-5.mjs', 'test/fixtures/messages/harness.mjs'];
const green = ['whole-call refusals: malformed or extra fields, a non-group chat'];
const red = ['the registry gains groups.disband LAST', 'MSGR-33.5 AC1: a forged groups.disband by a member', 'an unlisted chat answers unavailable', 'response bounds: a handler answering a state off the closed list',
  'MSGR-33.5 AC5 (static)',
  'MSGR-33.5 AC1 (UI): an admin sees', 'MSGR-33.5 AC1 (UI): a member, and any roster', 'MSGR-33.5 AC2 (UI): Disband group opens', 'MSGR-33.5 AC2 (UI): the title is written', 'MSGR-33.5 AC4 (UI)', 'MSGR-33.5 (UI): a disband that succeeds',
  'MSGR-33.5 AC3: one DELETE', 'MSGR-33.5 AC3: every other own device', 'MSGR-33.5 AC3: a member with two devices', 'MSGR-33.5 AC3: a pending member',
  'MSGR-33.5 AC4: the relay answers 403', 'MSGR-33.5 AC4: the relay is unreachable', 'MSGR-33.5 AC4: the request reached the relay', 'MSGR-33.5 AC4: a 5xx', 'MSGR-33.5 AC4: with the whole network down',
  'MSGR-33.5: the relay\'s own 404', 'MSGR-33.5: an own-device send past its deadline', 'MSGR-33.5: a stopped service answers unavailable', 'MSGR-33.5: a stop DURING a disband', 'MSGR-33.5: a 410 for an own device',
  'MSGR-33.5: groups-ports delete maps', 'MSGR-33.5 AC5: nothing the disband touches logs'];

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
  const header = ['# MSGR-33.5-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY: ${[...suites, ...fixtures].join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/groups/prefix-red-msgr-33-5.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-33-5-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/groups/retained/msgr-33-5-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
