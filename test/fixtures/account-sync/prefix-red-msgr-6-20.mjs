// TEST BUILD ONLY (MSGR-6.20-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// fixtures/groups/prefix-red-msgr-33-5.mjs. `node test/fixtures/account-sync/prefix-red-msgr-6-20.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY this ticket's three new suites, the edited messages.test.mjs and the
// two new shared fixtures (no production file, no doc, no contract record), builds it with the base sources, runs the suites there and
// writes retained/msgr-6-20-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then
// removes ./.prefix-red.
// Expected on the base (no group sentSync decoder, no `unknown-group` gate, no group copy on send): every named test below is RED except
// the controls, which are GREEN: a group copy from another aci (refused before decryption on the base too), a non-UUID groupId beside a valid
// destinationAci (malformed on the base too) and a refused group send (no copy on the base either). The contract file imports the new codec
// exports, so on the base the whole file fails to load (red as a file). The AC4 log-capture test also asserts that the flows ran (the row
// the base cannot store), so it is red on the base; its "nothing logged" half is pinned on the fixed tree by its own assertions.
// Exits 1 when a named red test passes on the base (it would pin nothing) or a control fails. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/account-sync/prefix-red-msgr-6-20.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/group-sent-sync-contract.test.mjs', 'test/group-sent-sync.test.mjs', 'test/group-sent-sync-send.test.mjs', 'test/messages.test.mjs'];
const fixtures = ['test/fixtures/account-sync/group-sent-harness.mjs', 'test/fixtures/account-sync/ios-group-sent-sync.json'];
const green = ['MSGR-6.20 AC2: a group sentSync from another aci', 'MSGR-6.20 R2:', 'MSGR-6.20 R4:'];
const red = ['test/group-sent-sync-contract.test.mjs',
  'MSGR-6.20 AC1: the pinned iOS vector', 'MSGR-6.20 AC1: a redelivered guid', 'MSGR-6.20 AC1: this computer\'s own group send', 'MSGR-6.20 AC2: the same copy naming an unknown',
  'MSGR-6.20 R3:', 'MSGR-6.20 AC3:', 'MSGR-6.20 AC4:', 'MSGR-6.20 task 2:', 'AC1 group send: this device\'s sender key reaches each member device'];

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
  const outcome = (name) => {
    const line = run.stdout.split('\n').find((l) => /^(not )?ok \d+ - /.test(l) && l.replace(/^(not )?ok \d+ - /, '').includes(name));
    return line === undefined ? 'missing' : line.startsWith('not ok') ? 'red' : 'green';
  };
  const verdicts = [...red.map((name) => [name, 'red']), ...green.map((name) => [name, 'green'])]
    .map(([name, want]) => { const got = outcome(name); if (got !== want) failed = true; return `# ${got === want ? 'as expected' : 'UNEXPECTED'}: ${name} is ${got} (want ${want})`; });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-6.20-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY: ${[...suites, ...fixtures].join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/account-sync/prefix-red-msgr-6-20.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-6-20-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/account-sync/retained/msgr-6-20-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
