// MSGR-12.13-DESKTOP AC5: the RELAUNCH half of the onboarding probe, a separate Electron process the probe (onboarding.mjs)
// spawns as `electron test/probe/onboarding-relaunch.mjs <store dir> <result file>` after it finished onboarding and closed
// the store. It boots the production main process and window in a fresh throwaway profile (user-data.mjs, imported first),
// reopens the store directory from disk through the REAL OS secret store, serves the production sync and onboarding
// boundaries over it (the services composed fresh, as at launch; the username client is a spy that must stay unused), loads
// the production entrypoint, waits on the window's own signal for its route, and writes what it measured. Exit 0 once the
// result is written, 1 if the harness itself failed; every wait bounded and named.
import { probeProfile } from './user-data.mjs';
import { app, BrowserWindow, safeStorage } from 'electron';
import { rm, writeFile } from 'node:fs/promises';
import { linkFlow, serveCapabilities, updater } from '../../dist/main/main.js';
import { openDeviceStore } from '../../dist/main/device-store.js';
import { readLinkedDevice } from '../../dist/main/identity-adapter.js';
import { linkBoundary } from '../../dist/main/link-boundary.js';
import { linkNative } from '../../dist/main/link-native.js';
import { nativeBoundary } from '../../dist/main/native-boundary.js';
import { createOnboarding, onboardingNamespace, onboardingRecordId } from '../../dist/main/onboarding.js';
import { onboardingBoundary } from '../../dist/main/onboarding-boundary.js';
import { electronSecretStore } from '../../dist/main/secret-store.js';
import { createInitialSync } from '../../dist/main/sync.js';
import { syncBoundary } from '../../dist/main/sync-boundary.js';
import { syncSessions } from '../../dist/main/sync-ports.js';
import { updateBoundary } from '../../dist/main/update-boundary.js';
import { observedOnboarding, windowDriver } from './onboarding-window.mjs';

const [storeDir, out] = process.argv.slice(-2);
const created = new Promise((resolve) => app.once('browser-window-created', (_event, win) => resolve(win)));
const within = (promise, ms, name) => Promise.race([promise,
  new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`timed out waiting for: ${name}`)), ms).unref())]);

async function relaunched() {
  const result = { pid: process.pid, opened: false, synced: '', measured: null, answers: [], calls: [], recordUsername: null, error: null };
  const win = await within(created, 20000, 'relaunch: production window created');
  const wc = win.webContents;
  if (wc.isLoading() || wc.getURL() === '') await within(new Promise((r) => wc.once('did-finish-load', r)), 20000, 'relaunch: entrypoint loaded');
  const opened = await within(openDeviceStore(storeDir, electronSecretStore(safeStorage)), 20000, 'relaunch: store reopened');
  if (!opened.ok) { result.error = `store: ${opened.reason}`; return result; }
  const store = opened.store;
  try {
    result.opened = true;
    const context = () => readLinkedDevice(store, linkNative);
    // The initial sync composed fresh, as main.ts does at launch, with no network: its status reads the applied state from disk.
    const sync = createInitialSync({ context, store: () => store, sessions: syncSessions, fetchBundle: async () => null,
      enqueue: async () => undefined, received: () => [], now: Date.now, timer: () => () => undefined });
    const client = { reserve: async () => { result.calls.push('reserve'); return { kind: 'offline' }; },
      confirm: async () => { result.calls.push('confirm'); return 'offline'; } };
    const onboarding = observedOnboarding(createOnboarding({ store: () => store, linked: () => context().state === 'ready-for-initial-sync',
      usernames: () => client, now: Date.now }), result.answers);
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow), ...syncBoundary(() => sync), ...onboardingBoundary(() => onboarding) });
    const ui = windowDriver(wc, within);
    await ui.reload('relaunch: entrypoint loaded over the reopened store');
    result.synced = sync.status().state;
    result.measured = await ui.until("s.synced && s.route !== '' && s.route !== 'undecided' && (s.view === 'workspace' || s.view === 'onboarding')", 'relaunch: routed');
    result.recordUsername = store.get(onboardingNamespace, onboardingRecordId)?.username ?? null;
  } finally { store.close(); }
  return result;
}

async function main() {
  let result, code = 0;
  try { result = await relaunched(); } catch (error) { result = { pid: process.pid, error: String(error?.message ?? error) }; code = 1; }
  await writeFile(out, JSON.stringify(result));
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  await rm(probeProfile, { recursive: true, force: true }).catch(() => undefined);
  app.exit(code);
}
// Not a top-level await: the entry module must finish evaluating so Electron can emit 'ready'.
main().catch(() => app.exit(1));
