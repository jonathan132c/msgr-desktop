// TEST BUILD ONLY (MSGR-11.112-DESKTOP): the retained PRE-FIX red run of the fast-follow regressions (the fix-cause rubric: the
// signal before the diff), the same procedure as fixtures/messages/prefix-red-nits.mjs. `node
// test/fixtures/message-delete/prefix-red-msgr-11-112.mjs <base-commit>` exports the base tree (git archive) into ./.prefix-red
// inside this checkout, overlays ONLY the two suites below and the UI fixture message-delete-ui loads (fixtures/chats/chats-ui.mjs,
// which models the Note to Self copy only when the base markup carries it; no production file), builds it with the base sources,
// runs the tests named MSGR-11.112 N there and writes retained/msgr-11-112-prefix-red.log (the command, base, host and node:test
// output, absolute paths redacted), then removes ./.prefix-red. Expected red, each on its own assertion: N1 a message deleted
// before it arrived is stored when the account state turns unreadable after authorization, and a history import over an
// unreadable account state imports the deleted message; N2 a phone deleteSync of an <author>:<ts> held in two chats purges the
// direct chat's message; N5 the hovered row's bridge is three slots tall; N6 the Note to Self confirm has no copy of its own.
// N4 is a pin of the declined nit (green on both sides). Nits 3 (declined) and 7 (a pure refactor) have no red. A timeout of
// the whole run, an import failure or a green run is not reproduction evidence. Not part of `npm run check`.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/message-delete/prefix-red-msgr-11-112.mjs <base-commit>\n'); process.exit(2); }
export const suites = ['test/message-delete-sync.test.mjs', 'test/message-delete-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/chats/chats-ui.mjs'];
const pattern = '^MSGR-11\\.112 N', args = ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, ...suites];
const expected = [
  ['MSGR-11.112 N1 a message deleted', 'the deleted message was not stored on an unreadable state'],
  ['MSGR-11.112 N1 a history import', 'nothing imported while the delete set is unreadable'],
  ['MSGR-11.112 N2', 'the direct message is not taken for the group one'],
  ['MSGR-11.112 N5', 'one slot (a lone Delete, or Reply / React level)'],
  ['MSGR-11.112 N6', 'the markup carries a Note to Self copy'],
];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) await cp(`${root}${file}`, `${work}${file}`);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 120_000 });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8', timeout: 300_000 });
  if (run.error || run.signal || run.status !== 1) throw new Error(`expected the pre-fix assertions to fail; got exit ${run.status}, signal ${run.signal}, error ${run.error?.code ?? 'none'}`);
  const failures = [...run.stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  if (failures.length !== expected.length || !expected.every(([name, why]) => failures.some((f) => f.startsWith(name)) && run.stdout.includes(why))) {
    throw new Error(`pre-fix run did not reproduce the regressions on their own assertions (failed: ${failures.join(' | ')}); retained evidence was not overwritten`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.112-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node ${args.join(' ')}   (exit ${run.status})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/message-delete/prefix-red-msgr-11-112.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-112-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/message-delete/retained/msgr-11-112-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
