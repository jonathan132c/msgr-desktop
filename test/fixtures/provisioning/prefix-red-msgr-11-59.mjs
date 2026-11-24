// TEST BUILD ONLY (MSGR-11.59-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/settings/prefix-red-msgr-11-162.mjs. `node test/fixtures/provisioning/prefix-red-msgr-11-59.mjs <base-commit>`
// exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY the three suites below and the
// provisioning phone fixture (its recorded timer port; no production file), builds it with the base sources, runs the suites there
// and writes retained/msgr-11-59-prefix-red.log (the command, the base, the host and the node:test output, absolute paths
// redacted), then removes ./.prefix-red. Expected red: N2 (no code-lifetime timer is armed, so a waiting code stays waiting; the
// server-close guard is red too, as it reads the armed timer), N3 (Show a new code stays visible on failed/store-unavailable) and N4 (the
// shipped main.link-page cap includes the padding). N1 is test-only (the scan's own pattern list): with the new suite overlaid it
// is green on the base too, so it has no red here (declared, not faked). N4's MEASURED half (932 px before, 980 px after) is the Electron layout probe's, retained in
// test/layout/reports/; the base is not re-measured here. Not part of `npm run check`; retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/provisioning/prefix-red-msgr-11-59.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/diagnostics.test.mjs', 'test/provisioning.test.mjs', 'test/link-capability.test.mjs'];
const overlay = [...suites, 'test/fixtures/provisioning/phone.mjs'];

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
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.59-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/provisioning/prefix-red-msgr-11-59.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-59-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/provisioning/retained/msgr-11-59-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
