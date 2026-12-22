// TEST BUILD ONLY (MSGR-11.285-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// prefix-red-msgr-11-282.mjs. `node test/fixtures/calls/prefix-red-msgr-11-285.mjs <base-commit>` exports the base tree (git archive) into
// ./.prefix-red inside this checkout, overlays ONLY the test inputs (test/call-window-nits.test.mjs and the call window UI fixture it extends,
// test/fixtures/calls/call-window-ui.mjs; no production file, no docs), builds it with the base sources and runs the addressed nits (N1a the
// first window on a locked screen, N2a / N2c / N2e / N2f the protectable dep, N3a the declined note, N4a / N4b / N4c the icon-only Leave call,
// N5a the off camera's accent fade). It REQUIRES exit 1, exactly the expected failing tests, every failure an ERR_ASSERTION and no cancelled
// test; otherwise it throws and writes no log. The regression guards (N1b / N1c / N1d, N2b / N2d, N3b, N5b / N5c / N5d) are green before and
// after. Writes retained/msgr-11-285-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then
// removes ./.prefix-red. Not part of `npm run check`.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/calls/prefix-red-msgr-11-285.mjs <base-commit>\n'); process.exit(2); }
const pattern = '^MSGR-11\\.285 N';
const suites = ['test/call-window-nits.test.mjs'];
const overlay = [...suites, 'test/fixtures/calls/call-window-ui.mjs'];
/** The tests that must fail on the base (a name starts with one of these), each exactly once. */
const expected = ['MSGR-11.285 N1a', 'MSGR-11.285 N2a', 'MSGR-11.285 N2c', 'MSGR-11.285 N2e', 'MSGR-11.285 N2f', 'MSGR-11.285 N3a', 'MSGR-11.285 N4a', 'MSGR-11.285 N4b',
  'MSGR-11.285 N4c', 'MSGR-11.285 N5a'];
const log = 'msgr-11-285-prefix-red.log';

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
  const failed = [...new Set([...run.stdout.matchAll(/^✖ (MSGR-11\.285 .*?) \([\d.]+ms\)$/gm)].map((m) => m[1]))];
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
  const header = ['# MSGR-11.285-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status})`,
    `# Red set (${expected.length}, each an ERR_ASSERTION, none cancelled): ${expected.join('; ')}.`,
    '# Outside the red set, green before and after: N1b (unlock reveals, lock protects), N1c (an unlocked start reveals), N1d (a second window while locked), N2b (Linux, no requirement, reveals), N2d (darwin / win32 unchanged), N3b (one shielded() ask per poll, no memo), N5b (the slash rule byte-identical, no aria-pressed), N5c (an on camera stays neutral), N5d (data-camera from the status).',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/calls/prefix-red-msgr-11-285.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/calls/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
