import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { casesIn, digest, retained, root, suites } from './evidence.mjs';

const groups = {}, cwd = fileURLToPath(root), sourceDigest = await digest();
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
for (const [name, paths] of Object.entries(suites)) {
  const args = ['--test', '--test-reporter=tap', ...paths];
  const check = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
  if (check.status !== 0 || !/^# fail 0$/m.test(check.stdout ?? '') || casesIn(check.stdout).length === 0) {
    const names = [...(check.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((line) => line[1]);
    process.stdout.write(`${names.join('\n')}\n`);
    throw new Error(`profile proof failed: ${name}`);
  }
  const tap = check.stdout.replaceAll(cwd, './');
  await writeFile(new URL(`${name}.tap`, retained), tap);
  groups[name] = { command: ['node', ...args], exitCode: 0, tapDigest: createHash('sha256').update(tap).digest('hex'), cases: casesIn(tap) };
}
await writeFile(new URL('cases.json', retained), JSON.stringify({ schema: 'msgr-profile-cases/1', sourceDigest, host: `${process.platform}-${process.arch}`,
  node: process.versions.node, groups }, null, 2) + '\n');
