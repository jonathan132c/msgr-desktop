// TEST BUILD ONLY (MSGR-33.11-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same procedure as
// fixtures/screenshot-dot/prefix-red.mjs. `node test/fixtures/screenshot-policy/prefix-red.mjs <base-commit>` exports the base tree (git archive)
// into ./.prefix-red inside this checkout, overlays ONLY test inputs (the MSGR-33.11 suites, the fixtures they load and the contract record; no
// production file and no docs), builds it with the base sources, runs the MSGR-33.11 tests there and writes retained/msgr-33-11-prefix-red.log
// (the command, the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. The shared message harness
// loads the new composition with a catch (a base has none: no `screenshots` port, no screenshots.* handler), and the tests reach new entries
// through optional chaining or fail on an assertion, so the base fails on assertions, not on load errors. EXPECTED: AC1-AC8, R1, R2, R3, R5 and
// R7 red on the base; R8 (a requirement-free text keeps its bytes) and the AC9 log scan may be green there, which the log shows too.
// Nothing here is part of `npm run check`; the log is retained once (a plain .log under test/**/retained/).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
// Review round 2: `<base-commit> R2-deadlock` runs ONLY test/screenshot-policy-deadlock.test.mjs (set() holding the queue the receive lane
// waits on) against the pre-fix commit and writes retained/msgr-33-11-r2-deadlock-prefix-red.log; without it, the original run as above.
const base = process.argv[2], round = process.argv[3] ?? '', deadlock = round === 'R2-deadlock';
if (!/^[0-9a-f]{7,40}$/.test(base ?? '') || (round && !deadlock)) { process.stderr.write('usage: node test/fixtures/screenshot-policy/prefix-red.mjs <base-commit> [R2-deadlock]\n'); process.exit(2); }
const pattern = deadlock ? 'MSGR-33.11 R2-deadlock' : 'MSGR-33.11';
export const suites = deadlock ? ['test/screenshot-policy-deadlock.test.mjs'] : ['test/screenshot-policy.test.mjs', 'test/screenshot-policy-groups.test.mjs', 'test/screenshot-lock.test.mjs',
  'test/screenshot-capability.test.mjs', 'test/screenshot-lock-ui.test.mjs', 'test/screenshot-settings-ui.test.mjs', 'test/screenshot-contract.test.mjs', 'test/screenshot-logs.test.mjs'];
/** The test-only files overlaid on the base. */
const overlay = [...suites, 'test/fixtures/messages/harness.mjs', 'test/fixtures/groups/relay.mjs', 'test/fixtures/groups/state.mjs', 'test/fixtures/screenshot-policy/ui.mjs',
  'contracts/msgr-33-11-desktop.yaml'];
const log = deadlock ? 'msgr-33-11-r2-deadlock-prefix-red.log' : 'msgr-33-11-prefix-red.log';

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
  // Asynchronous, with a heartbeat: on the base each red test can wait out a fixture timeout idle, which a quiet host would read as a hang.
  const run = await new Promise((done) => {
    const child = spawn(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: work });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; });
    const beat = setInterval(() => process.stdout.write('.'), 15_000), kill = setTimeout(() => child.kill('SIGKILL'), 1_500_000);
    child.on('close', (status, signal) => { clearInterval(beat); clearTimeout(kill); done({ status, signal, stdout, stderr }); });
  });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = [`# ${pattern}-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).`,
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/screenshot-policy/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/screenshot-policy/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
