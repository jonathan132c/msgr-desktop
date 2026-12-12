// `npm run bench:transcript` (MSGR-13.10-DESKTOP AC3) runs `electron test/perf/transcript-bench.mjs`: the reproducible
// 10,000-message transcript benchmark through the PRODUCTION path. A fixed-seed generator (test/fixtures/transcript/
// bench-evidence.mjs `dataset`) writes one chat's history through the production writer (search.ts recordMessageHistory, in
// batches) into a REAL encrypted device store (device-store.ts, AES-256-GCM sealed records) in a temp directory; the
// secret-store wrap is the test fixture's (test/fixtures/fake-secret-store.mjs), so no OS keychain is touched. The main
// process serves every registry channel through the production dispatchCapability() with the production search-boundary.ts
// handlers (the chat list is a controlled one-row stand-in: the boundary only reads its ref and title), and loads the
// production entrypoint (dist/renderer/index.html) with the production windowPreferences() and preload. In the renderer
// the controlled chat row (DOM, as the layout probe writes it) is clicked: ui.js selects it, search.js opens it over
// messages.open/messages.list through the real IPC bridge, transcript.js pins the newest. Measured there with
// performance.now() and requestAnimationFrame timestamps (one timebase): each chat-open paint (click -> the frame after the
// first frame that started after the load landed) and a programmatic scroll over the whole rendered window, every frame timestamp recorded. It
// writes the retained artifact test/fixtures/transcript/retained/<digest16>/bench-<platform>-<arch>.json: device, build, dataset,
// the per-open timings, the raw frame trace and its summary, and both proposed targets with `met`. A miss is recorded,
// not hidden; exit 0 either way, exit 1 only if the harness failed (the transcript did not load the newest window). Every
// wait is on the effect's own signal (the transcript's data-load, an animation frame), bounded; never a fixed sleep.
import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chatRef } from '../../dist/main/chats.js';
import { openDeviceStore } from '../../dist/main/device-store.js';
import { searchBoundary } from '../../dist/main/search-boundary.js';
import { createMessageSearch } from '../../dist/main/search.js';
import { capabilities, dispatchCapability, windowPreferences } from '../../dist/main/security.js';
import { fakeSecretStore, filesUnder } from '../fixtures/fake-secret-store.mjs';
import { benchDigest, comparison, dataset, medianRun, openPaintTarget, openRuns, percentile, reportName, repoRoot, retainedDir, round, schema, scrollFrames, scrollMetric,
  scrollRuns, scrollSummary, targets, ticket } from '../fixtures/transcript/bench-evidence.mjs';
import { makeDigestDir, writeEvidence } from '../evidence-dir.mjs';

const within = (promise, ms, name) => Promise.race([promise,
  new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms).unref())]);
const entrypoint = pathToFileURL(fileURLToPath(new URL('../../dist/renderer/index.html', import.meta.url))).href;
const preload = fileURLToPath(new URL('../../dist/preload/preload.cjs', import.meta.url));
const conversationId = 'bench-transcript', title = 'Bench chat';

/** mulberry32: a small deterministic PRNG, so the same seed always yields the same fixture. */
const prng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const words = ['meeting', 'lobby', 'sheet', 'copies', 'tonight', 'agenda', 'repairs', 'treasurer', 'building', 'thursday', 'notes', 'print', 'desk', 'list'];
/** One chat: one-word to several-line messages (so bubbles differ in height), `outgoingPercent` own. */
function generate({ seed, messages, outgoingPercent }, start = 1_800_000_000_000) {
  const rand = prng(seed);
  return Array.from({ length: messages }, (_, i) => ({ conversationId, id: `bench-${i}`, at: start + i * 1000, outgoing: rand() * 100 < outgoingPercent,
    text: Array.from({ length: 1 + Math.floor(rand() ** 2 * 40) }, () => words[Math.floor(rand() * words.length)]).join(' '), expiresAt: null }));
}

// Renderer side: the linked signal (MSGR-12.13-DESKTOP: with the onboarding route done, a controlled state like the linked
// signal: this bench serves no onboarding channel), the controlled row, then one open measured (click -> load landed -> two frames).
const setup = (ref) => `(() => { document.getElementById('onboarding').dataset.state = 'done'; document.getElementById('sync').hidden = false;
  const row = document.createElement('button'); row.className = 'chat-row'; row.type = 'button'; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', 'false');
  row.dataset.ref = ${JSON.stringify(ref)}; row.dataset.title = ${JSON.stringify(title)}; row.dataset.initials = 'BC';
  const a = document.createElement('span'); a.className = 'avatar'; a.textContent = 'BC'; const name = document.createElement('span'); name.className = 'chat-row-name'; name.textContent = ${JSON.stringify(title)};
  row.append(a, name); row.id = 'bench-row'; document.getElementById('chat-rows').append(row); return true; })()`;
// A requestAnimationFrame timestamp is when that frame STARTED, which can be before the load landed (a frame already
// under way, or delayed by the load's own work, runs its callbacks late). So frames are skipped until one STARTED after
// the load landed (f1: the frame that lays out and paints the loaded transcript); the paint is the frame after it (f2:
// f1's frame has been presented). Hence landed < f1 < f2 always; the frame count is bounded by the run's timeout.
const openOnce = `new Promise((resolve) => { const t = document.getElementById('transcript'), before = t.dataset.load ?? '';
  const done = new MutationObserver(() => { if ((t.dataset.load ?? '') === before) return; done.disconnect(); const landed = performance.now();
    const after = (f1) => { if (Math.round((f1 - t0) * 100) <= Math.round((landed - t0) * 100)) { requestAnimationFrame(after); return; }
      requestAnimationFrame((f2) => resolve({ t0, landed, f1, f2, state: t.dataset.state, count: [...t.children].filter((n) => n.className !== 'msg-separator').length,
        atNewest: t.scrollHeight - t.clientHeight - t.scrollTop <= 4 })); };
    requestAnimationFrame(after); });
  done.observe(t, { attributes: true, attributeFilter: ['data-load'] });
  const t0 = performance.now(); document.getElementById('bench-row').click(); })`;
const scrollRun = (frames) => `new Promise((resolve) => { const t = document.getElementById('transcript'), max = t.scrollHeight - t.clientHeight, trace = []; let i = 0;
  const step = (ts) => { trace.push(ts); if (i >= ${frames}) { resolve({ trace, max, client: t.clientHeight }); return; }
    const p = ++i / ${frames}; t.scrollTop = Math.round(max * Math.abs(1 - 2 * p)); requestAnimationFrame(step); };
  requestAnimationFrame(step); })`;

async function main() {
  await app.whenReady();
  const corpus = generate(dataset), now = corpus.at(-1).at + 1000;
  const generatorDigest = createHash('sha256').update(JSON.stringify(corpus)).digest('hex');
  const dir = await mkdtemp(join(os.tmpdir(), 'msgr-transcript-bench-')), secret = fakeSecretStore();
  let code = 1;
  try {
    const opened = await openDeviceStore(dir, secret.store);
    if (!opened.ok) throw new Error(`store did not open: ${opened.reason}`);
    const store = opened.store;
    const search = createMessageSearch({ store: () => store, linked: () => true, now: () => now });
    for (let i = 0; i < corpus.length; i += dataset.batch) await search.recordMessageHistory(corpus.slice(i, i + dataset.batch));
    const files = await filesUnder(dir), ref = chatRef(conversationId), rows = Object.freeze([{ ref, title }]);
    const handlers = searchBoundary(() => search, () => ({ rows: () => rows }), () => now);
    for (const channel of Object.keys(capabilities)) {
      ipcMain.handle(channel, (event, payload) => dispatchCapability(handlers, { senderUrl: event.senderFrame?.url ?? '', entrypoint, channel, payload }));
    }
    // The production preferences and preload; backgroundThrottling (not a security preference) keeps animation frames
    // running if the window ends up behind another one.
    const win = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: false, webPreferences: { ...windowPreferences(), preload, backgroundThrottling: false } });
    const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    await win.loadURL(entrypoint); await within(loaded, 20000, 'entrypoint did-finish-load');
    win.showInactive();
    const run = (code_, ms, name) => within(win.webContents.executeJavaScript(code_), ms, name);
    await run(setup(ref), 10000, 'controlled row');
    const opens = [];
    for (let i = 0; i < openRuns; i++) opens.push(await run(openOnce, 30000, `chat open ${i + 1}`));
    if (!opens.every((o) => o.state === 'loaded' && o.count === 200 && o.atNewest)) throw new Error(`the transcript did not load the newest window: ${JSON.stringify(opens.map((o) => [o.state, o.count, o.atNewest]))}`);
    // MSGR-11.106-DESKTOP: scrollRuns passes over the same window; the median pass by p95 frame time is reported.
    const passes = [];
    for (let i = 0; i < scrollRuns; i++) {
      const scrolled = await run(scrollRun(scrollFrames), 60000, `programmatic scroll ${i + 1}`);
      const trace = scrolled.trace.map((t) => round(t - scrolled.trace[0]));
      passes.push({ scrolled, trace, summary: scrollSummary(trace) });
    }
    const chosen = medianRun(passes.map((p) => p.summary)), { scrolled, trace, summary } = passes[chosen];
    const perOpen = opens.map((o) => ({ loadedMs: round(o.landed - o.t0), firstFrameMs: round(o.f1 - o.t0), paintMs: round(o.f2 - o.t0) }));
    const warm = perOpen.slice(1).map((o) => o.paintMs), p95 = round(percentile(warm, 95));
    let commit = 'unknown';
    try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fileURLToPath(repoRoot), encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }
    const cpus = os.cpus(), display = screen.getPrimaryDisplay();
    const report = { schema, ticket, platform: process.platform, arch: process.arch, startedAt: new Date().toISOString(),
      device: { platform: process.platform, arch: process.arch, osVersion: process.getSystemVersion(), osRelease: os.release(), cpuModel: cpus[0]?.model ?? 'unknown',
        cpus: cpus.length, memoryGiB: Math.round(os.totalmem() / 2 ** 30), displayHz: display.displayFrequency, scaleFactor: display.scaleFactor },
      build: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, commit, sourceDigest: await benchDigest(),
        secretStore: 'test fixture wrap (fake-secret-store.mjs), real AES-256-GCM records', window: { width: 1280, height: 800 } },
      dataset: { ...dataset, generatorDigest, rendered: opens[0].count, storeFiles: files.length, storeBytes: files.reduce((n, f) => n + f.bytes.length, 0) },
      open: { runs: openRuns, perOpen, firstPaintMs: perOpen[0].paintMs, warmP50Ms: round(percentile(warm, 50)), warmP95Ms: p95, warmMaxMs: round(Math.max(...warm)) },
      scroll: { scrollRangePx: scrolled.max, viewportPx: scrolled.client, ...summary, trace, reportedRun: chosen, runs: passes.map((p) => p.summary) },
      comparison: comparison({ ...summary, runs: passes.map((p) => p.summary) }),
      // MSGR-11.76-DESKTOP: the cold first open is judged beside the warm (cached-derive) p95; openPaint.met needs both.
      targets: { openPaint: openPaintTarget(perOpen),
        scrolling: { proposedFps: targets.fps, floorFps: targets.fpsFloor, metric: scrollMetric, measuredFps: summary.meanFps, met: summary.meanFps >= targets.fpsFloor } } };
    const evidenceDir = await makeDigestDir(retainedDir, report.build.sourceDigest); // <digest16>/ of the digest it records
    await writeEvidence(new URL(reportName(process.platform, process.arch), evidenceDir), JSON.stringify(report, null, 2) + '\n');
    store.close();
    process.stdout.write(`chat open (10,000 messages, ${report.dataset.rendered} rendered): first ${report.open.firstPaintMs} ms, warm p50 ${report.open.warmP50Ms} ms, p95 ${p95} ms`
      + ` -> warm ${report.targets.openPaint.warmMet ? 'met' : 'NOT met'}, cold ${report.targets.openPaint.coldMet ? 'met' : 'NOT met'} (proposed ${targets.openPaintMs} ms)\n`);
    process.stdout.write(`scroll: ${summary.frames} frames, mean ${summary.meanFps} fps, p95 frame ${summary.p95FrameMs} ms, ${summary.longFrames} long`
      + ` -> ${report.targets.scrolling.met ? 'met' : 'NOT met'} (proposed ${targets.fps} fps, display ${display.displayFrequency} Hz)\n`);
    process.stdout.write(`scroll p95 by pass: ${passes.map((p) => p.summary.p95FrameMs).join(' ')} ms (pass ${chosen + 1} reported)`
      + `; vs base ${report.comparison.baseScrollP95FrameMs} ms: ${report.comparison.deltaMs >= 0 ? '+' : ''}${report.comparison.deltaMs} ms`
      + ` (pass spread ${report.comparison.passSpreadMs} ms; base ${report.comparison.baseWithinPasses ? 'within' : 'OUTSIDE'} the passes)\n`);
    code = 0;
  } catch (error) {
    process.stderr.write(`transcript bench failed: ${error && error.message}\n`);
  } finally { await rm(dir, { recursive: true, force: true }); }
  app.exit(code);
}
// Not a top-level await: the entry module must finish evaluating so Electron can emit 'ready'.
main().catch((error) => { process.stderr.write(`transcript bench crashed: ${error && error.message}\n`); app.exit(1); });
