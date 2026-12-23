// TEST BUILD ONLY (MSGR-11.286-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same procedure as
// prefix-red-msgr-12-2.mjs. `node test/fixtures/protection/prefix-red-msgr-11-286.mjs <base-commit>` exports the base tree (git archive) into
// ./.prefix-red inside this checkout, overlays ONLY test inputs (the MSGR-11.286 suite and the fixture it loads; no production file, no
// package.json, no docs), builds it with the base sources, runs the MSGR-11.286 tests there and writes retained/msgr-11-286-desktop-prefix-red.log
// (the command, the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. EXPECTED red on the base:
// N1a-N1d (a later observation overwrites an observed row; no `conflict` word) and N2 (protection:report runs a second build). The GREEN controls
// the log shows are R1-R6, which pin that the ticket changes nothing else. Nothing here is part of `npm run check`.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/protection/prefix-red-msgr-11-286.mjs <base-commit>\n'); process.exit(2); }
const pattern = 'MSGR-11.286';
export const suites = ['test/protection-nits.test.mjs'];
/** The test-only files overlaid on the base: the suite and the fixture it loads. */
const overlay = [...suites, 'test/fixtures/protection/hosts.mjs'];
const log = 'msgr-11-286-desktop-prefix-red.log';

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
    const beat = setInterval(() => process.stdout.write('.'), 15_000), kill = setTimeout(() => child.kill('SIGKILL'), 600_000);
    child.on('close', (status, signal) => { clearInterval(beat); clearTimeout(kill); done({ status, signal, stdout, stderr }); });
  });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = [`# ${pattern}-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).`,
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/protection/prefix-red-msgr-11-286.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/protection/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
