// TEST BUILD ONLY (MSGR-15.5-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// fixtures/groups/prefix-red-msgr-33-5.mjs. `node test/fixtures/groups/prefix-red-msgr-15-5.mjs <base-commit>` exports the base tree (git
// archive) into ./.prefix-red inside this checkout, overlays ONLY this ticket's five new suites and the test fixtures they share (no
// production file, no doc, no contract record), builds it with the base sources, runs the suites there and writes
// retained/msgr-15-5-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes
// ./.prefix-red. The shared fixtures load the new modules through dynamic import(...).catch, so the base build loads them.
// Expected on the base (no groups.invite / join / approve channels, no invite-link or join client, no groupKey reader, no Join with link or
// invite panel): EVERY test named `MSGR-15.5 ...` is RED, whether it fails on its first assertion or because its suite cannot even import
// a module the base lacks (such a file fails as a whole, which is red too). A named test that passes on the base pins nothing: the script
// exits 1 and names it. The suites' un-prefixed controls (whole-call refusals, which the base satisfies by refusing an unknown channel)
// are listed, not judged. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/groups/prefix-red-msgr-15-5.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/groups-invite.test.mjs', 'test/groups-join.test.mjs', 'test/groups-invite-convergence.test.mjs', 'test/groups-invite-capability.test.mjs', 'test/groups-invite-ui.test.mjs'];
const fixtures = ['test/fixtures/groups/state.mjs', 'test/fixtures/groups/relay.mjs', 'test/fixtures/groups/groups-ui.mjs', 'test/fixtures/groups/groups-members-ui.mjs',
  'test/fixtures/groups/invite-ui.mjs', 'test/fixtures/groups/broken-candidate-msgr-15-5.mjs', 'test/fixtures/messages/harness.mjs'];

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
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...suites], { cwd: work, encoding: 'utf8', timeout: 1_500_000, maxBuffer: 64 * 1024 * 1024 });
  const lines = run.stdout.split('\n').map((l) => /^\s*(not )?ok \d+ - (.+?)( #.*)?$/.exec(l)).filter(Boolean).map((m) => ({ red: m[1] !== undefined, name: m[2] }));
  const named = lines.filter((l) => l.name.startsWith('MSGR-15.5')), greenNamed = named.filter((l) => !l.red);
  if (greenNamed.length > 0 || named.length === 0 && run.status === 0) failed = true;
  const verdicts = [`# named tests seen on the base: ${named.length} (red ${named.length - greenNamed.length}); a suite that cannot load fails as a whole and is red too`,
    ...greenNamed.map((l) => `# UNEXPECTED green on the base: ${l.name}`), ...lines.filter((l) => !l.red && !l.name.startsWith('MSGR-15.5')).map((l) => `# control (green on the base, not judged): ${l.name}`),
    ...lines.filter((l) => l.red && /\.mjs$/.test(l.name)).map((l) => `# whole file red (an import or fixture the base lacks): ${l.name.replace(work, '<base>/')}`)];
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-15.5-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY: ${[...suites, ...fixtures].join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/groups/prefix-red-msgr-15-5.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-15-5-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/groups/retained/msgr-15-5-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
