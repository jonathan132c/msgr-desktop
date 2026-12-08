// The gate's setup phase: install the pinned Electron runtime, then heal every digest-keyed evidence set that is stale for
// the CURRENT sources, so a ticket or repair round regenerates evidence deterministically instead of an agent picking
// producers by hand. A producer is stale when the <digest16>/ directory of its set's current digest lacks its sentinel
// output, or holds a sentinel THIS branch wrote that records a failed run (the launch probe is also stale when its report
// names another Electron or a required check did not pass). Each stale producer runs through its npm script (bounded by a
// timeout) and counts as done only when it exited 0 and its sentinel is no longer stale; it is retried once (Electron screen
// capture flakes under load). A producer that fails twice has its branch-local sentinels removed, so the next attempt
// regenerates instead of reading failing evidence as fresh, and fails this phase. Producers write through writeEvidence
// (write-once against main), so healing only ever ADDS evidence and never rewrites what main already holds.
import { existsSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestDir, digestName, digestNamePattern, heldByMain, reportFailed } from '../test/evidence-dir.mjs';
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
const exists = (url) => existsSync(fileURLToPath(url));
const failedHere = (url) => !heldByMain(url) && reportFailed(url);

export async function staleProducers(sets, { exists: has = exists, fresh = probeFresh, failed = failedHere } = {}) {
  const scripts = [];
  for (const [label, base, digest, producers] of sets) {
    for (const [script, file] of producers) {
      const url = sentinel(base, digest, file);
      const stale = !has(url) || failed(url) || (script === 'probe' && !(await fresh(digest)));
      if (stale && !scripts.includes(script)) { scripts.push(script); console.log(`source-evidence: ${label} is stale (${script})`); }
    }
  }
  return scripts;
}

/**
 * Run one npm script, bounded: a hung Electron must not hold the device for the lane's whole phase timeout. The script runs
 * in its own process group and a timeout kills the whole group, so no Electron grandchild outlives it beside the retry.
 */
let live = null;
const killGroup = (child) => { try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch { /* gone */ } };
const runScript = (script, timeoutMs = 20 * 60 * 1000) => new Promise((resolve) => {
  const child = live = spawn(npm, ['run', script], { stdio: 'inherit', detached: process.platform !== 'win32' });
  const timer = setTimeout(() => {
    console.error(`source-evidence: ${script} exceeded ${timeoutMs / 60000} min; killing its process group`);
    killGroup(child);
  }, timeoutMs);
  const done = (ok) => { clearTimeout(timer); live = null; resolve(ok); };
  child.once('error', () => done(false));
  child.once('close', (code) => done(code === 0));
});

/** Remove the sentinels `script` left in this branch (never main's), so a failed run is regenerated next time. */
function dropSentinels(sets, script) {
  for (const [, base, digest, producers] of sets) {
    for (const [name, file] of producers) {
      const url = sentinel(base, digest, file);
      if (name === script && exists(url) && !heldByMain(url)) rmSync(fileURLToPath(url));
    }
  }
}

/** Heal every stale producer; returns { ok, healed } or { ok: false, failed | still }. */
export async function heal(sets, { run = runScript, stale = (s) => staleProducers(s), drop = dropSentinels, log = console.log } = {}) {
  const scripts = await stale(sets);
  if (scripts.length && !(await run('build'))) return { ok: false, failed: 'build' };
  for (const script of scripts) {
    let done = false;
    for (let attempt = 1; attempt <= 2 && !done; attempt++) {
      done = (await run(script)) && !(await stale(sets)).includes(script);
      if (!done && attempt === 1) log(`source-evidence: ${script} failed or left its sentinel stale; retrying once`);
    }
    if (!done) { drop(sets, script); return { ok: false, failed: script }; }
  }
  const still = await stale(sets);
  return still.length ? { ok: false, still } : { ok: true, healed: scripts };
}

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
/**
 * False only when `dir` (absolute) provably belongs to THIS branch alone: main's history never touched it, and every commit
 * that touched it is on the branch's own first-parent line since it forked from origin/main. A directory main held at the
 * fork and pruned later, or one a merge of main brought in (even past a stale origin/main), fails that and is kept; so is
 * everything in a shallow clone or without an origin/main ref. Deleting a kept directory would turn the branch's net diff
 * into "delete + add", which git reads as a rename and conflicts.
 */
export function heldOutsideBranch(dir, cwd = repoRoot) {
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    if (git(['rev-parse', '--is-shallow-repository']) === 'true') return true;
    git(['rev-parse', '--verify', '-q', 'origin/main^{commit}']);
    const rel = `${relative(cwd, dir).split('\\').join('/')}/`;
    if (git(['log', '-1', '--format=%H', 'origin/main', '--', rel])) return true;
    const base = git(['merge-base', 'HEAD', 'origin/main']);
    const own = new Set(git(['rev-list', '--first-parent', `${base}..HEAD`]).split('\n').filter(Boolean));
    return git(['log', '--format=%H', 'HEAD', '--', rel]).split('\n').filter(Boolean).some((sha) => !own.has(sha));
  } catch { return true; }
}

/**
 * Drop stale digest directories that only THIS branch ever had: a ticket that regenerates, then changes sources again
 * (a repair round, a merge of main), leaves its first set behind, and every such PR carried two copies of each set.
 * A directory main never held is absent from the branch's net diff once deleted, so dropping it cannot conflict; a
 * directory main holds is never touched (pruning those ships only in the deletions-only prune PR).
 */
export function dropBranchLocalStale(sets, { list = (dir) => readdirSync(dir, { withFileTypes: true }), held = (d) => heldOutsideBranch(d),
  remove = (dir) => rmSync(dir, { recursive: true }) } = {}) {
  const keep = new Map();
  for (const [, base, digest] of sets) keep.set(base.href, (keep.get(base.href) ?? new Set()).add(digestName(digest)));
  const removed = [];
  for (const [href, names] of keep) {
    const dir = fileURLToPath(href);
    let entries;
    try { entries = list(dir); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || !digestNamePattern.test(entry.name) || names.has(entry.name)) continue;
      const stale = `${dir}${entry.name}`;
      if (held(stale)) continue;
      remove(stale);
      removed.push(relative(repoRoot, stale).split('\\').join('/'));
    }
  }
  return removed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  // The detached producer no longer shares this process's group, so a SIGTERM/SIGINT sent to the phase is forwarded to it.
  for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.once(signal, () => { if (live) killGroup(live); process.exit(code); });
  const install = spawnSync(process.execPath, ['node_modules/electron/install.js'], { stdio: 'inherit' });
  if (install.error || install.status !== 0) process.exit(install.status ?? 1);
  const result = await heal(await evidenceSets());
  if (result.failed) { console.error(`source-evidence: ${result.failed} failed twice`); process.exit(1); }
  if (result.still) { console.error(`source-evidence: still stale after healing: ${result.still.join(', ')}`); process.exit(1); }
  console.log(result.healed.length ? `source-evidence: healed ${result.healed.join(', ')}` : 'source-evidence: every retained evidence set matches the current sources');
  for (const dir of dropBranchLocalStale(await evidenceSets())) console.log(`source-evidence: dropped branch-local stale set ${dir}/`);
}
