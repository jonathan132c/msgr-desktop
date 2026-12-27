// MSGR-16.16-DESKTOP: the CHILD of `npm run bench:startup` (test/perf/startup-launcher.mjs), run as
// `electron test/perf/startup.mjs <store dir> <result file> <expected rows>` in a fresh throwaway profile (user-data.mjs, imported first, as the
// launch probe does). It boots the PRODUCTION main process (dist/main/main.js: production whenReady, window, preload, entrypoint) and, at
// browser-window-created, rebinds serveCapabilities() with the production chats / sync / onboarding / link boundaries composed over the
// seeded, linked, synced store (the onboarding-relaunch.mjs pattern; main.ts composeLink needs a configured server and a phone-linked
// identity, a named gap). In the renderer it waits on the page's own signal, never a sleep: a MutationObserver on #chat-rows until the
// fixture's rows are listed, then requestAnimationFrame until a frame in which the first row has a MEASURED rect (height > 0, inside the
// viewport) and the onboarding route is hidden. Once main receives that frame's reply it prints CHAT-LIST-VISIBLE, which the launcher (a node PARENT, so launch time is
// observed from outside this process) times from spawn (the reply hop is a named gap, startup-evidence.mjs). It also records its own marks (marks.frameMs is the frame itself). Exit 0 once the result is written, 1 if this harness failed.
import { probeProfile } from '../probe/user-data.mjs';
import { app, BrowserWindow, screen } from 'electron';
import { readFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { linkFlow, serveCapabilities, updater } from '../../dist/main/main.js';
import { createChats } from '../../dist/main/chats.js';
import { chatsBoundary } from '../../dist/main/chats-boundary.js';
import { openDeviceStore } from '../../dist/main/device-store.js';
import { readLinkedDevice } from '../../dist/main/identity-adapter.js';
import { linkBoundary } from '../../dist/main/link-boundary.js';
import { linkNative } from '../../dist/main/link-native.js';
import { nativeBoundary } from '../../dist/main/native-boundary.js';
import { createOnboarding } from '../../dist/main/onboarding.js';
import { onboardingBoundary } from '../../dist/main/onboarding-boundary.js';
import { createInitialSync } from '../../dist/main/sync.js';
import { syncBoundary } from '../../dist/main/sync-boundary.js';
import { syncSessions } from '../../dist/main/sync-ports.js';
import { updateBoundary } from '../../dist/main/update-boundary.js';
import { bounds, chatListVisible } from '../fixtures/perf/startup-evidence.mjs';
import { perfSecretStore } from '../fixtures/perf/secret-store.mjs'; // MSGR-11.294-DESKTOP: not seed.mjs, whose imports would load the sync / provisioning harness inside the timed window

const [storeDir, out, expectedArg] = process.argv.slice(-3), expectedRows = Number(expectedArg);
const origin = performance.timeOrigin, since = () => Math.round((performance.timeOrigin + performance.now() - origin) * 100) / 100;
const within = (promise, ms, name) => Promise.race([promise, new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms).unref())]);
// The store opens while Electron boots (fs and crypto only), so it is ready by the time the window exists.
const opening = openDeviceStore(storeDir, perfSecretStore());
const marks = { appReadyMs: null, windowCreatedMs: null, boundMs: null, didFinishLoadMs: null, firstContentfulPaintMs: null, rowsListedMs: null, frameMs: null, visibleMs: null };
// The window's own signals are subscribed in the same turn it is created, so none can fire before its listener exists.
const created = new Promise((resolve) => app.once('browser-window-created', (_event, win) => {
  marks.windowCreatedMs = since();
  // Harness only: keep animation frames running if the OS occludes the window (the bench opens windows back to back), so a stalled frame is never an
  // occlusion artifact; a window the user can see is unaffected. The parent's launch bound, not this child's, decides a hung launch (`timeout`).
  win.webContents.setBackgroundThrottling(false);
  win.webContents.once('did-finish-load', () => { marks.didFinishLoadMs = since(); });
  resolve({ win, domReady: new Promise((ready) => win.webContents.once('dom-ready', ready)) });
}));
void app.whenReady().then(() => { marks.appReadyMs = since(); });

// Renderer side: resolves with the first measured frame in which the listed rows have a measured rect and onboarding is hidden.
const visibleFrame = (expected) => `new Promise((resolve) => {
  const rowsEl = document.getElementById('chat-rows'); let listedAt = null;
  const state = () => {
    const rows = rowsEl ? rowsEl.querySelectorAll('.chat-row').length : 0, first = rowsEl?.querySelector('.chat-row'), ob = document.getElementById('onboarding');
    const r = first ? first.getBoundingClientRect() : null, c = first ? getComputedStyle(first) : null, list = rowsEl ? getComputedStyle(rowsEl) : null;
    return { rows, rect: r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null,
      computed: { display: list ? list.display : 'none', visibility: c ? c.visibility : 'hidden', onboardingHidden: !ob || getComputedStyle(ob).display === 'none' || ob.getBoundingClientRect().height === 0 },
      viewport: { width: window.innerWidth, height: window.innerHeight } };
  };
  const ready = (s) => s.rows >= ${expected} && s.rect !== null && s.rect.width > 0 && s.rect.height > 0 && s.rect.top >= 0 && s.rect.top + s.rect.height <= s.viewport.height && s.computed.onboardingHidden;
  const frame = () => requestAnimationFrame(() => { const s = state(); if (ready(s)) resolve({ ...s, listedAt, frameAt: performance.timeOrigin + performance.now() }); else frame(); });
  const check = () => { const s = state(); if (listedAt === null && s.rows >= ${expected}) { listedAt = performance.timeOrigin + performance.now(); frame(); } };
  if (rowsEl) new MutationObserver(check).observe(rowsEl, { childList: true, subtree: true });
  check();
})`;

async function launched() {
  const result = { pid: process.pid, marks, error: null };
  const opened = await within(opening, bounds.rendererMs, 'seeded store opened');
  if (!opened.ok) { result.error = `store: ${opened.reason}`; return result; }
  const store = opened.store;
  try {
    const { win, domReady } = await within(created, bounds.rendererMs, 'production window created');
    const wc = win.webContents;
    const context = () => readLinkedDevice(store, linkNative);
    const sync = createInitialSync({ context, store: () => store, sessions: syncSessions, fetchBundle: async () => null, enqueue: async () => undefined, received: () => [], now: Date.now, timer: () => () => undefined });
    const client = { reserve: async () => ({ kind: 'offline' }), confirm: async () => 'offline' };
    const onboarding = createOnboarding({ store: () => store, linked: () => context().state === 'ready-for-initial-sync', usernames: () => client, now: Date.now });
    const chats = createChats({ store: () => store, linked: () => context().state === 'ready-for-initial-sync', drafts: () => [], now: Date.now });
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow), ...syncBoundary(() => sync), ...onboardingBoundary(() => onboarding), ...chatsBoundary(() => chats, Date.now) });
    marks.boundMs = since();
    await within(domReady, bounds.rendererMs, 'entrypoint dom-ready');
    const shown = await within(wc.executeJavaScript(visibleFrame(expectedRows)), bounds.rendererMs, 'the chat list visible in a measured frame');
    // MSGR-11.294-DESKTOP nit 3 (declined in part): the line leaves only after the renderer-to-main reply hop, which the parent's spawn-to-line time includes. Any renderer signal
    // (console-message, IPC, a title change) costs the same hop, and subtracting it would mix the renderer's clock into a figure observed from outside the process; marks.frameMs records its in-child part.
    marks.visibleMs = since(); process.stdout.write('CHAT-LIST-VISIBLE\n');
    marks.rowsListedMs = Math.round((shown.listedAt - origin) * 100) / 100;
    const frameMs = marks.frameMs = Math.round((shown.frameAt - origin) * 100) / 100;
    const paint = await within(wc.executeJavaScript(`(() => { const p = performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint'); return p ? performance.timeOrigin + p.startTime : null; })()`), 10_000, 'first contentful paint entry');
    marks.firstContentfulPaintMs = paint === null ? null : Math.round((paint - origin) * 100) / 100;
    const verdict = chatListVisible(shown.rect, shown.computed, shown.rows, { expectedRows, viewport: shown.viewport });
    const display = screen.getPrimaryDisplay();
    let distro = '';
    try { distro = /^ID=(.*)$/m.exec(readFileSync('/etc/os-release', 'utf8'))?.[1]?.replace(/"/g, '') ?? ''; } catch { /* not linux */ }
    Object.assign(result, { rows: shown.rows, rect: shown.rect, computed: shown.computed, viewport: shown.viewport, visible: verdict, frameMs,
      versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
      device: { osVersion: process.getSystemVersion(), distro, displayHz: display.displayFrequency, scaleFactor: display.scaleFactor } });
    if (!verdict.visible) result.error = `not visible: ${verdict.reason}`;
  } finally { store.close(); }
  return result;
}

async function main() {
  let result, code = 0;
  try { result = await launched(); if (result.error) code = 1; } catch (error) { result = { pid: process.pid, marks, error: String(error?.message ?? error) }; code = 1; }
  await writeFile(out, JSON.stringify(result));
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  await rm(probeProfile, { recursive: true, force: true }).catch(() => undefined);
  app.exit(code);
}
// Not a top-level await: the entry module must finish evaluating so Electron can emit 'ready'.
main().catch(() => app.exit(1));
