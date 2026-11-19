// Prepare source-bound retained evidence with the original producers. A second run
// verifies the same bytes without re-timing or rewriting already-current reports.
import { access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const run = (argv, quiet = false) => spawnSync(process.execPath, argv, {
  stdio: quiet ? 'pipe' : 'inherit', timeout: 600_000,
});
const require = createRequire(import.meta.url);
try { await access(require('electron')); }
catch {
  const installed = run(['node_modules/electron/install.js']);
  if (installed.error || installed.status !== 0) process.exit(installed.status ?? 1);
}
const producers = [
  ['test/voice-evidence.test.mjs', 'voice:evidence'],
  ['test/transcript-bench.test.mjs', 'bench:transcript'],
  ['test/workspace-layout.test.mjs', 'layout'],
  ['test/probe-evidence.test.mjs', 'probe'],
];
for (const [test, producer] of producers) {
  const current = run(['--test', test], true);
  if (!current.error && current.status === 0) {
    console.log(`source-evidence: ${producer} is current`);
    continue;
  }
  console.log(`source-evidence: regenerating ${producer}`);
  const made = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['run', producer], { stdio: 'inherit', timeout: 600_000 });
  if (made.error || made.status !== 0) process.exit(made.status ?? 1);
  const verified = run(['--test', test]);
  if (verified.error || verified.status !== 0) process.exit(verified.status ?? 1);
}
