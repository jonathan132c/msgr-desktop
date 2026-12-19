// TEST BUILD ONLY (MSGR-23.25): controller-owned pre-fix proof, following fixtures/stories/prefix-red-msgr-23-13.mjs.
// Exports a specified base INSIDE this worktree, overlays the video-story BEHAVIOUR suites and their fixtures only, builds that base and
// retains its red output. No production source or contract is overlaid; no log is written unless the build succeeded and the tests failed.
// The protocol / host suite (test/story-video-host.test.mjs) imports modules the base does not have, so it is deliberately not listed: the
// suites below import only modules the base has, and go red on ASSERTIONS (an unknown channel refused, the bar still on the pointer's
// duration, no host command, no download).
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) {
  process.stderr.write('usage: node test/fixtures/stories/prefix-red-msgr-23-25.mjs <base-commit>\n'); process.exit(2);
}
const suites = ['test/story-video.test.mjs', 'test/story-video-ui.test.mjs', 'test/story-video-capability.test.mjs'];
const overlay = [...suites, 'test/fixtures/stories/viewer.mjs', 'test/fixtures/stories/mp4.mjs', 'test/fixtures/stories/video-host.mjs', 'test/fixtures/stories/state.mjs',
  'test/fixtures/stories/stories-ui.mjs', 'test/fixtures/settings/dom.mjs', 'test/fixtures/settings/settings-ui.mjs', 'test/fixtures/messages/harness.mjs', 'test/fixtures/attachments/harness.mjs'];
const log = 'retained/msgr-23-25-desktop-prefix-red.log';

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  // The archive carries the retained evidence sets too, so both steps get a few minutes on a loaded host.
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root, timeout: 300_000 });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work], { timeout: 300_000 });
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) {
    await mkdir(new URL('.', `file://${work}${file}`), { recursive: true });
    await cp(`${root}${file}`, `${work}${file}`);
  }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (build.status !== 0) throw new Error('pre-fix base build did not complete successfully');
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 600_000 });
  if (run.error || run.signal || run.status === null || run.status === 0) throw new Error('pre-fix proof did not produce a completed failing test run');
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-23.25-DESKTOP pre-fix red run.',
    `# Base: ${base} (git archive); overlaid tests only: ${overlay.join(', ')}.`,
    `# Command: node --test ${suites.join(' ')} (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(log, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/stories/${log}\n`);
} finally { await rm(work, { recursive: true, force: true }); }
