// TEST BUILD ONLY (MSGR-27.10-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as prefix-red-msgr-27-16.mjs. `node test/fixtures/tokens/prefix-red-msgr-27-10.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY test/warn-fade.test.mjs (no production file), runs it there (it
// reads sources only, so nothing is built) and writes retained/msgr-27-10-prefix-red.log (the command, the base, the host and the
// node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red: the AC3 menu rows (Delete computes the
// neutral text colour, not the flat warn) and the AC1 named-gap note (link.css does not yet name MSGR-15.9 / 15.11). Expected GREEN
// before the fix, stated honestly: the token, contrast, filled-button (.unlink-confirm), fill-sweep and press-host rows pin behaviour
// MSGR-27.16 and MSGR-27.6 already shipped; they are pins, not this ticket's fix. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/tokens/prefix-red-msgr-27-10.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/warn-fade.test.mjs'];
const overlay = [...suites];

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
  const header = ['# MSGR-27.10-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; sources only, nothing built.`,
    '# Expected red: AC3 (the destructive menu items compute the neutral text) and the AC1 named-gap note. Every other row is green here:',
    '# the tokens, contrast, .unlink-confirm fade, fill sweep and press hosts were delivered by MSGR-27.16 / MSGR-27.6 and are pinned, not fixed, by this ticket.',
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/tokens/prefix-red-msgr-27-10.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-27-10-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/tokens/retained/msgr-27-10-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
