// TEST BUILD ONLY (MSGR-11.293-DESKTOP): the retained PRE-FIX red run of the tests named MSGR-11.293 (the fix-cause rubric: the signal before the
// diff). `node test/fixtures/a11y/prefix-red-msgr-11-293.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red inside this
// checkout, overlays ONLY test/a11y-nits.test.mjs (no production file), runs the suite there (it reads source text only, so no build step) and
// writes retained/msgr-11-293-prefix-red.log (the command, the base, the host, and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. Nothing here is part of `npm run check`; the log is retained once. On base it must be red on N1a (no decline comment above
// touchIds), N2a (the header says "Linked LAST") and N3 (CLAUDE.md's a11y.css entry omits .list-head h1), and green on N1b, N2b and R1-R4.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/a11y/prefix-red-msgr-11-293.mjs <base-commit>\n'); process.exit(2); }
const suite = 'test/a11y-nits.test.mjs';

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  await cp(`${root}${suite}`, `${work}${suite}`);
  const run = spawnSync(process.execPath, ['--test', '--test-name-pattern=MSGR-11\\.293', suite], { cwd: work, encoding: 'utf8', timeout: 300_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.293-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY this test file: ${suite}; no build (the suite reads source text only).`,
    `# Command: node --test --test-name-pattern=MSGR-11\\.293 ${suite}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/a11y/prefix-red-msgr-11-293.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-293-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/a11y/retained/msgr-11-293-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
