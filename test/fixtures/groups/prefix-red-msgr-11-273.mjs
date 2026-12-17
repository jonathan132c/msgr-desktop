// TEST BUILD ONLY (MSGR-11.273-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// fixtures/groups/prefix-red-msgr-11-247.mjs. `node test/fixtures/groups/prefix-red-msgr-11-273.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY test/groups-join-queues.test.mjs and test/groups-join.test.mjs (no
// production file), builds it with the base sources, runs the two suites there and writes retained/msgr-11-273-prefix-red.log (the command,
// the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red, each named test: N1 (forgers
// that fill every slot before approval strand the admin's only groupKey: the deferred-timer route), N1 resume (the reconnect route), N1 no
// backoff (the immediate route), N1 403 keeps it, and N1 (receive path) (the production path end to end). The named controls are green on the
// base and after: a forged overflow offer never applies, the per-group bound drops a new sender unrecorded, and the untouched MSGR-15.5 tests.
// Exits 1 when any named test passes on the base (it would pin nothing) or a control fails. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/groups/prefix-red-msgr-11-273.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/groups-join-queues.test.mjs', 'test/groups-join.test.mjs'];
const overlay = suites;
const red = ['MSGR-11.273 N1:', 'MSGR-11.273 N1 resume:', 'MSGR-11.273 N1 no backoff:', 'MSGR-11.273 N1 403 keeps it:', 'MSGR-11.273 N1 (receive path):'];
const green = ['MSGR-11.273 control: an overflowing FORGED offer', 'MSGR-11.273 control: past the per-group overflow bound', 'MSGR-15.5 review round 2: full candidate slots never evict',
  'MSGR-15.5 one candidate slot per offering aci', 'MSGR-15.5 R-d:', 'MSGR-15.5 the approved key applies the group once'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
let failed = false;
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) await cp(`${root}${file}`, `${work}${file}`);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const outcome = (prefix) => {
    const line = run.stdout.split('\n').find((l) => /^(not )?ok \d+ - /.test(l) && l.replace(/^(not )?ok \d+ - /, '').startsWith(prefix));
    return line === undefined ? 'missing' : line.startsWith('not ok') ? 'red' : 'green';
  };
  const verdicts = [...red.map((name) => [name, 'red']), ...green.map((name) => [name, 'green'])]
    .map(([name, want]) => { const got = outcome(name); if (got !== want) failed = true; return `# ${got === want ? 'as expected' : 'UNEXPECTED'}: ${name} is ${got} (want ${want})`; });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.273-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/groups/prefix-red-msgr-11-273.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-273-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/groups/retained/msgr-11-273-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
