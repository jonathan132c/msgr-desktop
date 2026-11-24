// TEST BUILD ONLY (MSGR-11.180-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/settings/prefix-red-msgr-11-172.mjs. `node test/fixtures/privacy/prefix-red-msgr-11-180.mjs <base-commit>`
// exports the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY test/privacy-ui.test.mjs and its
// privacy / chats fixtures (no production file), builds it with the base sources, runs the suite there and writes
// retained/msgr-11-180-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then
// removes ./.prefix-red. Expected red: N2 (privacy.status polled outside Settings), N3a (no visible #privacy-note), N3b (a second
// identical failure not announced), N4 (the duplicated .privacy-switch markup and rules) and N5 (no card spacing rule). Nits 1
// and 6 are a reasoned decline and a comment and owe no red. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/privacy/prefix-red-msgr-11-180.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/privacy-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/privacy/privacy-dom.mjs', 'test/fixtures/chats/chats-ui.mjs'];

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
  const header = ['# MSGR-11.180-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/privacy/prefix-red-msgr-11-180.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-180-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/privacy/retained/msgr-11-180-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
