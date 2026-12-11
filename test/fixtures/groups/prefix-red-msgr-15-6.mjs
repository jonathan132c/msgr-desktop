// TEST BUILD ONLY (MSGR-15.6-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// fixtures/groups/prefix-red-msgr-33-5.mjs. `node test/fixtures/groups/prefix-red-msgr-15-6.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY this ticket's four new suites and the test fixtures they share
// (no production file, no doc, no contract record), builds it with the base sources, runs the suites there and writes
// retained/msgr-15-6-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. The new suites load the new modules through dynamic import(...).catch, so the base build loads them.
// Expected on the base (no groups.addCandidates / groups.addMembers channel, no `add` on groups.members, no #group-add, no groups-add
// module): every named test below is RED except the controls, which are GREEN: the whole-call refusals (the base refuses every
// payload of a channel it does not know, and sends nothing, as the production dispatcher does for these payloads too) and the add
// PATCH body (groups-codec.ts encodeMembersPatchBody is the MSGR-15.4 codec this ticket reuses unchanged).
// Exits 1 when a named red test passes on the base (it would pin nothing) or a control fails. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/groups/prefix-red-msgr-15-6.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/groups-add.test.mjs', 'test/groups-add-capability.test.mjs', 'test/groups-add-ui.test.mjs', 'test/groups-add-contract.test.mjs'];
const fixtures = ['test/fixtures/groups/add-helpers.mjs', 'test/fixtures/groups/groups-add-ui.mjs', 'test/fixtures/groups/state.mjs', 'test/fixtures/groups/relay.mjs',
  'test/fixtures/groups/groups-ui.mjs', 'test/fixtures/groups/broken-candidate-msgr-15-6.mjs'];
const green = ['whole-call refusals: malformed, forged or extra fields, a non-group chat, a duplicate', 'the add body is the WHOLE roster'];
const red = ['MSGR-15.6 text rules', 'MSGR-15.6 AC1: the dialog\'s people', 'MSGR-15.6 AC1: Confirm PATCHes', 'MSGR-15.6 AC1: ONE "You added', 'MSGR-15.6 AC1: existing members are disabled and never re-added',
  'MSGR-15.6 AC1 failures are distinct', 'MSGR-15.6 AC1 offline', 'MSGR-15.6: a journal that cannot be settled', 'MSGR-15.6 AC1: a message lane that is down',
  'MSGR-15.6 AC2: `add` follows role', 'MSGR-15.6 AC2: a forged groups.addMembers by a member under admins-only (and', 'MSGR-15.6 AC2: a revocation stored after the dialog opened',
  'registry gains groups.addCandidates', 'MSGR-15.6 AC2: a forged groups.addMembers by a member under admins-only /', 'response bounds: rows off the closed words', 'MSGR-15.6 AC2: no answer carries an aci',
  'the add service and its boundary log nothing',
  'MSGR-15.6 AC1: tab switches preserve one selected set', 'MSGR-15.6 AC1 (UI): an existing member', 'MSGR-15.6 AC1 (UI): Cancel, Close and Escape', 'MSGR-15.6 AC1 (UI): focus is trapped',
  'MSGR-15.6 AC1 (UI) failures', 'MSGR-15.6 AC2 (UI): Add members is hidden', 'MSGR-15.6 AC2 (UI): a revocation while', 'MSGR-15.6 AC2 (UI): an answer saying allowed false',
  'the shipped markup, script order and styles', 'the proposal exposes only the two add channels', 'groups.css\'s --gr-add-*'];
// Not listed: the two sibling-checkout cases ("msgr-server's patch still gates ...", "msgr-ios's Add members copy ...") SKIP when the sibling checkouts are not
// reachable from the overlay's location, so they read green there whatever the base is; on the fixed tree they run (the log of the fixed tree shows them).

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
  const header = ['# MSGR-15.6-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY: ${[...suites, ...fixtures].join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/groups/prefix-red-msgr-15-6.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-15-6-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/groups/retained/msgr-15-6-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
