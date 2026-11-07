// TEST BUILD ONLY (MSGR-15.8-DESKTOP): the retained PRE-FIX red runs (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/report/prefix-red.mjs <base-commit>` (after `npm run build`) writes two logs under retained/:
//   - prefix-red-report-base.log: the base tree (git archive into ./.prefix-red inside this checkout) overlaid with ONLY the
//     new Report suites and the test fixtures they load (no production file), built with the base sources and run there. The
//     base has no Report path at all (no chats.report, no chat-report.ts, no Report button), so every new guarantee is red.
//   - prefix-red-report-guard.log: THIS tree's test/chat-report.test.mjs with MSGR_REPORT_GUARD=off, which makes the fixture
//     hand the service the requests listed at its first call, frozen (fixtures/report/state.mjs): a Report that does not
//     re-derive the ref against the requests listed NOW. The duplicate-retry assertions must go red there (a second
//     blockSync, a second outbox entry), or they pin nothing.
// It exits non-zero unless BOTH runs were red, then removes ./.prefix-red. Nothing here is part of `npm run check`; the logs
// are retained once (absolute paths redacted).
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/report/prefix-red.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/chat-report.test.mjs', 'test/chat-report-capability.test.mjs', 'test/request-report-contract.test.mjs', 'test/requests-ui.test.mjs',
  'test/chat-requests.test.mjs'];
/** The test-only files overlaid on the base (the suites and the fixtures / proposal this ticket added or changed). */
const overlay = [...suites, 'test/fixtures/report/state.mjs', 'test/fixtures/chats/chats-ui.mjs', 'contracts/msgr-15-8-desktop.yaml'];
const redact = (s) => (s ?? '').split(work).join('<base>/').split(root).join('<repo>/');
const host = `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/report/prefix-red.mjs.`;
await mkdir(new URL('retained/', import.meta.url), { recursive: true });

let baseStatus = null;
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
  baseStatus = run.status;
  const header = ['# MSGR-15.8-DESKTOP pre-fix red run on the BASE (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`, host, ''];
  await writeFile(new URL('retained/prefix-red-report-base.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
} finally {
  await rm(work, { recursive: true, force: true });
}

const guardSuite = 'test/chat-report.test.mjs';
const guard = spawnSync(process.execPath, ['--test', guardSuite], { cwd: root, encoding: 'utf8', timeout: 900_000, env: { ...process.env, MSGR_REPORT_GUARD: 'off' } });
const guardHeader = ['# MSGR-15.8-DESKTOP pre-fix red run of the duplicate-retry guard (fix-cause rubric: the signal before the diff).',
  '# MSGR_REPORT_GUARD=off = the fixture hands the production service a FROZEN requests list (no re-derivation against the requests listed now).',
  `# Command: env MSGR_REPORT_GUARD=off node --test ${guardSuite}   (exit ${guard.status}${guard.signal ? `, signal ${guard.signal}` : ''})`, host, ''];
await writeFile(new URL('retained/prefix-red-report-guard.log', import.meta.url), `${guardHeader.join('\n')}${redact(guard.stdout)}${redact(guard.stderr)}`);
process.stdout.write(`base run exit ${baseStatus}; guard-off run exit ${guard.status}; wrote test/fixtures/report/retained/prefix-red-report-{base,guard}.log\n`);
if (baseStatus === 0 || guard.status === 0) { process.stderr.write('a pre-fix run was GREEN: it pins nothing\n'); process.exit(1); }
