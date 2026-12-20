// TEST BUILD ONLY (MSGR-6.15-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// fixtures/groups/prefix-red-msgr-15-6.mjs. `node test/fixtures/groups/prefix-red-msgr-6-15.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY this ticket's suites and the test fixtures they share (no
// production file, no doc, no contract record), builds it with the base sources, runs the suites there and writes
// retained/msgr-6-15-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes
// ./.prefix-red.
// Expected on the base (no groups.avatar channel or service, a PNG refused, a HEIC photo answered `refused`, no group-avatar.js, no
// image-jpeg-encode.ts): every named test below is RED except the controls, which are GREEN: AC3 (a plain member under editInfo
// admins is forbidden with zero network: that behaviour pre-existed), an interlaced PNG (already `unsupported` on the base, for the
// base's reason), the whole-call refusal of a malformed answer (the base refuses every payload of a channel it does not know) and
// the pre-existing relay-id-reuse avatar test.
// Exits 1 when a named red test passes on the base (it would pin nothing) or a control fails. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/groups/prefix-red-msgr-6-15.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/group-avatar.test.mjs', 'test/group-avatar-capability.test.mjs', 'test/group-avatar-ui.test.mjs', 'test/image-jpeg-encode.test.mjs', 'test/groups.test.mjs'];
const fixtures = ['test/fixtures/groups/state.mjs', 'test/fixtures/groups/relay.mjs', 'test/fixtures/groups/groups-ui.mjs'];
const green = ['MSGR-6.15 AC3: a plain member under editInfo admins', 'MSGR-6.15 PNG boundary: an interlaced PNG', 'MSGR-6.15 a malformed or out-of-bounds answer is refused whole',
  'MSGR-15.3 AC2 avatar: a relay that issues the SAME'];
const red = ['MSGR-6.15 AC1: a member (editInfo members) sets a JPEG', 'MSGR-6.15 AC1: a PNG is accepted', 'MSGR-6.15 HEIC: a HEIC photo answers', 'MSGR-6.15 AC1 refresh:',
  'MSGR-6.15 AC2: another desktop member', 'MSGR-6.15 AC4: Remove photo clears it', 'MSGR-6.15 failure boundaries:', 'MSGR-6.15 protection:', 'MSGR-6.15 stop:', 'MSGR-6.15 nothing logs:',
  'MSGR-6.15 the registry holds groups.avatar', 'MSGR-6.15 a valid answer is accepted', 'MSGR-6.15 a malformed ref or an extra request field',
  'MSGR-6.15 encoder: a baseline JFIF', 'MSGR-6.15 encoder: deterministic', 'MSGR-6.15 encoder: refuses a size', 'MSGR-6.15 encoder: media-worker.ts is its ONLY importer',
  'MSGR-6.15 AC1 (UI): the photo paints', 'MSGR-6.15 (UI): protected withdraws', 'MSGR-6.15 (UI): none / transport clear', 'MSGR-6.15 (UI): a HEIC photo has its own message',
  'MSGR-6.15 (UI): the page loads group-avatar.js', 'MSGR-15.3 AC2 avatar: a picked photo is sanitized'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
let failed = false;
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of [...suites, ...fixtures]) await cp(`${root}${file}`, `${work}${file}`);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...suites], { cwd: work, encoding: 'utf8', timeout: 1_500_000 });
  const outcome = (prefix) => {
    const line = run.stdout.split('\n').find((l) => /^(not )?ok \d+ - /.test(l) && l.replace(/^(not )?ok \d+ - /, '').startsWith(prefix));
    return line === undefined ? 'missing' : line.startsWith('not ok') ? 'red' : 'green';
  };
  const verdicts = [...red.map((name) => [name, 'red']), ...green.map((name) => [name, 'green'])]
    .map(([name, want]) => { const got = outcome(name); if (got !== want) failed = true; return `# ${got === want ? 'as expected' : 'UNEXPECTED'}: ${name} is ${got} (want ${want})`; });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-6.15-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY: ${[...suites, ...fixtures].join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/groups/prefix-red-msgr-6-15.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-6-15-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/groups/retained/msgr-6-15-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
