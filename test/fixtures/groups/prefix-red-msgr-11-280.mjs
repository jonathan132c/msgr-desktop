// TEST BUILD ONLY (MSGR-11.280-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// fixtures/groups/prefix-red-msgr-11-273.mjs. `node test/fixtures/groups/prefix-red-msgr-11-280.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY test/group-avatar-nits.test.mjs, test/group-avatar-nits-ui.test.mjs and
// test/fixtures/groups/avatar-ui.mjs (no production file), builds it with the base sources, runs the two suites there and writes
// retained/msgr-11-280-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. Expected red, each named test: the N1 final-gate tests (decrypt, short blob, three undecodable forms, the gate's end, the
// production path), the N2 request / response / boundary / UI tests, the N3 and N4 source comments and the N4 decode count, and the N5 preview
// column tests. A test that asks `groups.avatar {ref, stamp}` is also red on the base for the request shape alone; the N1 unit tests and the
// N5 / N2 UI payload assertions pin the behavior itself. The named controls are green on the base and after: transport and worker-failure
// retries, the multichat.js markup tie and a page without #columns. Exits 1 when any named red test passes on the base (it would pin
// nothing) or a control fails. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/groups/prefix-red-msgr-11-280.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/group-avatar-nits.test.mjs', 'test/group-avatar-nits-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/groups/avatar-ui.mjs'];
const red = ['MSGR-11.280 N1: a decrypt failure', 'MSGR-11.280 N1: a blob too short', 'MSGR-11.280 N1: an undecodable photo (a sanitizer refusal)',
  'MSGR-11.280 N1: an undecodable photo (a non-JPEG answer)', 'MSGR-11.280 N1: an undecodable photo (a photo with no thumbnail)', 'MSGR-11.280 N1: a final gate ends',
  'MSGR-11.280 N1: through the production service', 'MSGR-11.280 N2: the registry', 'MSGR-11.280 N2: `unchanged` is accepted', 'MSGR-11.280 N2: the boundary answers',
  'MSGR-11.280 N2: R2-b', 'MSGR-11.280 N2: R2-c', 'MSGR-11.280 N2 (UI): a painted page', 'MSGR-11.280 N2 (UI): R2-e', 'MSGR-11.280 N3 (declined): the reason',
  'MSGR-11.280 N3 (declined): one listed-chat', 'MSGR-11.280 N4 (cadence declined): the reason', 'MSGR-11.280 N4 (cadence declined): one GET',
  'MSGR-11.280 N4: an unchanged-revision', 'MSGR-11.280 N5: a preview column', 'MSGR-11.280 N5: R5-b', 'MSGR-11.280 N5: R5-c'];
const green = ['MSGR-11.280 N1: transport', 'MSGR-11.280 N1: a worker failure', 'MSGR-11.280 N5: the fake preview column', 'MSGR-11.280 N5: R5-e'];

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
  const header = ['# MSGR-11.280-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/groups/prefix-red-msgr-11-280.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-280-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/groups/retained/msgr-11-280-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
