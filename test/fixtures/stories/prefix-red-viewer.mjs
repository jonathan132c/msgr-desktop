// TEST BUILD ONLY (MSGR-23.13-DESKTOP): controller-owned pre-fix proof, following fixtures/stories/prefix-red.mjs.
// Exports a specified base INSIDE this worktree, overlays tests and test fixtures only, builds that base and runs the viewer's
// renderer suite (test/stories-viewer-ui.test.mjs) there. The fixture loads on a base without the viewer (its boundary module and
// script are optional), so every AC test fails on its OWN assertion. The receipt is written only when the build succeeded, the
// run completed failing, and every one of the named AC tests below is reported failed; anything else (a green run, a timeout, an
// import error) writes nothing. No production source or contract is overlaid.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red-viewer/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) {
  process.stderr.write('usage: node test/fixtures/stories/prefix-red-viewer.mjs <base-commit>\n'); process.exit(2);
}
const suites = ['test/stories-viewer-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/stories/state.mjs', 'test/fixtures/stories/stories-ui.mjs', 'test/fixtures/stories/photo.mjs', 'test/fixtures/settings/dom.mjs',
  'test/fixtures/settings/settings-ui.mjs', 'test/fixtures/viewer/images.mjs', 'test/fixtures/attachments/exif-fixtures.mjs'];
/** The AC tests that must each fail on the base (their names' prefixes). */
const named = ['MSGR-23.13 AC1:', 'MSGR-23.13 AC2:', 'MSGR-23.13 AC3: → on the last story', 'MSGR-23.13 AC3: a click in the stage', 'MSGR-23.13 AC5: Space stops',
  'MSGR-23.13 AC5: with prefers-reduced-motion', 'MSGR-23.13 AC6:', 'MSGR-23.13 AC7: the hint row', 'MSGR-23.13 AC7: the 44 px Close', 'MSGR-23.13 AC7: the theme file',
  'MSGR-23.13 AC8: a photo', 'MSGR-23.13 AC8: a text story', 'MSGR-23.13 AC8: a video is decoded', 'MSGR-23.13 AC8: a video the isolated player', 'MSGR-23.13 AC9:'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root, timeout: 60_000 });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work], { timeout: 60_000 });
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) {
    await mkdir(new URL('.', `file://${work}${file}`), { recursive: true });
    await cp(`${root}${file}`, `${work}${file}`);
  }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (build.status !== 0) throw new Error('pre-fix base build did not complete successfully');
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...suites], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (run.error || run.signal || run.status === null || run.status === 0) throw new Error('pre-fix proof did not produce a completed failing test run');
  const failed = run.stdout.split('\n').filter((line) => line.startsWith('✖ ')).map((line) => line.slice(2));
  const missing = named.filter((prefix) => !failed.some((name) => name.startsWith(prefix)));
  if (missing.length > 0) throw new Error(`pre-fix run did not fail the named AC tests: ${missing.join(' | ')}`);
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-23.13-DESKTOP pre-fix red run.',
    `# Base: ${base} (git archive); overlaid tests and fixtures only: ${overlay.join(', ')}.`,
    `# Command: node --test ${suites.join(' ')} (exit ${run.status}); every named AC test failed on its own assertion.`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-23-13-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/stories/retained/msgr-23-13-prefix-red.log\n`);
} finally { await rm(work, { recursive: true, force: true }); }
