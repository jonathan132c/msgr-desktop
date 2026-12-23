// TEST BUILD ONLY (MSGR-11.289-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same procedure as
// prefix-red-msgr-16-3.mjs. `node test/fixtures/window-protection/prefix-red-msgr-11-289.mjs <base-commit>` exports the base tree (git archive) into
// ./.prefix-red inside this checkout, overlays ONLY test inputs (the MSGR-11.289 suite and the screenshot-policy UI harness it extends; no production file and no
// docs), builds it with the base sources, runs the MSGR-11.289 tests there and writes retained/msgr-11-289-prefix-red.log (the command, the base, the host and the
// node:test output, absolute paths redacted), then removes ./.prefix-red. EXPECTED red on the base, on assertions (the suite loads there): N1a, N1b, N1e (the
// baseline matrix is rebuilt on every decision), N2a, N2e (an unlocked column stays blank), N3a, N3c (a voice call says "Video is hidden"). The controls (N1c, N1d,
// N2b, N2c, N2d, N2f, N2g, N3b) are GREEN on the base. Nothing here is part of `npm run check`; the log is retained once (a plain .log under test/**/retained/).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/window-protection/prefix-red-msgr-11-289.mjs <base-commit>\n'); process.exit(2); }
const pattern = 'MSGR-11.289';
export const suites = ['test/window-protection-nits.test.mjs'];
/** The test-only files overlaid on the base: the suite and the shared harness it extends. */
const overlay = [...suites, 'test/fixtures/screenshot-policy/ui.mjs'];
const log = 'msgr-11-289-prefix-red.log';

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
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = [`# ${pattern}-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).`,
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/window-protection/prefix-red-msgr-11-289.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/window-protection/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
