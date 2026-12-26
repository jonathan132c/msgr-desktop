// The gate's setup phase: install the pinned Electron runtime, then heal every digest-keyed evidence set that is stale for
// the CURRENT sources, so a ticket or repair round regenerates evidence deterministically instead of an agent picking
// producers by hand. A producer is stale when the <digest16>/ directory of its set's current digest lacks its sentinel
// output, or holds a sentinel THIS branch wrote that records a failed run (the launch probe is also stale when its report
// names another Electron or a required check did not pass). Each stale producer runs through its npm script (bounded by a
// timeout) and counts as done only when it exited 0 and its sentinel is no longer stale; it is retried once (Electron screen
// capture flakes under load). A producer that fails twice has its branch-local sentinels removed, so the next attempt
// regenerates instead of reading failing evidence as fresh, and fails this phase. Producers write through writeEvidence
// (write-once against main), so healing only ever ADDS evidence and never rewrites what main already holds. A heal that
// fails then undoes every evidence write of its own run (restoreEvidence), so the phase fails red on a clean tree. Last, it
// settles the stale sets (dropBranchLocalStale): one only this branch had is dropped, one main holds is restored file by file
// to its merge-base copy (never deleted wholesale), so the branch's net diff under it is empty and the prune PR merges clean.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestDir, digestName, digestNamePattern, heldByMain, reportFailed } from '../test/evidence-dir.mjs';
import * as probe from '../test/probe/evidence.mjs';
import * as layout from '../test/layout/evidence.mjs';
import * as voice from '../test/fixtures/voice-notes/evidence.mjs';
import * as profile from '../test/fixtures/profile/evidence.mjs';
import * as edit from '../test/fixtures/profile-edit/evidence.mjs';
import * as transcript from '../test/fixtures/transcript/bench-evidence.mjs';
import * as search from '../test/fixtures/search/bench-evidence.mjs';
import * as messages from '../test/fixtures/messages/latency-evidence.mjs';
import * as protection from '../test/fixtures/protection/evidence.mjs';
import * as startup from '../test/fixtures/perf/startup-evidence.mjs';
import * as memory from '../test/fixtures/perf/memory-evidence.mjs';
import * as perfReport from '../test/fixtures/perf/report-evidence.mjs';
import * as release from '../test/fixtures/release/evidence.mjs';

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
    ['profile edit', edit.retained, await edit.digest(), [['profile:edit-evidence', 'evidence.json']]],
    ['transcript bench', transcript.retainedDir, await transcript.benchDigest(), [['bench:transcript', transcript.reportName(process.platform, process.arch)]]],
    ['search bench', search.retainedDir, await search.benchDigest(), [['bench:search', search.reportName(process.platform, process.arch)]]],
    ['messages latency', messages.retainedDir, await messages.latencyDigest(), [['messages:evidence', messages.reportName(process.platform, process.arch)]]],
    // The capability report only (node, no Electron); the native probes depend on TCC and an operator and stay unregistered (voice-native precedent).
    ['protection capability', protection.retained, await protection.digest(), [['protection:report', 'capability-report.json']]],
    // MSGR-16.16-DESKTOP: the startup and memory benches, then the aggregate report LAST (its digest folds in the upstream digests, so the
    // report is built only after every set it reads is fresh).
    ['startup bench', startup.retained, await startup.startupDigest(), [['bench:startup', startup.reportName(process.platform, process.arch)]]],
    ['memory bench', memory.retained, await memory.memoryDigest(), [['bench:memory', memory.reportName(process.platform, process.arch)]]],
    ['performance report', perfReport.retained, await perfReport.reportDigest(), [['perf:report', perfReport.reportFile]]],
    // MSGR-16.14-DESKTOP: the release gate's retained negative-path run (node only), after the performance report its aggregate check reads.
    ['release gate', release.retained, await release.digest(), [['release:evidence', release.casesFile]]],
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

/** The repo-relative evidence roots of `sets`, deduplicated. */
export const evidenceRoots = (sets, cwd = repoRoot) => [...new Set(sets.map(([, base]) => relative(cwd, fileURLToPath(base))))];

const gitList = ([command, ...args], cwd) => execFileSync('git', [command, '-z', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').filter(Boolean);
/** Under `roots`: tracked files that differ from the index, and untracked files (the two things the lane's readiness check refuses). */
export const evidenceDirt = (roots, cwd = repoRoot) => ({
  changed: gitList(['diff', '--name-only', '--', ...roots], cwd),
  added: gitList(['ls-files', '--others', '--exclude-standard', '--', ...roots], cwd),
});

/**
 * Undo what a FAILED heal wrote under `roots`: restore tracked files it rewrote or deleted from the INDEX (the staged
 * candidate the lane reviewed), remove files it created. A path already dirty in `before` is left alone, keeping whatever
 * the run wrote to it; in the lane `before` is empty, since readiness requires the tree to equal the index. Run by hand,
 * any new untracked file under the roots that appeared during the run is removed. Without this a producer that dies
 * part-way leaves a partial set, the lane reads it as a candidate that changed after its readiness review, and records the
 * run as incomplete instead of red, so no repair round ever sees the failing producer (MSGR-15.5 and 15.6, 2026-12-10).
 * Returns the paths undone.
 */
export function restoreEvidence(roots, before, cwd = repoRoot) {
  const now = evidenceDirt(roots, cwd);
  const changed = now.changed.filter((p) => !before.changed.includes(p));
  const added = now.added.filter((p) => !before.added.includes(p));
  if (changed.length) execFileSync('git', ['checkout', '--', ...changed], { cwd });
  for (const p of added) rmSync(join(cwd, p), { force: true });
  return [...changed, ...added];
}

/**
 * The phase's heal: heal(), then on failure undo this run's evidence writes so the phase fails red on a clean tree. A git
 * error while measuring or restoring is logged and never replaces the heal's own result, so the caller still prints the
 * real failure.
 */
export async function healClean(sets, { run = heal, cwd = repoRoot, roots = evidenceRoots(sets, cwd), log = console.error } = {}) {
  let before = null;
  try { before = evidenceDirt(roots, cwd); } catch (error) { log(`source-evidence: cannot measure the evidence roots, a failure will not be undone: ${error.message}`); }
  const result = await run(sets);
  if (!result.ok && before) {
    try {
      const undone = restoreEvidence(roots, before, cwd);
      if (undone.length) log(`source-evidence: undid ${undone.length} evidence write(s) of this failed run, e.g. ${undone.slice(0, 3).join(', ')}`);
    } catch (error) { log(`source-evidence: could not undo this failed run's evidence writes: ${error.message}`); }
  }
  return result;
}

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

/** The files under `dir` (absolute paths) and its subdirectories deepest first, real directories only (a symlink is a file). */
function walk(dir, found = { files: [], dirs: [] }) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { walk(path, found); found.dirs.push(path); } else found.files.push(path);
  }
  return found;
}

/**
 * Put the held stale directory `dir` (absolute) back to its copy in the merge-base with origin/main, else origin/main's own
 * (the branch added the same digest on its own), file by file: a file the branch rewrote or deleted comes back byte for byte,
 * one it added (committed or not) is removed, and nothing is staged. Then the branch's net diff under `dir` is empty, so the
 * prune PR's deletion of it merges clean (MSGR-15.9 rewrote one PNG of a main-held set and the prune conflicted on it).
 * Answers 'restored' | 'unchanged' | 'none' (neither side has the directory) | 'refused'; every git doubt (a shallow clone, no
 * origin/main, a symlink or submodule entry, any git error) is 'refused' before one byte is written, so the set stays as it was.
 */
export function restoreHeldStale(dir, cwd = repoRoot) {
  const git = (args, encoding = 'utf8') => execFileSync('git', args, { cwd, encoding, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  const rel = `${relative(cwd, dir).split('\\').join('/')}/`;
  let source;
  try {
    if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') return 'refused';
    git(['rev-parse', '--verify', '-q', 'origin/main^{commit}']);
    const tree = (rev) => git(['ls-tree', '-r', '-z', '--full-tree', rev, '--', rel]).split('\0').filter(Boolean)
      .map((line) => { const tab = line.indexOf('\t'); const [mode, type, sha] = line.slice(0, tab).split(' '); return { mode, type, sha, path: line.slice(tab + 1) }; });
    let entries = tree(git(['merge-base', 'HEAD', 'origin/main']).trim());
    if (!entries.length) entries = tree('origin/main');
    if (!entries.length) return 'none';
    if (entries.some(({ mode, type }) => type !== 'blob' || (mode !== '100644' && mode !== '100755'))) return 'refused';
    // Read every blob first, in its worktree form (autocrlf / eol), so a git failure part-way leaves the directory untouched.
    source = entries.map((entry) => ({ ...entry, bytes: git(['cat-file', '--filters', `--path=${entry.path}`, entry.sha], 'buffer') }));
  } catch { return 'refused'; }
  let changed = false;
  const wanted = new Set(source.map(({ path }) => join(cwd, ...path.split('/'))));
  for (const { path, mode, bytes } of source) {
    const target = join(cwd, ...path.split('/'));
    let have = null;
    try { have = readFileSync(target); } catch { /* missing */ }
    if (have?.equals(bytes)) continue;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { mode: mode === '100755' ? 0o755 : 0o644 });
    changed = true;
  }
  const { files, dirs } = walk(dir);
  for (const file of files) if (!wanted.has(file)) { rmSync(file); changed = true; }
  for (const emptied of dirs) if (readdirSync(emptied).length === 0) { rmdirSync(emptied); changed = true; }
  return changed ? 'restored' : 'unchanged';
}

/**
 * Settle the stale digest directories under the sets' evidence bases. One only THIS branch ever had (a ticket that
 * regenerates, then changes sources again: a repair round, a merge of main) is dropped, since every such PR carried two
 * copies of each set; it is absent from the branch's net diff once deleted, so that cannot conflict. One main holds (or held
 * at the fork) is never deleted, because the branch's "delete + add" would read as a rename against the prune PR; it is
 * restored to its merge-base copy instead (restoreHeldStale), so the branch's net diff under it is empty and the
 * deletions-only prune PR merges clean. Returns { dropped, restored }, repo-relative paths with '/' separators; a held
 * directory the restore answers `none`, `unchanged` or `refused` for is kept as it is and listed in neither.
 */
export function dropBranchLocalStale(sets, { list = (dir) => readdirSync(dir, { withFileTypes: true }), cwd = repoRoot,
  held = (d) => heldOutsideBranch(d, cwd), restore = (d) => restoreHeldStale(d, cwd), remove = (dir) => rmSync(dir, { recursive: true }) } = {}) {
  const keep = new Map();
  for (const [, base, digest] of sets) keep.set(base.href, (keep.get(base.href) ?? new Set()).add(digestName(digest)));
  const dropped = [], restored = [];
  for (const [href, names] of keep) {
    const dir = fileURLToPath(href);
    let entries;
    try { entries = list(dir); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || !digestNamePattern.test(entry.name) || names.has(entry.name)) continue;
      const stale = `${dir}${entry.name}`, shown = relative(cwd, stale).split('\\').join('/');
      if (held(stale)) { if (restore(stale) === 'restored') restored.push(shown); continue; }
      remove(stale);
      dropped.push(shown);
    }
  }
  return { dropped, restored };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  // The detached producer no longer shares this process's group, so a SIGTERM/SIGINT sent to the phase is forwarded to it.
  for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.once(signal, () => { if (live) killGroup(live); process.exit(code); });
  const install = spawnSync(process.execPath, ['node_modules/electron/install.js'], { stdio: 'inherit' });
  if (install.error || install.status !== 0) process.exit(install.status ?? 1);
  const result = await healClean(await evidenceSets());
  if (result.failed) { console.error(`source-evidence: ${result.failed} failed twice`); process.exit(1); }
  if (result.still) { console.error(`source-evidence: still stale after healing: ${result.still.join(', ')}`); process.exit(1); }
  console.log(result.healed.length ? `source-evidence: healed ${result.healed.join(', ')}` : 'source-evidence: every retained evidence set matches the current sources');
  const { dropped, restored } = dropBranchLocalStale(await evidenceSets());
  for (const dir of dropped) console.log(`source-evidence: dropped branch-local stale set ${dir}/`);
  for (const dir of restored) console.log(`source-evidence: restored main-held stale set ${dir}/ to its merge-base copy`);
}
