// TEST BUILD ONLY (MSGR-11.294-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same procedure as
// fixtures/perf/prefix-red-msgr-16-16.mjs. `node test/fixtures/perf/prefix-red-msgr-11-294.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside
// this checkout, overlays ONLY the two suites (perf-nits, perf-release-check), builds it with the base sources, runs the suites there plus the unchanged perf-startup control,
// and writes retained/msgr-11-294-desktop-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red.
// The fix sites (startup.mjs, seed.mjs, secret-store.mjs, startup-evidence.mjs, scripts/perf-release-check.mjs) are NOT overlaid: the base copies must be the ones that run,
// or the red would be fabricated. EXPECTED red on the base, and why:
//   - BEHAVIOURAL: N1a (startup.mjs reaches seed.mjs and the sync / provisioning / attachments harness), N2a (a report citing a missing artifact is allowed, exit 0), N2b (no
//     evidence-stale item for an edited outcome), N2c, N3a (no renderer-to-main gap), N3b (the base artifact has no marks.frameMs), N3c (no declining comment);
//   - STRUCTURAL: N1b (fixtures/perf/secret-store.mjs does not exist on the base, so its dynamic import fails) and N1c (the module is not in startupSources);
//   - CONTROLS, green on the base: N2d (no path is echoed) and the perf-startup suite, which this ticket does not change.
// Nothing here is part of `npm run check`; the log is retained once (a plain .log under test/**/retained/).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/perf/prefix-red-msgr-11-294.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/perf-nits.test.mjs', 'test/perf-release-check.test.mjs', 'test/perf-startup.test.mjs'];
/** The test-only files overlaid on the base: the two changed suites (perf-startup is the unchanged control and already exists there). */
const overlay = ['test/perf-nits.test.mjs', 'test/perf-release-check.test.mjs'];
const log = 'msgr-11-294-desktop-prefix-red.log';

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
  const header = ['# MSGR-11.294-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources. No fix site is overlaid.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    '# BEHAVIOURAL red: N1a (the graph walk reaches seed.mjs), N2a (allow on trust), N2b (no evidence-stale item), N2c, N3a / N3b (no hop gap, no marks.frameMs), N3c (no comment), and the adapted',
    '# perf-release-check test 4 (the base allows a report citing a missing artifact). STRUCTURAL red: N1b (secret-store.mjs is absent on the base) and N1c (not in startupSources).',
    '# Controls, green on the base: N2d and the unchanged perf-startup suite.',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/perf/prefix-red-msgr-11-294.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/perf/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
