// The gate's setup phase: install the pinned Electron runtime, then heal every digest-keyed evidence set that is stale for
// the CURRENT sources, so a ticket or repair round regenerates evidence deterministically instead of an agent picking
// producers by hand. A set is stale when the <digest16>/ directory of its current digest lacks a producer's sentinel output
// (the launch probe is also stale when its report names another Electron or a required check did not pass). Each missing
// producer runs once through its npm script, retried once (Electron screen capture flakes under load); a producer that
// still fails, or leaves its sentinel missing, fails this phase. Producers write through writeEvidence (write-once against
// main), so healing only ever ADDS a directory and never rewrites evidence main already holds.
import { existsSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digestDir } from '../test/evidence-dir.mjs';
import * as probe from '../test/probe/evidence.mjs';
import * as layout from '../test/layout/evidence.mjs';
import * as voice from '../test/fixtures/voice-notes/evidence.mjs';
import * as profile from '../test/fixtures/profile/evidence.mjs';
import * as transcript from '../test/fixtures/transcript/bench-evidence.mjs';
import * as search from '../test/fixtures/search/bench-evidence.mjs';
import * as messages from '../test/fixtures/messages/latency-evidence.mjs';

const host = `${process.platform}-${process.arch}`;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

/** [label, base, digest, [[npm script, sentinel file in the digest dir], ...]] for every converted set. */
export async function evidenceSets() {
  return [
    ['launch probe', probe.reportsDir, await probe.launchDigest(), [['probe', probe.reportName(process.platform, process.arch)]]],
    ['layout', layout.reportsDir, await layout.layoutDigest(), [['layout', layout.reportName(process.platform, process.arch)]]],
    ['voice playback', voice.retained, await voice.digest(), [['voice:evidence', 'cases.json'], ['voice:ui-evidence', `ui-${host}.json`]]],
    ['voice recording', voice.retained, await voice.digest(voice.recordingSources),
      [['voice:evidence', 'recording-cases.json'], ['voice:record-ui-evidence', `record-ui-${host}.json`]]],
    ['profile', profile.retained, await profile.digest(), [['profile:evidence', 'cases.json'], ['profile:ui-evidence', `ui-${host}.json`]]],
    ['transcript bench', transcript.retainedDir, await transcript.benchDigest(), [['bench:transcript', transcript.reportName(process.platform, process.arch)]]],
    ['search bench', search.retainedDir, await search.benchDigest(), [['bench:search', search.reportName(process.platform, process.arch)]]],
    ['messages latency', messages.retainedDir, await messages.latencyDigest(), [['messages:evidence', messages.reportName(process.platform, process.arch)]]],
  ];
}

const sentinel = (base, digest, file) => new URL(file, digestDir(base, digest));

/** The launch probe's extra conditions: the report names the pinned Electron and every required check passed. */
async function probeFresh(digest) {
  let report;
  try { report = JSON.parse(await readFile(sentinel(probe.reportsDir, digest, probe.reportName(process.platform, process.arch)), 'utf8')); } catch { return false; }
  return report?.sourceDigest === digest && report?.electron === pkg.devDependencies.electron
    && Array.isArray(report?.checks) && report.checks.length === probe.requiredChecks.length
    && probe.requiredChecks.every((name, i) => report.checks[i]?.name === name && report.checks[i]?.pass === true);
}

/** The npm scripts to run, in order and deduplicated, for every stale set. */
export async function staleProducers(sets, { exists = (url) => existsSync(fileURLToPath(url)), fresh = probeFresh } = {}) {
  const scripts = [];
  for (const [label, base, digest, producers] of sets) {
    for (const [script, file] of producers) {
      const stale = !exists(sentinel(base, digest, file)) || (script === 'probe' && !(await fresh(digest)));
      if (stale && !scripts.includes(script)) { scripts.push(script); console.log(`source-evidence: ${label} is stale (${script})`); }
    }
  }
  return scripts;
}

const run = (args) => { const r = spawnSync(npm, args, { stdio: 'inherit' }); return !r.error && r.status === 0; };
// A producer counts as done only when it exited 0 AND wrote its sentinel(s): one that exits 0 without its output (a cleanup
// error swallowed before the write) is a failure, retried like any other.
const produced = async (sets, script) => !(await staleProducers(sets)).includes(script);

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const install = spawnSync(process.execPath, ['node_modules/electron/install.js'], { stdio: 'inherit' });
  if (install.error || install.status !== 0) process.exit(install.status ?? 1);
  const sets = await evidenceSets();
  const scripts = await staleProducers(sets);
  if (scripts.length && !run(['run', 'build'])) process.exit(1);
  for (const script of scripts) {
    if (run(['run', script]) && await produced(sets, script)) continue;
    console.log(`source-evidence: ${script} failed or wrote no sentinel; retrying once`);
    if (!(run(['run', script]) && await produced(sets, script))) { console.error(`source-evidence: ${script} failed twice`); process.exit(1); }
  }
  const still = await staleProducers(sets);
  if (still.length) { console.error(`source-evidence: still stale after healing: ${still.join(', ')}`); process.exit(1); }
  console.log(scripts.length ? `source-evidence: healed ${scripts.join(', ')}` : 'source-evidence: every retained evidence set matches the current sources');
}
