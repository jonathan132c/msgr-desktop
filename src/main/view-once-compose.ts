import { release as osRelease } from 'node:os';
import type { Attachments } from './attachments.js';
import type { DeviceStore } from './device-store.js';
import type { MediaDecoder } from './media-decoder.js';
import type { MediaProtection } from './media-protection.js';
import { baselineMatrix, certifiedRecords, protectedDisplayDecision, type CapabilityReport, type Compositor, type HostIdentity, type Os } from './protection-capability.js';
import { viewOnceBoundary } from './view-once-boundary.js';
import { createViewOnce, type ViewOnce } from './view-once.js';

/**
 * The ONE composition of the protected view-once viewer (MSGR-14.14-DESKTOP), kept out of main.ts (size gate). Pure over injected
 * ports (no electron import; main.ts hands it the window and the version).
 *   - decision: the MSGR-12.2 policy, protectedDisplayDecision() over the report, THIS host's identity and the certification
 *     records, requiring BOTH `screenshot-exclusion` and `view-once-window`. In production the report is baselineMatrix() (every
 *     row unknown, or unsupported where Electron 45 has no OS API, nothing executed) and the records are certifiedRecords() (EMPTY,
 *     owned by MSGR-16.14-DESKTOP), so every ask is `refused` until attended certification exists. Tests inject all three; no
 *     mocked flag or test record reaches this default.
 *   - signal: the renderer's no-payload `view-once:clear`: main runs the FIXED literal `clearScript` in the page (webContents.executeJavaScript:
 *     a bare DOM event on the document, no data in, none out). The workspace preload gains no listener, route or port (its pins hold: no
 *     ipcRenderer.on); it carries nothing and grants nothing, and a destroyed or failing window changes nothing.
 * main.ts calls protect() from protectVoice() (hide, minimize, lock, explicit unlink, revocation and idle expiry all run it, before
 * any network or store cleanup is awaited) and awaits settled() in closeStore.
 */
/** The ONE script main ever runs in the page for this feature: a constant, never built from data. view-once.js closes and zeroes its picture on the event. */
export const clearScript = "document.dispatchEvent(new Event('view-once:clear'))";
export interface ViewOnceHostInput { platform: string; release: string; arch: string; env: Readonly<Record<string, string | undefined>> }
/** This host as protection-capability.ts identifies one; a platform it does not list is a `linux` identity with no known distribution. */
export function hostIdentity(input: ViewOnceHostInput, app: string, electron: string, probeDigest: string): HostIdentity {
  const os: Os = input.platform === 'darwin' || input.platform === 'win32' ? input.platform : 'linux';
  const session = (input.env.XDG_SESSION_TYPE ?? '').toLowerCase();
  const compositor: Compositor = os === 'darwin' ? 'quartz' : os === 'win32' ? 'dwm' : session === 'x11' || session === 'wayland' ? session : 'unknown';
  // Darwin's kernel major minus 9 is the macOS major (Darwin 22 = macOS 13); every other release string is the OS's own.
  const [major = 0, ...rest] = input.release.split('.').map((p) => Number.parseInt(p, 10) || 0);
  const osVersion = os === 'darwin' ? [major - 9, ...rest].join('.') : input.release || 'unknown';
  return { os, osVersion, distro: '', arch: input.arch, compositor, build: { app, electron }, probe: { id: 'view-once-compose', schema: 'msgr-view-once-probe/0', sourceDigest: probeDigest } };
}
export interface ViewOnceDeps {
  store(): Pick<DeviceStore, 'get' | 'put' | 'ids' | 'getAttachment'> | null;
  live(messageRef: string): boolean;
  protection(): Pick<MediaProtection, 'revealAllowed'>;
  lockedMessage(messageRef: string): boolean;
  media: Pick<MediaDecoder, 'view'>;
  attachments(): Pick<Attachments, 'spendViewOnce'>;
  window(): { webContents: { executeJavaScript(code: string): Promise<unknown> } } | null;
  app: { version: string; electron?: string };
  /** This computer (default: node:os and the process environment). */
  host?: ViewOnceHostInput;
  now?(): number;
  /** Tests only: the report, host identity and certification records the production decision runs over (production: baseline, this host, none). */
  report?: CapabilityReport;
  identity?: HostIdentity;
  records?: readonly string[];
}
export interface ViewOnceComposition { boundary: ReturnType<typeof viewOnceBoundary>; service: ViewOnce; protect(): void; settled(): Promise<void> }

export function composeViewOnce(deps: ViewOnceDeps): ViewOnceComposition {
  const probeDigest = '0'.repeat(64);
  const host = deps.host ?? { platform: process.platform, release: osRelease(), arch: process.arch, env: process.env };
  const identity = deps.identity ?? hostIdentity(host, deps.app.version, deps.app.electron ?? process.versions.electron ?? 'unknown', probeDigest);
  const report = deps.report ?? baselineMatrix(identity.build, identity.probe);
  const records = deps.records ?? certifiedRecords();
  const service = createViewOnce({
    store: deps.store, live: deps.live, reveal: () => deps.protection().revealAllowed(), locked: deps.lockedMessage,
    decision: () => protectedDisplayDecision(report, identity, ['screenshot-exclusion', 'view-once-window'], records),
    media: deps.media, spend: (ref) => deps.attachments().spendViewOnce(ref), now: deps.now ?? Date.now,
    signal: () => { try { void deps.window()?.webContents.executeJavaScript(clearScript).catch(() => undefined); } catch { /* a destroyed window has nothing to clear */ } },
  });
  return Object.freeze({ boundary: viewOnceBoundary(() => service, deps.protection, deps.lockedMessage), service, protect: () => service.protect(), settled: () => service.settled() });
}
