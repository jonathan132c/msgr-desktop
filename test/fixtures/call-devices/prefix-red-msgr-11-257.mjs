// Run against the ticket baseline: node test/fixtures/call-devices/prefix-red-msgr-11-257.mjs <base commit>. Only the three changed suites are
// overlaid on the baseline build; the MSGR-11.257 tests that pin a behaviour change (N1, N2 twice, N3, N5) must fail there with exactly five
// assertion failures, which retained/msgr-11-257-prefix-red.log records. N4 (a declined nit's behaviour pin) is outside the red set.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) throw new Error('Supply a baseline commit');
const revision = execFileSync('git', ['rev-parse', `${base}^{commit}`], { cwd: root, encoding: 'utf8', timeout: 30_000 }).trim();
const suites = ['test/call-settings-ui.test.mjs', 'test/call-devices-capability.test.mjs', 'test/call-devices.test.mjs'];
const expected = ['N1 calls.choose', 'N2 digests', 'N2 renderer', 'N3 poll stop', 'N5 double click'];
const args = ['--test', '--test-reporter=tap', '--test-name-pattern=^MSGR-11\\.257 N[1235] ', ...suites];
const work = await mkdtemp(join(root, '.prefix-red-msgr-11-257-'));
const redact = (value) => (value ?? '').replaceAll(work, '<base>').replaceAll(root, '<repo>/');
try {
  const archive = join(work, 'base.tar');
  execFileSync('git', ['archive', '--format=tar', '-o', archive, revision], { cwd: root, timeout: 300_000 });
  execFileSync('tar', ['-xf', archive, '-C', work], { timeout: 300_000 });
  await rm(archive);
  await symlink(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
  for (const suite of suites) await copyFile(join(root, suite), join(work, suite));
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8', timeout: 300_000 });
  if (build.error || build.signal || build.status !== 0) throw new Error('Baseline build failed');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, args, { cwd: work, env, encoding: 'utf8', timeout: 180_000 });
  const tap = redact(run.stdout).replace(/[ \t]+$/gm, '');
  const failures = tap.split(/^not ok \d+ - /m).slice(1);
  const named = expected.every((name) => failures.filter((failure) => failure.startsWith(`MSGR-11.257 ${name}`)).length === 1);
  if (run.error || run.signal || run.status !== 1 || failures.length !== expected.length || !named || !/^# pass 0$/m.test(tap) || !/^# cancelled 0$/m.test(tap) ||
      !failures.every((failure) => failure.includes('ERR_ASSERTION'))) {
    throw new Error(`Baseline did not produce exactly the five expected assertion failures\n${tap}\n${redact(run.stderr)}`);
  }
  const header = [
    `# Baseline ${revision}, built with only ${suites.join(', ')} overlaid.`,
    `# Host ${process.platform}-${process.arch}, Node ${process.versions.node}.`,
    `# Command: node ${args.map((arg) => (arg.includes(' ') ? JSON.stringify(arg) : arg)).join(' ')}`,
    '# Expected exit 1. Worktree paths redacted.',
  ];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-257-prefix-red.log', import.meta.url), header.join('\n') + '\n' + tap);
  process.stdout.write('Five expected baseline assertions failed and were retained\n');
} finally {
  await rm(work, { recursive: true, force: true });
}
