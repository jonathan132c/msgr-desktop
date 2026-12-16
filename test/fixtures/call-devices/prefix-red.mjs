// Run against the ticket baseline: node test/fixtures/call-devices/prefix-red.mjs <base commit>. Only the public-path suite is overlaid on
// the baseline build; it must fail with exactly the four behavioural assertion failures, which retained/msgr-15-14-prefix-red.log records.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) throw new Error('Supply a baseline commit');
const revision = execFileSync('git', ['rev-parse', `${base}^{commit}`], { cwd: root, encoding: 'utf8', timeout: 30_000 }).trim();
const suite = 'test/call-devices-public.test.mjs';
const expected = ['the registry has the four calls capabilities', 'ships a labelled Choose button and picker', 'the Calls status is a polite live region',
  'the shipped page loads the call-settings script'];
const args = ['--test', '--test-reporter=tap', '--test-name-pattern=^MSGR-15\\.14 ', suite];
const work = await mkdtemp(join(root, '.prefix-red-calls-'));
const redact = (value) => (value ?? '').replaceAll(work, '<base>').replaceAll(root, '<repo>/');
try {
  const archive = join(work, 'base.tar');
  execFileSync('git', ['archive', '--format=tar', '-o', archive, revision], { cwd: root, timeout: 300_000 });
  execFileSync('tar', ['-xf', archive, '-C', work], { timeout: 300_000 });
  await rm(archive);
  await symlink(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
  await copyFile(join(root, suite), join(work, suite));
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 300_000 });
  if (build.error || build.signal || build.status !== 0) throw new Error('Baseline build failed');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, args, { cwd: work, env, encoding: 'utf8', timeout: 120_000 });
  const tap = redact(run.stdout).replace(/[ \t]+$/gm, '');
  const failures = tap.split(/^not ok \d+ - /m).slice(1);
  if (run.error || run.signal || run.status !== 1 || failures.length !== expected.length || !/^# pass 0$/m.test(tap) || !/^# cancelled 0$/m.test(tap) ||
      !failures.every((failure, index) => failure.startsWith('MSGR-15.14 ') && failure.includes(expected[index]) && failure.includes('ERR_ASSERTION'))) {
    throw new Error(`Baseline did not produce all four behavioural assertion failures\n${tap}\n${redact(run.stderr)}`);
  }
  const header = [
    `# Baseline ${revision}, built with only ${suite} overlaid.`,
    `# Host ${process.platform}-${process.arch}, Node ${process.versions.node}.`,
    `# Command: node ${args.map((arg) => (arg.includes(' ') ? JSON.stringify(arg) : arg)).join(' ')}`,
    '# Expected exit 1. Worktree paths redacted.',
  ];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-15-14-prefix-red.log', import.meta.url), header.join('\n') + '\n' + tap);
  process.stdout.write('Four expected baseline assertions failed and were retained\n');
} finally {
  await rm(work, { recursive: true, force: true });
}
