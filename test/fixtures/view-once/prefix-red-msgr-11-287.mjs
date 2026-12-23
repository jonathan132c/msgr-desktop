// TEST BUILD ONLY (MSGR-11.287-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// prefix-red-msgr-11-285.mjs. `node test/fixtures/view-once/prefix-red-msgr-11-287.mjs <base-commit>` exports the base tree (git archive) into
// ./.prefix-red inside this checkout, overlays ONLY the new suite (test/view-once-nits.test.mjs; no production file, no docs), builds it with
// the base sources and runs the addressed nits (N1a / N1c an off-schema record's ciphertext, N2a-N2f viewOnce.open's trusted route, N3a the
// failed status call). It REQUIRES exit 1, exactly the expected failing tests, every failure an ERR_ASSERTION and no cancelled test;
// otherwise it throws and writes no log. The regression guards (N1b, N3c) are green before and after. Writes
// retained/msgr-11-287-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. Not part of `npm run check`.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/view-once/prefix-red-msgr-11-287.mjs <base-commit>\n'); process.exit(2); }
const pattern = '^MSGR-11\\.287 N';
const suites = ['test/view-once-nits.test.mjs'];
const overlay = [...suites];
/** The tests that must fail on the base (a name starts with one of these), each exactly once. */
const expected = ['MSGR-11.287 N1a', 'MSGR-11.287 N1c', 'MSGR-11.287 N2a', 'MSGR-11.287 N2b', 'MSGR-11.287 N2c', 'MSGR-11.287 N2d', 'MSGR-11.287 N2e',
  'MSGR-11.287 N2f', 'MSGR-11.287 N3a'];
const log = 'msgr-11-287-prefix-red.log';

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
  const failed = [...new Set([...run.stdout.matchAll(/^✖ (MSGR-11\.287 .*?) \([\d.]+ms\)$/gm)].map((m) => m[1]))];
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
  const header = ['# MSGR-11.287-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status})`,
    `# Red set (${expected.length}, each an ERR_ASSERTION, none cancelled): ${expected.join('; ')}.`,
    '# Outside the red set, green before and after: N1b (a spent off-schema item: later statuses write nothing and move no revision), N3c (Close after a failed status call: hidden dialog, 0x0 canvas, focus on the tile, the tile reads Opened).',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/view-once/prefix-red-msgr-11-287.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/view-once/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
