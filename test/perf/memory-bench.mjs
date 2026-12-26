// `npm run bench:memory` (MSGR-16.16-DESKTOP) runs `electron test/perf/memory-bench.mjs`: the "memory with three media-loaded columns" workload
// through the PRODUCTION paths. In the Electron main process it composes test/fixtures/attachments/harness.mjs (the production attachments /
// search / messages path over a REAL encrypted store with real libsignal peers) and delivers, through the production receive path, seeded text
// messages and seeded PNG attachments (fixtures/perf/seed.mjs) from three peers into three accepted chats; the production media decoder derives
// every thumbnail. Every registry channel is bound through dispatchCapability() (the harness handlers plus chat-layout-boundary.ts), the
// production entrypoint loads in a window wide enough for three columns with the production preferences and preload, and chats.setLayout
// {multi: true, refs: the three} (the production handler) is written BEFORE the load so multichat.js restores the columns on its own
// chats.layout read; the other two columns are activated by their chat rows (the product path), so each keeps its loaded transcript. Then it
// WAITS on signals (never a sleep): a transcript whose load landed and every thumbnail canvas painted (a measured size and a sampled non-zero
// alpha), three MEASURED column rects, and, once, the image viewer open (a trusted click, MSGR-14.11). app.getAppMetrics() (every process) is
// sampled sampling.samples times at the recorded interval in each of two states (thumbnails loaded; viewer open); each column is scrolled
// programmatically for its fps. An invalid media workload (a download or decrypt failure) writes the artifact with an INCOMPLETE per-target
// outcome and its distinct reason, never a memory result. Exit 0 once written (met or not), 1 only if the harness failed.
import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createChatLayout } from '../../dist/main/chat-layout.js';
import { chatLayoutBoundary } from '../../dist/main/chat-layout-boundary.js';
import { capabilities, dispatchCapability, windowPreferences } from '../../dist/main/security.js';
import { makeDigestDir, writeEvidence } from '../evidence-dir.mjs';
import { attachmentsFixture } from '../fixtures/attachments/harness.mjs';
import { alice, extraMemberAcis } from '../fixtures/messages/harness.mjs';
import { textDoc } from '../fixtures/messages/peers.mjs';
import { chunkSnapshot, vector } from '../fixtures/sync/phone.mjs';
import { bounds, classifyMedia, dataset, memoryDigest, memoryTarget, namedGaps, reportName, repoRoot, retainedDir, round, sampling, scrollFrames, scrollSummary, scrollTarget, schema,
  stateSummary, states, threeColumns, ticket, totalBytes, windowSize } from '../fixtures/perf/memory-evidence.mjs';
import { imageCorpus, prng } from '../fixtures/perf/seed.mjs';

const within = (promise, ms, name) => Promise.race([promise, new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms).unref())]);
const entrypoint = pathToFileURL(fileURLToPath(new URL('../../dist/renderer/index.html', import.meta.url))).href;
const preload = fileURLToPath(new URL('../../dist/preload/preload.cjs', import.meta.url));
const words = ['meeting', 'lobby', 'sheet', 'copies', 'tonight', 'agenda', 'repairs', 'treasurer', 'building', 'thursday', 'notes', 'print', 'desk', 'list'];
const extras = extraMemberAcis(2), titles = ['Alice Liddell', 'Ines Novak', 'Omar Haddad'];

/** Page side: every thumbnail canvas under `root` has a size and a sampled non-zero alpha (painted, not just present). */
const paintedIn = `((root) => { const list = [...root.querySelectorAll('canvas.msg-thumb')]; const painted = list.filter((c) => { if (!(c.width > 0 && c.height > 0)) return false;
  const d = c.getContext('2d')?.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data; return !!d && d[3] > 0; }); return { total: list.length, painted: painted.length }; })`;
/** Page side: resolves with the first truthy value of `expr`, re-checked on every animation frame (a canvas paint mutates no DOM). */
const waitFor = (expr) => `new Promise((resolve) => { const tick = () => { const v = (${expr}); if (v) resolve(v); else requestAnimationFrame(tick); }; tick(); })`;
const scrollRun = (selector, frames) => `new Promise((resolve) => { const t = document.querySelector(${JSON.stringify(selector)}), max = t.scrollHeight - t.clientHeight, trace = []; let i = 0;
  const step = (ts) => { trace.push(ts); if (i >= ${frames}) { resolve({ trace, max, client: t.clientHeight }); return; }
    const p = ++i / ${frames}; t.scrollTop = Math.round(max * Math.abs(1 - 2 * p)); requestAnimationFrame(step); };
  requestAnimationFrame(step); })`;

/** Delivers the chat's text messages and images, interleaved and strictly ascending in time, from one peer through the production receive path. */
async function deliverChat(a, device, images, seed, base) {
  const rand = prng(seed), docs = [], every = Math.floor(dataset.textMessagesPerChat / images.length);
  let at = base, sent = 0;
  for (let i = 0; i < dataset.textMessagesPerChat; i++) {
    docs.push(textDoc(at += 1000, Array.from({ length: 3 + Math.floor(rand() * 18) }, () => words[Math.floor(rand() * words.length)]).join(' ')));
    if ((i + 1) % every === 0 && sent < images.length) docs.push(a.peerUpload(images[sent], { timestamp: at += 1000, fileName: `p${++sent}.png`, contentType: 'image/png' }));
  }
  const frames = [];
  for (const doc of docs) frames.push(await a.f.frame(device, doc));
  await a.f.deliver(frames); await a.settled('downloaded and thumbnailed');
}

/** The window phases: load, restore, activate and paint three columns, sample app metrics in both states, scroll each column, open the viewer once. */
async function measure(a, refs) {
  const layout = createChatLayout({ store: () => a.h.store(), linked: () => true, rows: () => a.h.chats.rows().map((r) => r.ref) });
  const handlers = Object.freeze({ ...a.handlers, ...chatLayoutBoundary(() => layout) });
  for (const channel of Object.keys(capabilities)) ipcMain.handle(channel, (event, payload) => dispatchCapability(handlers, { senderUrl: event.senderFrame?.url ?? '', entrypoint, channel, payload }));
  await dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel: 'chats.setLayout', payload: { multi: true, activeIndex: 0, refs: refs.join(' ') } });
  const win = new BrowserWindow({ ...windowSize, useContentSize: true, show: false, webPreferences: { ...windowPreferences(), preload, backgroundThrottling: false } });
  const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  await win.loadURL(entrypoint); await within(loaded, bounds.windowMs, 'entrypoint did-finish-load');
  win.showInactive();
  const wc = win.webContents, run = (src, ms, name) => within(wc.executeJavaScript(src), ms, name);
  await run("(() => { document.getElementById('onboarding').dataset.state = 'done'; document.getElementById('sync').hidden = false; return true; })()", 10_000, 'linked signal');
  const state = await run(waitFor("document.getElementById('columns').dataset.state"), bounds.stepMs, 'the columns restore settled');
  if (state !== 'restored') throw new Error(`the layout did not restore (${state})`);
  // Activate each column through its chat row (a product path): its transcript loads, the previous one is kept in its preview column.
  for (const [i, title] of titles.entries()) {
    if (i > 0) await run(`document.querySelector('#chat-rows [data-ref="${refs[i]}"]').click()`, 5_000, `column ${i + 1} row click`);
    await run(waitFor(`document.getElementById('conversation-name').textContent === ${JSON.stringify(title)} && document.getElementById('transcript').dataset.state === 'loaded'
      && ${paintedIn}(document.getElementById('transcript')).painted === ${dataset.imagesPerColumn}`), bounds.stepMs, `column ${i + 1} (${title}) loaded and painted`);
  }
  const shown = await run(`(() => [...document.getElementById('columns').children].filter((c) => c.dataset.ref !== undefined).map((c) => { const r = c.getBoundingClientRect(),
    log = c.querySelector('#transcript, .transcript'), p = ${paintedIn}(log); return { ref: c.dataset.ref, x: r.x, y: r.y, width: r.width, height: r.height, thumbs: p.total, painted: p.painted }; }))()`, 10_000, 'column rects');
  const columns = threeColumns(shown);
  if (!columns.valid || shown.some((c) => c.painted !== dataset.imagesPerColumn)) throw new Error(`the three columns are not measured and painted: ${JSON.stringify([columns, shown.map((c) => [c.thumbs, c.painted])])}`);

  const t0 = performance.now(), samples = { thumbnails: [], viewer: [] };
  const sample = async (name) => {
    for (let i = 0; i < sampling.samples; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, sampling.intervalMs)); // the sampling cadence, recorded as the trace's own timestamps
      samples[name].push({ atMs: round(performance.now() - t0), processes: app.getAppMetrics().map((m) => ({ type: m.type, workingSetKB: m.memory.workingSetSize,
        peakWorkingSetKB: m.memory.peakWorkingSetSize, privateKB: typeof m.memory.privateBytes === 'number' ? m.memory.privateBytes : null })) });
    }
  };
  await sample('thumbnails');
  const scroll = [];
  for (const [i, c] of shown.entries()) {
    const r = await run(scrollRun(`#columns > [data-ref="${c.ref}"] ${i === shown.length - 1 ? '#transcript' : '.transcript'}`, scrollFrames), bounds.stepMs, `scroll column ${i + 1}`);
    const trace = r.trace.map((t) => round(t - r.trace[0]));
    scroll.push({ column: i + 1, scrollRangePx: r.max, viewportPx: r.client, trace, summary: scrollSummary(trace) });
  }
  // The image viewer, opened ONCE by a trusted click on a painted thumbnail of the active column (MSGR-14.11).
  const at = JSON.parse(await run(`(() => { const c = document.querySelector('#transcript canvas.msg-thumb'); c.scrollIntoView({ block: 'center' }); const b = c.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }); })()`, 5_000, 'thumbnail position'));
  wc.focus(); wc.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 }); wc.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  const viewer = await run(waitFor("(() => { const d = document.getElementById('viewer'), c = document.getElementById('viewer-canvas'); return !d.hidden && !c.hidden && c.width > 0 && c.height > 0 ? { width: c.width, height: c.height } : null; })()"),
    bounds.stepMs, 'the image viewer open');
  await sample('viewer');
  return { shown, columns, samples, scroll, viewer };
}

async function main() {
  await app.whenReady();
  const a = await attachmentsFixture({ extraMembers: 2 }), images = imageCorpus(dataset.seed, dataset.columns * dataset.imagesPerColumn);
  let code = 1;
  try {
    const peers = [a.f.device(alice, 1), ...extras.map((aci) => a.f.device(aci, 1))];
    // Two more accepted direct chats, applied as a NEWER phone snapshot over the production initial-sync path (keyed merge by conversation id).
    const direct = (aci, id, title) => ({ id, kind: 'direct', recipientAci: aci, title, timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' });
    const contact = (aci, username) => ({ aci, numberHashes: [], username });
    const more = { v: 1, contacts: [contact(extras[0], 'ines.01'), contact(extras[1], 'omar.02')], groups: [], settings: a.h.store().get('profile', 'linked-state').settings, conversations: [direct(extras[0], 'perf-mem-1', titles[1]), direct(extras[1], 'perf-mem-2', titles[2])] };
    await a.h.deliver(await a.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(more), 'utf8'), { timestamp: vector.timestamp + 5 })));
    for (const title of titles) if (!a.h.chats.rows().some((r) => r.title === title)) throw new Error(`the chat ${title} is not listed`);
    const base = a.h.clock.now - 3_600_000;
    // One published prekey upload; each peer's first (PreKeySignalMessage) session consumes ITS OWN one-time prekey (the pool's i-th), never a shared one.
    const upload = await a.h.publishPrekeys(), me = { aci: a.h.ctx.aci, deviceId: a.h.ctx.deviceId };
    for (const [i, device] of peers.entries()) {
      await device.installFromUpload(me, { ...upload, oneTimePreKeys: upload.oneTimePreKeys.slice(i) }, a.h.ctx.registrationId);
      await deliverChat(a, device, images.slice(i * dataset.imagesPerColumn, (i + 1) * dataset.imagesPerColumn), dataset.seed + i, base + i * 100); }
    // The media workload's own validity: every delivered image must be downloaded, decrypted AND have a ready thumbnail.
    const refs = [], mediaWords = [], perChat = [];
    for (const title of titles) {
      refs.push(await a.f.ref(title));
      const rows = await a.transcript(title);
      perChat.push(`${title}: ${rows.length} rows, ${rows.filter((r) => r.fileLabel).length} files`);
      for (const row of rows.filter((r) => r.fileLabel)) {
        mediaWords.push(row.attachmentState === 'ready' ? (await a.call('attachments.thumbnail', { messageRef: row.messageRef })).state : row.attachmentState);
      }
    }
    const media = classifyMedia(mediaWords);
    if (media.valid && mediaWords.length !== dataset.columns * dataset.imagesPerColumn) throw new Error(`delivered ${mediaWords.length} images, not ${dataset.columns * dataset.imagesPerColumn} (${perChat.join('; ')})`);
    const measured = media.valid ? await measure(a, refs) : { shown: [], columns: { valid: false, reason: 'not-measured' }, samples: { thumbnails: [], viewer: [] }, scroll: [], viewer: null };
    const { shown, columns, samples, scroll, viewer } = measured;

    const summaries = Object.fromEntries(states.filter((s) => samples[s].length > 0).map((s) => [s, stateSummary(samples[s])]));
    const all = states.flatMap((s) => samples[s].map((x, index) => ({ state: s, index, bytes: totalBytes(x), x }))).sort((p, q) => q.bytes - p.bytes);
    const byType = {}; for (const p of all[0]?.x.processes ?? []) byType[p.type] = (byType[p.type] ?? 0) + p.workingSetKB * 1024;
    let commit = 'unknown';
    try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fileURLToPath(repoRoot), encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }
    let distro = '';
    try { if (process.platform === 'linux') distro = /^ID=(.*)$/m.exec(readFileSync('/etc/os-release', 'utf8'))?.[1]?.replace(/"/g, '') ?? ''; } catch { /* no os-release */ }
    const cpus = os.cpus(), display = screen.getPrimaryDisplay();
    const report = { schema, ticket, platform: process.platform, arch: process.arch, startedAt: new Date().toISOString(),
      device: { platform: process.platform, arch: process.arch, osVersion: process.getSystemVersion(), osRelease: os.release(), distro, cpuModel: cpus[0]?.model ?? 'unknown', cpus: cpus.length,
        memoryGiB: Math.round(os.totalmem() / 2 ** 30), displayHz: display.displayFrequency, scaleFactor: display.scaleFactor },
      build: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, commit, sourceDigest: await memoryDigest(),
        secretStore: 'test fixture wrap (fake-secret-store.mjs), real AES-256-GCM records', window: windowSize },
      dataset: { ...dataset, imagesDigest: createHash('sha256').update(Buffer.concat(images)).digest('hex'), titles: titles.length },
      workload: { columns: shown.map((c, i) => ({ column: i + 1, x: c.x, y: c.y, width: c.width, height: c.height, thumbnails: c.thumbs, painted: c.painted })), columnCheck: columns,
        media: { states: mediaWords, ...media }, viewer, sampling },
      samples, summaries, peak: all[0] ? { state: all[0].state, sample: all[0].index, bytes: all[0].bytes, byType } : null, scroll: { columns: scroll, ...scrollTarget(scroll) },
      target: memoryTarget({ media, columns, summaries }), namedGaps };
    await writeEvidence(new URL(reportName(process.platform, process.arch), await makeDigestDir(retainedDir, report.build.sourceDigest)), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`memory (3 media-loaded columns, viewer open): ${report.target.outcome === 'measured' ? `peak ${report.target.peakMiB} MiB (${report.target.peakBytes} bytes) -> ${report.target.met ? 'met' : 'NOT met'}`
      : `INCOMPLETE (${report.target.reason})`} (proposed < ${report.target.proposedBytes} bytes)\n`);
    process.stdout.write(`scroll per column: ${scroll.map((c) => `${c.summary.meanFps} fps`).join(', ') || 'not measured'} -> ${report.scroll.met ? 'met' : 'NOT met'} (floor ${report.scroll.floorFps})\n`);
    code = 0;
  } catch (error) {
    process.stderr.write(`memory bench failed: ${error && error.message}\n`);
  } finally {
    for (const w of BrowserWindow.getAllWindows()) w.destroy();
    await a.cleanup().catch(() => undefined);
  }
  app.exit(code);
}
// Not a top-level await: the entry module must finish evaluating so Electron can emit 'ready'.
main().catch((error) => { process.stderr.write(`memory bench crashed: ${error && error.message}\n`); app.exit(1); });
