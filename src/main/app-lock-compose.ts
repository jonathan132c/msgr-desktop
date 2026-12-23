import { randomBytes } from 'node:crypto';
import { release as osRelease } from 'node:os';
import { bindLockShortcut, createAppLock, type AppLock, type ShortcutWindow } from './app-lock.js';
import { appLockBoundary } from './app-lock-boundary.js';
import { createAppLockState, type AppLockState } from './app-lock-state.js';
import type { ChatsStore } from './chats.js';
import { baselineMatrix, certifiedRecords, unlockDecision, unlockPathDecision, type CapabilityReport, type HostIdentity, type ReauthMethod } from './protection-capability.js';
import { electronReauth, type SystemPreferencesLike } from './reauth-native.js';
import { hostIdentity, type ViewOnceHostInput } from './view-once-compose.js';

export { bindWorkspaceShortcuts } from './shortcut-keys.js'; // MSGR-13.9-DESKTOP: re-exported so main.ts's one app-lock import carries it (size gate)

/**
 * The ONE composition of the app lock (MSGR-16.2-DESKTOP), kept out of main.ts (size gate). No electron import: main.ts hands it the OS.
 *   - decision: the MSGR-12.2 policy over the report, THIS host's identity and the certification records. In production the report is
 *     baselineMatrix() (nothing executed) and the records are certifiedRecords() (EMPTY, owned by MSGR-16.14-DESKTOP), so the lock never ARMS
 *     (no unlock could be allowed) until attended certification exists. Tests inject all three (`report` / `identity` / `records`), never main.ts.
 *   - signal: the renderers' no-payload `app-lock:changed`: main runs ONE of two FIXED literals in each live page (webContents.executeJavaScript:
 *     it sets the html data-app-lock word and dispatches a bare DOM event, no data in, none out). The preloads gain no listener, route or port
 *     (their `no ipcRenderer.on` pins hold); a destroyed or failing window changes nothing.
 *   - OS: Electron's powerMonitor idle time (polled every idlePollFor(N) = min(15 s, N x 3 s) on an unref'd interval), its lock-screen / suspend events (the lock engages
 *     fail closed), and systemPreferences.promptTouchID through reauth-native.ts. The macOS password, Windows Hello and Linux have no Electron 45
 *     prompt, so they answer `unavailable` there (a named gap, as reauth-native.ts says).
 */
export const lockedScript = "document.documentElement.dataset.appLock='locked';document.dispatchEvent(new Event('app-lock:changed'))";
export const unlockedScript = "document.documentElement.dataset.appLock='unlocked';document.dispatchEvent(new Event('app-lock:changed'))";
export interface LockPage { webContents: { executeJavaScript(code: string): Promise<unknown> } }
export interface PowerSource { getSystemIdleTime(): number; on(event: 'lock-screen' | 'suspend', listener: () => void): unknown }
export interface AppLockDeps {
  store(): ChatsStore | null;
  /** Whether a linked computer with an open store exists now (the lock covers nothing before that; only the launch lock ignores it). */
  content(): boolean;
  /** Synchronous protection of every live feature (main.ts: protectVoice). */
  protect(): void;
  /** Every window that may hold content (main.ts: the workspace window and the call window; null when closed). */
  windows(): readonly (LockPage | null | undefined)[];
  systemPreferences: SystemPreferencesLike;
  app: { version: string; electron?: string };
  platform?: string;
  host?: ViewOnceHostInput;
  now?(): number;
  monotonic?(): number;
  idleSeconds?(): number;
  /** Tests only: the repeating timer (production: an unref'd setInterval). */
  timer?(fn: () => void, ms: number): () => void;
  nonce?(): string;
  /** Tests only: the report, host identity and certification records the production decision runs over (production: baseline, this host, none). */
  report?: CapabilityReport;
  identity?: HostIdentity;
  records?: readonly string[];
}
export interface AppLockComposition {
  boundary: ReturnType<typeof appLockBoundary>;
  lock: AppLock;
  state: AppLockState;
  method: ReauthMethod;
  gate: AppLock['gate'];
  locked(): boolean;
  subscribe: AppLock['subscribe'];
  /** The store was wiped: a held lock is released (main.ts closeStore). */
  wiped: AppLock['wiped'];
  /** Binds Cmd/Ctrl+L on a window's webContents. */
  bindWindow(win: ShortcutWindow | null | undefined): void;
  /** Starts the idle poll and the launch lock; `power` adds the OS lock-screen / suspend triggers. */
  start(power?: Pick<PowerSource, 'on'>): void;
  settled(): Promise<void>;
}

export function composeAppLock(deps: AppLockDeps): AppLockComposition {
  const platform = deps.platform ?? process.platform;
  const host = deps.host ?? { platform: process.platform, release: osRelease(), arch: process.arch, env: process.env };
  const identity = deps.identity ?? hostIdentity(host, deps.app.version, deps.app.electron ?? process.versions.electron ?? 'unknown', '0'.repeat(64));
  const report = deps.report ?? baselineMatrix(identity.build, identity.probe);
  const records = deps.records ?? certifiedRecords();
  const method: ReauthMethod = platform === 'darwin' ? 'touch-id' : platform === 'win32' ? 'windows-hello' : 'linux';
  const now = deps.now ?? Date.now;
  const state = createAppLockState({ store: deps.store });
  const reauth = electronReauth({ systemPreferences: deps.systemPreferences, platform, now });
  const lock = createAppLock({
    state, reauth, method,
    decide: { path: () => unlockPathDecision(report, identity, method, records), unlock: (result, nonce, at) => unlockDecision(report, identity, result, nonce, at, records) },
    clock: { now, monotonic: deps.monotonic ?? (() => performance.now()) },
    idleSeconds: deps.idleSeconds ?? (() => 0),
    timer: deps.timer ?? ((fn, ms) => { const t = setInterval(fn, ms); t.unref(); return () => clearInterval(t); }),
    nonce: deps.nonce ?? (() => randomBytes(18).toString('base64url')),
    protect: deps.protect, content: deps.content,
    signal: (locked) => {
      const script = locked ? lockedScript : unlockedScript;
      for (const page of deps.windows()) { try { void page?.webContents.executeJavaScript(script).catch(() => undefined); } catch { /* a destroyed window has nothing to cover */ } }
    },
  });
  return Object.freeze({
    boundary: appLockBoundary(() => lock, () => method), lock, state, method,
    gate: lock.gate, locked: lock.locked, subscribe: lock.subscribe,
    bindWindow: (win: ShortcutWindow | null | undefined) => bindLockShortcut(win, lock, platform),
    start: (power?: Pick<PowerSource, 'on'>) => {
      lock.start();
      try { power?.on('lock-screen', () => { lock.lockNow('system'); }); power?.on('suspend', () => { lock.lockNow('system'); }); } catch { /* a monitor that cannot listen adds no trigger */ }
    },
    wiped: lock.wiped,
    settled: async () => { await lock.settled(); await state.settled(); },
  });
}
