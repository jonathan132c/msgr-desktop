// TEST BUILD ONLY (MSGR-11.233-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the
// procedure of fixtures/groups/prefix-red-msgr-11-235.mjs. `node test/fixtures/ci/prefix-red-msgr-11-233-desktop.mjs <base-commit>`
// exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY test/evidence-heal-restore.test.mjs
// (no production file; the suite and scripts/source-evidence.mjs are plain .mjs, so no build), runs the suite there and writes
// retained/msgr-11-233-desktop-prefix-red.log (the command, the base, the host and the node:test output, absolute paths
// redacted), then removes ./.prefix-red. Expected red, each named test: N1 (a rewritten file of a main-held stale set is left as
// the branch wrote it), N2 (a deleted file stays gone and branch-added files stay), N3 (the merge-base lacks the set, so
// origin/main's copy is the source), N4 (a merge resolved to the branch's bytes stays so). The named controls are green on the
// base and after: current / branch-added sets untouched with a branch-only stale set still dropped, an unmodified main-held set
// with zero writes, no origin/main, a shallow clone. Exits 1 when any named red test passes on the base (it would pin nothing)
// or a control fails. Not part of `npm run check`; the log is retained once and records the base run only.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/ci/prefix-red-msgr-11-233-desktop.mjs <base-commit>\n'); process.exit(2); }
const suite = 'test/evidence-heal-restore.test.mjs';
const red = ['MSGR-11.233 N1', 'MSGR-11.233 N2', 'MSGR-11.233 N3', 'MSGR-11.233 N4'];
const green = ['MSGR-11.233 control: current and branch-added sets are untouched', 'MSGR-11.233 control: a main-held stale set the branch did not modify',
  'MSGR-11.233 control: without an origin/main ref', 'MSGR-11.233 control: a shallow clone'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
let failed = false;
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  await cp(`${root}${suite}`, `${work}${suite}`);
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  const outcome = (prefix) => {
    const line = run.stdout.split('\n').find((l) => /^(not )?ok \d+ - /.test(l) && l.replace(/^(not )?ok \d+ - /, '').startsWith(prefix));
    return line === undefined ? 'missing' : line.startsWith('not ok') ? 'red' : 'green';
  };
  const verdicts = [...red.map((name) => [name, 'red']), ...green.map((name) => [name, 'green'])]
    .map(([name, want]) => { const got = outcome(name); if (got !== want) failed = true; return `# ${got === want ? 'as expected' : 'UNEXPECTED'}: ${name} is ${got} (want ${want})`; });
  const redact = (s) => (s ?? '').split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.233-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY: ${suite}; scripts/source-evidence.mjs is the base's.`,
    `# Command: node --test --test-reporter=tap ${suite}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/ci/prefix-red-msgr-11-233-desktop.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-233-desktop-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/ci/retained/msgr-11-233-desktop-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
