// TEST BUILD ONLY (MSGR-11.165-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/settings/prefix-red-msgr-11-172.mjs. `node test/fixtures/stories/prefix-red-msgr-11-165.mjs <base-commit>`
// exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY the MSGR-11.165 tests and their
// stories fixtures (no production file), builds it with the base sources, runs the tests named MSGR-11.165 there and writes
// retained/msgr-11-165-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then
// removes ./.prefix-red. Expected red, one per nit: N1 decodes the linked state on every poll; N2 keeps a blocked author's /
// removed member's story listed with an unmoved revision; N3 evicts another sender's soonest-expiring story; N4 fans out
// stories.list on the 60th poll outside Stories; N5 finds stories.js's own initials()/tint(); N6 / N7 find no truncation / no
// distinct disabled switch rule. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/stories/prefix-red-msgr-11-165.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/stories-nits.test.mjs', 'test/stories-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/stories/state.mjs', 'test/fixtures/stories/stories-ui.mjs'];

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
  const args = ['--test', '--test-name-pattern=MSGR-11\\.165', ...suites];
  const run = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.165-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/stories/prefix-red-msgr-11-165.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-165-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/stories/retained/msgr-11-165-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
