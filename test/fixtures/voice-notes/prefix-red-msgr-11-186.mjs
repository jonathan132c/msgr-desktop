// TEST BUILD ONLY (MSGR-11.186-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/sounds/prefix-red-msgr-11-164.mjs. `node test/fixtures/voice-notes/prefix-red-msgr-11-186.mjs <base-commit>`
// exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY test/voice-playback.test.mjs,
// test/voice-ui.test.mjs and the voice-notes harness (no production file), builds it with the base sources, runs the
// MSGR-11.186 tests there and writes retained/msgr-11-186-prefix-red.log (the command, the base, the host and the node:test
// output, absolute paths redacted), then removes ./.prefix-red. Expected red: N1 counts one findVoiceTarget per serialized
// history write (search.ts serial() signals changed from every write's finally), N2 counts voice.status calls issued while
// document.hidden (voice.js watch() never pauses). The existing 50-call same-turn test is the green control. Not part of
// `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/voice-notes/prefix-red-msgr-11-186.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/voice-playback.test.mjs', 'test/voice-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/voice-notes/harness.mjs'];
const pattern = 'MSGR-11.186|a burst of history writes re-derives';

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
  const run = spawnSync(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.186-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern='${pattern}' ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/voice-notes/prefix-red-msgr-11-186.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-186-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/voice-notes/retained/msgr-11-186-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
