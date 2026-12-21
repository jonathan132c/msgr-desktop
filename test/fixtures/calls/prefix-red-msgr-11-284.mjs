// TEST BUILD ONLY (MSGR-11.284-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// prefix-red-msgr-11-283.mjs. `node test/fixtures/calls/prefix-red-msgr-11-284.mjs <base-commit>` exports the base tree (git archive) into
// ./.prefix-red inside this checkout, overlays ONLY the test input (test/call-history-ui.test.mjs; no production file, no docs) and runs the
// addressed nits (N1a the narrow column beside an open conversation, N2a / N2b the blank unavailable column from an answered and a refused
// status, N2d its markup, N3a / N3c / N3e focus falling to <body> on a wide, an already-selected narrow and an unlisted activation, N4 the
// comment's channel names). The base is NOT built: this suite reads src/renderer/*.js, index.html and the stylesheet with readFile and loads
// nothing from dist/. It REQUIRES exit 1, exactly the expected failing tests, every failure an ERR_ASSERTION and no cancelled test; otherwise it
// throws and writes no log. The regression guards (N1b, N1c, N2c, N3b, N3d, N3f) are green before and after. Writes
// retained/msgr-11-284-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. Not part of `npm run check`.
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/calls/prefix-red-msgr-11-284.mjs <base-commit>\n'); process.exit(2); }
const pattern = '^MSGR-11\\.284 N';
const suites = ['test/call-history-ui.test.mjs'];
const overlay = [...suites];
/** The tests that must fail on the base (a name starts with one of these), each exactly once. */
const expected = ['MSGR-11.284 N1a', 'MSGR-11.284 N2a', 'MSGR-11.284 N2b', 'MSGR-11.284 N2d', 'MSGR-11.284 N3a', 'MSGR-11.284 N3c', 'MSGR-11.284 N3e', 'MSGR-11.284 N4'];
const log = 'msgr-11-284-prefix-red.log';

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const run = await new Promise((done) => {
    const child = spawn(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: work });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; });
    const kill = setTimeout(() => child.kill('SIGKILL'), 300_000);
    child.on('close', (status, signal) => { clearTimeout(kill); done({ status, signal, stdout, stderr }); });
  });
  // The exact red set: every ✖ line is a test name followed by its duration (the failing-tests summary repeats each once).
  const failed = [...new Set([...run.stdout.matchAll(/^✖ (MSGR-11\.284 .*?) \([\d.]+ms\)$/gm)].map((m) => m[1]))];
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
  const header = ['# MSGR-11.284-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; not built (the suite reads src/ with readFile).`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status})`,
    `# Red set (${expected.length}, each an ERR_ASSERTION, none cancelled): ${expected.join('; ')}.`,
    '# Outside the red set, green before and after: N1b (the Chats entry restores the pane only while the chat is selected), N1c (an already-selected chat\'s row ends on the conversation pane), N2c (ready never shows the unavailable line), N3b (narrow: Back keeps focus), N3d (focus outside the column is not moved), N3f (the stand-in matches search.js / ui.js).',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/calls/prefix-red-msgr-11-284.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/calls/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
