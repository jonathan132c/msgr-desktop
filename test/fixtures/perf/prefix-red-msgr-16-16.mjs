// TEST BUILD ONLY (MSGR-16.16-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same procedure as
// fixtures/protection/prefix-red-msgr-12-2.mjs. `node test/fixtures/perf/prefix-red-msgr-16-16.mjs <base-commit>` exports the base tree (git archive) into
// ./.prefix-red inside this checkout, overlays ONLY test inputs (the MSGR-16.16 suites, the evidence-contract fixtures and bench scripts they load; no production
// file, no scripts/, no retained artifact), builds it with the base sources, runs the suites there and writes retained/msgr-16-16-prefix-red.log (the command, the
// base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. EXPECTED red on the base, and why:
//   - perf-policy / perf-report / perf-release-check: dist/main/performance-policy.js does not exist (the policy module is missing: a LOAD error, not an assertion),
//     and scripts/perf-release-check.mjs does not exist (the CLI is missing);
//   - perf-startup / perf-memory: no retained startup or memory artifact for the base's sources (the producers' artifacts are missing: the fixtures' guarded
//     policy import answers null, so the tests fail on their assertions);
//   - evidence-prune: the pinned evidenceSets() label and producer lists do not name the startup, memory and performance sets (an assertion, the one behavioural red).
// Most of this ticket is a new module, so most red is structural (missing module, artifacts, registration); the log says so and does not dress it as more.
// Nothing here is part of `npm run check`; the log is retained once (a plain .log under test/**/retained/).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/perf/prefix-red-msgr-16-16.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/perf-policy.test.mjs', 'test/perf-startup.test.mjs', 'test/perf-memory.test.mjs', 'test/perf-report.test.mjs', 'test/perf-release-check.test.mjs', 'test/evidence-prune.test.mjs'];
/** The test-only files overlaid on the base: the suites, and the fixtures and bench scripts they load. */
const overlay = [...suites, 'test/fixtures/perf/policy.mjs', 'test/fixtures/perf/seed.mjs', 'test/fixtures/perf/startup-evidence.mjs', 'test/fixtures/perf/memory-evidence.mjs',
  'test/fixtures/perf/report-evidence.mjs', 'test/fixtures/perf/write-report.mjs', 'test/perf/startup-launcher.mjs', 'test/perf/startup.mjs', 'test/perf/memory-bench.mjs'];
const log = 'msgr-16-16-prefix-red.log';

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
  const run = await new Promise((done) => {
    const child = spawn(process.execPath, ['--test', ...suites], { cwd: work });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; });
    const beat = setInterval(() => process.stdout.write('.'), 15_000), kill = setTimeout(() => child.kill('SIGKILL'), 600_000);
    child.on('close', (status, signal) => { clearInterval(beat); clearTimeout(kill); done({ status, signal, stdout, stderr }); });
  });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-16.16-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    '# Red here is mostly STRUCTURAL: the base has no performance-policy module, no perf:release-check CLI, no startup / memory / report artifact and no evidenceSets() entry for them.',
    '# The behavioural red is the extended evidence-prune assertion (the pinned labels and producers); the green evidence-prune tests are controls the ticket does not change.',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/perf/prefix-red-msgr-16-16.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/perf/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
