// TEST BUILD ONLY (MSGR-14.13-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/voice-notes/prefix-red-msgr-11-186.mjs. `node test/fixtures/voice-record/prefix-red-msgr-14-13.mjs <base-commit>`
// exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY the test files named below (no
// production file), builds it with the base sources, runs them there and writes retained/msgr-14-13-prefix-red.log (the
// command, the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red:
//   (a) voice-own-note.test.mjs: this computer's own sent voice note is an attachment row and voice.play refuses it
//       (search-boundary.ts kind voice only for !outgoing, voice-boundary.ts / attachments.ts voice() refuse outgoing);
//   (b) voice-record-isolation.test.mjs: no capture-session permission exception exists (security.ts has no recordPermission:
//       permissionDecision() is a constant false on every session, so no in-context microphone grant is possible);
//   (c) voice-record-wire.test.mjs: no recorded note reaches the shared voice-note wire (no recorder, no stageVoice, so no
//       duration-carrying audio/mp4 pointer).
// Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/voice-record/prefix-red-msgr-14-13.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/voice-own-note.test.mjs', 'test/voice-record-isolation.test.mjs', 'test/voice-record-wire.test.mjs'];
const overlay = [...suites, 'test/fixtures/voice-record/harness.mjs'];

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
  const header = ['# MSGR-14.13-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/voice-record/prefix-red-msgr-14-13.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-14-13-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/voice-record/retained/msgr-14-13-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
