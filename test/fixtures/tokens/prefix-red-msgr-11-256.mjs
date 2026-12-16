// TEST BUILD ONLY (MSGR-11.256-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as prefix-red-msgr-27-15.mjs. `node test/fixtures/tokens/prefix-red-msgr-11-256.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY the test files (no production file), runs the two suites there
// (they read sources only, so nothing is built) and writes retained/msgr-11-256-prefix-red.log (the command, the base, the host and the
// node:test output, absolute paths redacted), then removes ./.prefix-red. Expected on the base:
//   N2 RED: the base has no `.msg-bubble .msg-voice .msg-file-action[aria-disabled="true"]` rule, so the selector resolves to nothing
//     (the guard, cascade and broken-candidate tests fail for that reason; the no-change pins, which
//     include the muted-on-raised control, pass).
//   N3 cannot be red on the base: the production inks (ink-blue, accent) already meet 4.5:1 on recv-1 / recv-2. Its red proof is the
//     in-test broken candidate (an author line on --color-muted must yield findings).
//   N1: the synthetic verdict tests pass on the overlaid module; the measured re-derivation is red only STRUCTURALLY, because the base
//     tree holds no retained layout report for the overlaid layout digest (no recv measurement exists there). The semantic red for N1
//     is the synthetic verdict refusals (the 27.15-era neutral-fade bubble, System ignoring the OS scheme, a missing entry, ...).
// Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/tokens/prefix-red-msgr-11-256.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/received-bubble.test.mjs', 'test/neutral-fade.test.mjs'];
const overlay = [...suites, 'test/layout/neutral-fade.mjs', 'test/layout/evidence.mjs'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 300_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.256-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; sources only, nothing built.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    '# Expected: N2 red (no recv-muted voice rule on the base); N3 cannot be red on the base (its red proof is the in-test broken candidate); N1 verdicts green,',
    '# N1 measured red only because the base holds no layout report for the overlaid digest.',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/tokens/prefix-red-msgr-11-256.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-256-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/tokens/retained/msgr-11-256-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
