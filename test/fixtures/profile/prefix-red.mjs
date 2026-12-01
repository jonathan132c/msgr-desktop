import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { retained, root } from './evidence.mjs';

const cwd = fileURLToPath(root);
const base = process.argv[2];
if (!/^[a-f0-9]{7,40}$/.test(base ?? '')) throw new Error('a baseline commit is required');
const work = await mkdtemp(join(cwd, '.profile-baseline-'));
const overlay = 'test/fixtures/profile/prefix-red-cases.mjs';
const args = ['--test', '--test-reporter=tap', overlay];
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
try {
  const archive = join(work, 'base.tar');
  execFileSync('git', ['archive', '--format=tar', '-o', archive, base], { cwd, timeout: 60_000 });
  execFileSync('tar', ['-xf', archive, '-C', work], { timeout: 60_000 });
  await rm(archive);
  await symlink(join(cwd, 'node_modules'), join(work, 'node_modules'), 'dir');
  await mkdir(join(work, 'test/fixtures/profile'), { recursive: true });
  await cp(join(cwd, overlay), join(work, overlay));
  const build = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: work, timeout: 120_000 });
  if (build.status !== 0) throw new Error('profile baseline build failed');
  const run = spawnSync(process.execPath, args, { cwd: work, env, encoding: 'utf8', timeout: 120_000 });
  const names = [...run.stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((match) => match[1]);
  if (run.error || run.signal || run.status !== 1 || names.length !== 2
    || names[0] !== 'authorized keyed text requests the sender profile' || names[1] !== 'received profile updates the same list and open header'
    || !run.stdout.includes('profile GET at completed receive checkpoint') || !run.stdout.includes('resolved name at completed UI checkpoint')) {
    throw new Error('baseline did not reproduce both profile assertions');
  }
  const redacted = run.stdout.replaceAll(work, '<baseline>').replaceAll(cwd, './');
  await writeFile(new URL('prefix-red.log', retained), `# Base ${base}\n# Node ${process.versions.node} on ${process.platform}-${process.arch}\n# node ${args.join(' ')} (exit 1)\n${redacted}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
