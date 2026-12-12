// TEST BUILD ONLY (MSGR-6.13-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/typing/prefix-red.mjs. `node test/fixtures/attachments/prefix-red-msgr-6-13.mjs <base-commit>` exports the base
// tree (git archive) into ./.prefix-red-msgr-6-13 inside this checkout, overlays ONLY the new and changed test files, the attachments
// harness and group-peer fixture, docs/content-schema.md and contracts/msgr-6-13-desktop.yaml (test inputs the suites read; no production
// file), builds it with the base sources, runs the MSGR-6.13 tests there and writes retained/msgr-6-13-prefix-red.log (the command, the
// base, the host and the TAP output, absolute paths redacted), then removes the scratch tree. It writes the log only when the run is red
// AND every test that pins the new behavior failed (the guards that already hold at base, AC3 3a-3f and 3h, are expected green: the
// broken-candidate proof shows what pins them). Nothing here is part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red-msgr-6-13/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/attachments/prefix-red-msgr-6-13.mjs <base-commit>\n'); process.exit(2); }
const suites = ['test/group-attachments-send.test.mjs', 'test/group-attachments-receive.test.mjs', 'test/group-attachments-contract.test.mjs', 'test/group-attachments-ui.test.mjs', 'test/attachments.test.mjs'];
const overlay = [...suites, 'test/fixtures/attachments/harness.mjs', 'test/fixtures/attachments/group-peer.mjs', 'docs/content-schema.md', 'contracts/msgr-6-13-desktop.yaml'];
/** The tests that MUST be red at base: every one is the behavior this ticket adds (or the base's refusal of it). */
const mustBeRed = ['MSGR-6.13 AC1 picker: an image to the group uploads ONCE', 'MSGR-6.13 AC1 drop: an image to the group uploads ONCE', 'MSGR-6.13 AC1 paste: an image to the group uploads ONCE',
  'MSGR-6.13 AC1 picker: in a group chat the composer', 'MSGR-6.13 AC1 drop: in a group chat the composer', 'MSGR-6.13 AC1 paste: in a group chat the composer',
  'MSGR-6.13 AC1 a member opens it', 'MSGR-6.13 AC1 a failed upload sends nothing to the group',
  'MSGR-6.13 AC2 composer', 'MSGR-6.13 AC2 camera', 'MSGR-6.13 AC2 failures', 'MSGR-6.13 AC2 a group image received from iOS is a painted thumbnail',
  'MSGR-6.13 AC3 3g', 'MSGR-6.13 regression R7', 'MSGR-6.13 regression R9', 'MSGR-6.13 a group attachment held by a changed safety number',
  'MSGR-6.13 encodeAttachment over the vector', 'MSGR-6.13 the vector decodes with a lowercase groupId', 'MSGR-6.13 a present groupId that is not ONE UUID string',
  'MSGR-6.13 an uppercase groupId is read lowercased'];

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
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=MSGR-6.13', ...suites], { cwd: work, env, encoding: 'utf8', timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
  const red = [...run.stdout.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  if (run.status === 0) throw new Error('the base run is green: the new tests pin nothing');
  for (const name of mustBeRed) if (!red.some((r) => r.startsWith(name))) throw new Error(`"${name}" did not fail against the base:\n${red.join('\n')}`);
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = [`# MSGR-6.13-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).`,
    `# Base: ${base} (git archive), overlaid with ONLY these test inputs: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap --test-name-pattern=MSGR-6.13 ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Red at base (${red.length}): ${red.join(' | ')}`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/attachments/prefix-red-msgr-6-13.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-6-13-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; ${red.length} red; wrote test/fixtures/attachments/retained/msgr-6-13-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
