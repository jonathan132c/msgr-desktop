// TEST BUILD ONLY (MSGR-11.75-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/account-sync/prefix-red-msgr-11-75.mjs <base-commit>` writes retained/msgr-11-75-prefix-red.log: the base
// tree (git archive into ./.prefix-red inside this checkout) overlaid with ONLY the updated suite test/account-sync.test.mjs and
// the harness read counter it uses (test/fixtures/sync/harness.mjs; no production file), built with the base sources and run
// there. On the base the at-cap eviction drops the oldest delete: tombstone first (the deleted message's replay re-records it)
// draining k retained documents reads the progress record ~3x per item, and each applied event re-reads and re-validates the
// whole account-state record (nit 2), so the tests named MSGR-11.75 N2 / N3 / N4 must go red.
// Nit 1's defect is a SKIP, not a failure: the BASE test/account-sync-contract.test.mjs (not overlaid) is run there too, where
// ../../../boards does not resolve (as in CI), and its silent `skip` of the producer re-carry is captured as the evidence. It
// exits non-zero unless the suite run was red AND the base contract run skipped, then removes ./.prefix-red. Nothing here is
// part of `npm run check`; the log is retained once (absolute paths redacted). Mechanics as fixtures/sync/prefix-red-msgr-11-145.mjs.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/account-sync/prefix-red-msgr-11-75.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/account-sync.test.mjs'];
const contract = 'test/account-sync-contract.test.mjs';
const overlay = [...suites, 'test/fixtures/sync/harness.mjs'];
const redact = (s) => (s ?? '').split(work).join('<base>/').split(root).join('<repo>/');
await mkdir(new URL('retained/', import.meta.url), { recursive: true });

let status = null, skipped = 0;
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
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 1_500_000 });
  const skip = spawnSync(process.execPath, ['--test', contract], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  status = run.status;
  skipped = Number(/^ℹ skipped (\d+)$/m.exec(skip.stdout ?? '')?.[1] ?? 0);
  const header = ['# MSGR-11.75-DESKTOP pre-fix red run on the BASE (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command 1 (nits 2 + 3 + 4, expected RED): node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/account-sync/prefix-red-msgr-11-75.mjs.`, ''];
  const second = ['', `# Command 2 (nit 1, the BASE contract suite where ../../../boards does not resolve, as in CI; expected a SILENT SKIP, exit 0):`,
    `# node --test ${contract}   (exit ${skip.status}, skipped ${skipped})`, ''];
  await writeFile(new URL('retained/msgr-11-75-prefix-red.log', import.meta.url),
    `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}${second.join('\n')}${redact(skip.stdout)}${redact(skip.stderr)}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
process.stdout.write(`base run exit ${status}, base contract skipped ${skipped}; wrote test/fixtures/account-sync/retained/msgr-11-75-prefix-red.log\n`);
if (status === 0) { process.stderr.write('the pre-fix run was GREEN: it pins nothing\n'); process.exit(1); }
if (skipped === 0) { process.stderr.write('the base contract suite did not skip: nit 1 shows no signal\n'); process.exit(1); }
