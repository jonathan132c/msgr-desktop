// `node scripts/evidence-prune.mjs` deletes stale digest-keyed evidence directories (test/evidence-dir.mjs). Under each
// converted base it removes every subdirectory named exactly 16 lowercase hex characters that is not the current digest16
// of that base's set(s), and touches nothing else (static inputs, logs and every other name stay).
// Ship its result in a PR of its OWN that contains nothing else, never on a ticket or repair branch: producers only add
// <base>/<digest16>/, and git merges a branch's NET diff, so a branch that both deletes an old directory and adds a new one
// (in any number of commits) reads as a rename and two such PRs conflict (rename/rename) where adds-only merges cleanly.
// It refuses a dirty tree: "current" is computed from the working tree, so an uncommitted source edit would delete HEAD's set.
// Deliberately not an npm script: package.json is a digested launch source.
// .github/workflows/evidence-prune.yml runs it weekly and opens the deletions-only PR; the repo owner approves it.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { digestName, digestNamePattern } from '../test/evidence-dir.mjs';

/** Remove each digest-named subdirectory of `base` whose name is not in `keep`; returns the removed names. */
export async function pruneStale(base, keep) {
  const removed = [];
  for (const entry of await readdir(base, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !digestNamePattern.test(entry.name) || keep.includes(entry.name)) continue;
    await rm(new URL(`${entry.name}/`, base), { recursive: true });
    removed.push(entry.name);
  }
  return removed.sort();
}

/** Every converted base with the digest(s) its current set(s) are keyed by. */
export async function currentSets() {
  const probe = await import('../test/probe/evidence.mjs'), layout = await import('../test/layout/evidence.mjs');
  const voice = await import('../test/fixtures/voice-notes/evidence.mjs'), profile = await import('../test/fixtures/profile/evidence.mjs');
  const transcript = await import('../test/fixtures/transcript/bench-evidence.mjs'), search = await import('../test/fixtures/search/bench-evidence.mjs');
  const messages = await import('../test/fixtures/messages/latency-evidence.mjs'), edit = await import('../test/fixtures/profile-edit/evidence.mjs');
  const protection = await import('../test/fixtures/protection/evidence.mjs');
  const startup = await import('../test/fixtures/perf/startup-evidence.mjs'), memory = await import('../test/fixtures/perf/memory-evidence.mjs');
  const perfReport = await import('../test/fixtures/perf/report-evidence.mjs'), release = await import('../test/fixtures/release/evidence.mjs');
  return [[release.retained, [await release.digest()]], [perfReport.retained,[await startup.startupDigest(), await memory.memoryDigest(), await perfReport.reportDigest()]],
    [protection.retained, [await protection.digest()]],[probe.reportsDir, [await probe.launchDigest()]], [layout.reportsDir, [await layout.layoutDigest()]],
    [voice.retained, [await voice.digest(), await voice.digest(voice.recordingSources)]], [profile.retained, [await profile.digest()]],
    [edit.retained, [await edit.digest()]],
    [transcript.retainedDir, [await transcript.benchDigest()]], [search.retainedDir, [await search.benchDigest()]],
    [messages.retainedDir, [await messages.latencyDigest()]]];
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = new URL('../', import.meta.url).href;
  const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
  if (status.status !== 0 || status.stdout.trim() !== '') {
    process.stderr.write('evidence-prune: refusing: the working tree is not clean (or git failed); commit or stash first\n');
    process.exit(2);
  }
  for (const [base, digests] of await currentSets()) {
    for (const name of await pruneStale(base, digests.map(digestName))) process.stdout.write(`removed ${base.href.slice(root.length)}${name}/\n`);
  }
}
