// The gate's setup phase: install the pinned Electron runtime, then regenerate ONLY the launch probe report, and only
// when its explicit staleness check fails (no report in the <digest16>/ directory of the current launch digest, Electron version,
// required check names). Every other retained
// report (voice:evidence, bench:transcript, layout, ...) is verified by its own freshness test in the `test` phase, so a
// stale one turns the gate red and is refreshed by hand through its producer; this phase never heals it.
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { launchDigest, reportName, reportsDir, requiredChecks } from '../test/probe/evidence.mjs';
import { digestDir } from '../test/evidence-dir.mjs';

const digest = await launchDigest();
let report;
try { report = JSON.parse(await readFile(new URL(reportName(process.platform, process.arch), digestDir(reportsDir, digest)), 'utf8')); } catch { report = null; }
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const fresh = report?.sourceDigest === digest && report?.electron === pkg.devDependencies.electron
  && Array.isArray(report?.checks) && report.checks.length === requiredChecks.length
  && requiredChecks.every((name, i) => report.checks[i]?.name === name && report.checks[i]?.pass === true);
const install = spawnSync(process.execPath, ['node_modules/electron/install.js'], { stdio: 'inherit' });
if (install.error || install.status !== 0) process.exit(install.status ?? 1);
if (!fresh) {
  const probe = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'probe'], { stdio: 'inherit' });
  process.exit(probe.status ?? 1);
}
console.log('source-evidence: retained Electron report matches current sources and required checks');
