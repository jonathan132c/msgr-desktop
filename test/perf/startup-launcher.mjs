// `npm run bench:startup` (MSGR-16.16-DESKTOP): a NODE parent (so a launch is observed from OUTSIDE the process that is launching, the
// background-launcher.mjs pattern) that seeds ONE linked, synced store of dataset.chats chats through the production link and initial-sync
// paths (fixtures/perf/seed.mjs), then runs launches.first + launches.warm launches, each a FRESH process and profile over its own copy of that
// store: `electron test/perf/startup.mjs <store copy> <result> <rows>`. Launch time is performance.now() from just before spawn to the child's
// CHAT-LIST-VISIBLE line (the child prints it in the first frame in which the listed rows have a measured rect and onboarding is hidden).
// Every wait is bounded and named: a launch bound that expires kills the child and records `timeout`; a SIGTERM / SIGINT to this process is
// forwarded to the child, records NOTHING and exits 143 / 130 (`stopped`, never a timeout). It writes
// test/fixtures/perf/retained/<digest16>/startup-<platform>-<arch>.json and exits 0 whether or not the proposal was met; exit 1 only on a harness failure.
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { makeDigestDir, writeEvidence } from '../evidence-dir.mjs';
import { bounds, classifyLaunch, dataset, launches, namedGaps, repoRoot, reportName, retainedDir, round, schema, startupDigest, startupTarget, ticket } from '../fixtures/perf/startup-evidence.mjs';

/**
 * One observed launch. `spawnChild()` returns a child-like object (`stdout` data events, one `exit`/`error`, `kill`). Resolves with how it ended,
 * classified from what this parent observed (classifyLaunch). `stop()` forwards SIGTERM, which classifies as `stopped`.
 */
export function observeLaunch({ spawnChild, boundMs = bounds.launchMs, now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  const started = now(), child = spawnChild();
  let visibleAt = null, timedOut = false, buffer = '';
  const done = new Promise((resolve) => {
    const timer = setTimer(() => { timedOut = true; child.kill('SIGKILL'); }, boundMs);
    child.stdout?.on('data', (data) => { buffer += data; if (visibleAt === null && buffer.includes('CHAT-LIST-VISIBLE')) visibleAt = now(); });
    child.once('error', () => { clearTimer(timer); resolve({ outcome: 'harness-failed', spawnToVisibleMs: null, code: null, signal: null }); });
    child.once('exit', (code, signal) => {
      clearTimer(timer);
      const outcome = classifyLaunch({ timedOut, signal, code, visible: visibleAt !== null });
      resolve({ outcome, spawnToVisibleMs: outcome === 'measured' ? round(visibleAt - started) : null, code, signal });
    });
  });
  return { done, stop: () => child.kill('SIGTERM') };
}

async function main() {
  const electron = createRequire(import.meta.url)('electron'), childFile = fileURLToPath(new URL('./startup.mjs', import.meta.url));
  const { seedStore } = await import('../fixtures/perf/seed.mjs');
  const work = await mkdtemp(join(os.tmpdir(), 'msgr-startup-bench-')), seeded = join(work, 'seed');
  let current = null, stopping = null;
  for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.once(signal, () => { stopping = code; current?.stop(); });
  const runs = [];
  let exitCode = 1;
  try {
    const seed = await seedStore(seeded, { seed: dataset.seed, chats: dataset.chats });
    if (seed.listed !== dataset.chats) throw new Error(`the seeded store lists ${seed.listed} chats, not ${dataset.chats}`);
    let first = null;
    for (let i = 0; i < launches.first + launches.warm && stopping === null; i++) {
      const kind = i < launches.first ? 'first' : 'warm', copy = join(work, `run-${i}`), result = join(work, `run-${i}.json`);
      await cp(seeded, copy, { recursive: true });
      current = observeLaunch({ spawnChild: () => spawn(electron, [childFile, copy, result, String(seed.listed)], { stdio: ['ignore', 'pipe', 'ignore'] }) });
      const observed = await current.done; current = null;
      let detail = null;
      try { detail = JSON.parse(await readFile(result, 'utf8')); } catch { /* no result: a timeout or a crash */ }
      await rm(copy, { recursive: true, force: true });
      if (observed.outcome === 'harness-failed') throw new Error(`launch ${i + 1} failed: ${detail?.error ?? `exit ${observed.code} ${observed.signal ?? ''}`}`);
      if (observed.outcome === 'measured' && first === null) first = detail;
      runs.push({ index: i, kind, outcome: observed.outcome, spawnToVisibleMs: observed.spawnToVisibleMs, exitCode: observed.code, marks: detail?.marks ?? null, rows: detail?.rows ?? null,
        // What made it "visible": the first row's MEASURED rect, the computed styles and the viewport, and the verdict the child reached on them.
        rect: detail?.rect ?? null, computed: detail?.computed ?? null, viewport: detail?.viewport ?? null, visible: detail?.visible ?? null });
    }
    if (stopping !== null) { process.stderr.write('startup bench: stopped; nothing recorded\n'); exitCode = stopping; return; }
    const digest = await startupDigest(), target = startupTarget(runs), done = runs.filter((r) => r.outcome === 'measured');
    let commit = 'unknown';
    try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fileURLToPath(repoRoot), encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }
    const cpus = os.cpus(), view = first?.viewport ?? null;
    const report = { schema, ticket, platform: process.platform, arch: process.arch, startedAt: new Date().toISOString(),
      device: { platform: process.platform, arch: process.arch, osVersion: first?.device?.osVersion ?? os.release(), osRelease: os.release(), distro: first?.device?.distro ?? '', cpuModel: cpus[0]?.model ?? 'unknown',
        cpus: cpus.length, memoryGiB: Math.round(os.totalmem() / 2 ** 30), displayHz: first?.device?.displayHz ?? 0, scaleFactor: first?.device?.scaleFactor ?? 0 },
      build: { electron: first?.versions?.electron ?? 'unknown', chrome: first?.versions?.chrome ?? 'unknown', node: first?.versions?.node ?? process.versions.node, commit, sourceDigest: digest,
        secretStore: 'bench wrap (seed.mjs perfSecretStore), real AES-256-GCM records; the OS keychain unwrap is not on this path', window: view },
      dataset: { ...dataset, listed: seed.listed, titlesDigest: (await import('node:crypto')).createHash('sha256').update(JSON.stringify(seed.titles)).digest('hex') },
      launches, runs, summary: { measured: done.length, firstMs: target.firstMs, warmMs: done.filter((r) => r.kind === 'warm').map((r) => r.spawnToVisibleMs).sort((a, b) => a - b) },
      target, namedGaps };
    const dir = await makeDigestDir(retainedDir, digest);
    await writeEvidence(new URL(reportName(process.platform, process.arch), dir), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`startup (${dataset.chats} chats): first ${target.firstMs} ms, warm p95 ${target.measuredMs} ms over ${target.warmMeasured} launches -> ${target.complete ? (target.met ? 'met' : 'NOT met') : 'INCOMPLETE'} (proposed ${target.proposedMs} ms)\n`);
    exitCode = 0;
  } catch (error) {
    process.stderr.write(`startup bench failed: ${error && error.message}\n`);
  } finally { await rm(work, { recursive: true, force: true }).catch(() => undefined); process.exitCode = exitCode; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) await main();
