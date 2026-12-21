// TEST BUILD ONLY (MSGR-11.283-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// prefix-red-msgr-11-272.mjs. `node test/fixtures/calls/prefix-red-msgr-11-283.mjs <base-commit>` exports the base tree (git archive) into
// ./.prefix-red inside this checkout, overlays ONLY the test input (test/call-ring-nits.test.mjs and the extended ring harness
// test/fixtures/calls/ring.mjs; no production file, no docs), builds it with the base sources and runs the addressed nits (N1a / N1b / N1c
// a lock or doubt mid-ring replaces the named notification, N1d the replacement's and the closed one's buttons, N1e the one-way downgrade,
// N1h the compose wiring, N2a the one-chat lookup, N2b / N2c listedMember's equivalence and cost, N2d the wiring). It REQUIRES exit 1,
// exactly the expected failing tests, every failure an ERR_ASSERTION and no cancelled test; otherwise it throws and writes no log. The
// regression guards (N1f one notification across re-checks, N1g no re-check for a generic or card ring, N1i the re-check never outlives
// the ring, N2e the lock rules through the new port) are green before and after. Writes retained/msgr-11-283-prefix-red.log (the command,
// the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. Not part of `npm run check`.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/calls/prefix-red-msgr-11-283.mjs <base-commit>\n'); process.exit(2); }
const pattern = '^MSGR-11\\.283 N';
const suites = ['test/call-ring-nits.test.mjs'];
const overlay = [...suites, 'test/fixtures/calls/ring.mjs'];
/** The tests that must fail on the base (a name starts with one of these), each exactly once. */
const expected = ['MSGR-11.283 N1a', 'MSGR-11.283 N1b', 'MSGR-11.283 N1c', 'MSGR-11.283 N1d', 'MSGR-11.283 N1e', 'MSGR-11.283 N1h',
  'MSGR-11.283 N2a', 'MSGR-11.283 N2b', 'MSGR-11.283 N2c', 'MSGR-11.283 N2d'];
const log = 'msgr-11-283-prefix-red.log';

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
    const child = spawn(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: work });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; });
    const beat = setInterval(() => process.stdout.write('.'), 15_000), kill = setTimeout(() => child.kill('SIGKILL'), 1_500_000);
    child.on('close', (status, signal) => { clearInterval(beat); clearTimeout(kill); done({ status, signal, stdout, stderr }); });
  });
  // The exact red set: every ✖ line is a test name followed by its duration (the failing-tests summary repeats each once).
  const failed = [...new Set([...run.stdout.matchAll(/^✖ (MSGR-11\.283 .*?) \([\d.]+ms\)$/gm)].map((m) => m[1]))];
  const matched = expected.map((prefix) => failed.filter((name) => name.startsWith(prefix)));
  const problems = [];
  if (run.status !== 1) problems.push(`expected exit 1, got ${run.status}${run.signal ? ` (${run.signal})` : ''}`);
  matched.forEach((names, i) => { if (names.length !== 1) problems.push(`expected exactly one failure for "${expected[i]}", got ${names.length}`); });
  if (failed.length !== expected.length) problems.push(`expected ${expected.length} failures, got ${failed.length}: ${failed.join(' | ')}`);
  const assertions = (run.stdout.match(/code: 'ERR_ASSERTION'/g) ?? []).length;
  if (assertions !== expected.length) problems.push(`expected ${expected.length} ERR_ASSERTION failures, got ${assertions}`);
  if (!/cancelled 0\b/.test(run.stdout)) problems.push('a test was cancelled (or the summary is missing)');
  if (problems.length) throw new Error(`the base is not red exactly as expected, no log written:\n${problems.join('\n')}\n${run.stdout}${run.stderr}`);
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.283-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status})`,
    `# Red set (${expected.length}, each an ERR_ASSERTION, none cancelled): ${expected.join('; ')}.`,
    '# Outside the red set, green before and after: N1f (no lock: one notification across re-checks), N1g (a generic or card ring arms no re-check), N1i (the re-check never outlives the ring), N2e (the lock rules through the new port).',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/calls/prefix-red-msgr-11-283.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/calls/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
