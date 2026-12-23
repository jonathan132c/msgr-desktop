import { release as osRelease } from 'node:os';
import { baselineMatrix, certifiedRecords, protectedDisplayDecision, type Build, type CapabilityReport, type Decision, type HostIdentity, type Probe, type ProtectionCapability } from './protection-capability.js';
import type { ScreenshotShield } from './screenshot-window.js';
import { hostIdentity, type ViewOnceHostInput } from './view-once-compose.js';

/**
 * The window protection policy (MSGR-16.3-DESKTOP), main process only. Pure: no electron import, frozen returns, nothing logs.
 *
 * "Sensitive window" = any OS window that can show message content: the workspace window (main.ts mainWindow: the single chat, the multi-chat
 * columns, the view-once viewer, the image viewer, stories) and the call window (call-window-electron.ts). The hidden helper hosts
 * (voice-media-electron.ts, voice-record-host.ts, call-devices-host.ts, call-media-electron.ts, story-video-electron.ts) are never shown and render
 * no content (sensitiveWindowInventory; test/window-protection.test.mjs scans src/main for it).
 *
 * Two layers, never confused:
 *   - THE FLOOR: the platform flag (setContentProtection(true)) is ON by default on every sensitive window, applied before any show
 *     (protectBeforeShow / revealProtected) and never turned off by a poll. It is a flag, not a claim.
 *   - PROTECTED RENDERING: content that carries a protection requirement (a chat whose screenshot requirement applies, including any
 *     multi-chat column showing one; view-once; the call video of such a peer) renders only while composeDisplayDecision().certified() AND the
 *     window's flag actually applied. certified() is the MSGR-12.2 protectedDisplayDecision() over `screenshot-exclusion` AND
 *     `recording-history`, this host's identity and certifiedRecords(), which is EMPTY until MSGR-16.14-DESKTOP, so in production protected
 *     rendering is always withheld (an unknown, unsupported, failed or mismatched capability result never displays). The flag alone never grants.
 * No setting, flag or environment variable turns the floor off or admits an uncertified display; a weaker exception needs explicit
 * operator approval before release (docs/manual-tests.md MSGR-16.3-DESKTOP).
 */
export const protectedRenderingRequires: readonly ProtectionCapability[] = Object.freeze(['screenshot-exclusion', 'recording-history']);
/** The windows this policy covers: `sensitive` ones protect before they show; `hidden` hosts never show and render no content. */
export const sensitiveWindowInventory = Object.freeze({
  sensitive: Object.freeze(['main.ts', 'call-window-electron.ts']),
  hidden: Object.freeze(['voice-media-electron.ts', 'voice-record-host.ts', 'call-devices-host.ts', 'call-media-electron.ts', 'story-video-electron.ts']),
});
export type WithheldReason = 'unsupported' | 'failed' | 'unverified';
export interface DisplayDeps {
  app: { version: string; electron?: string };
  /** This computer (default: node:os and the process environment). */
  host?: ViewOnceHostInput;
  /** Tests only, read on every decision: the report, host identity and certification records (production: baseline, this host, none). */
  report?: CapabilityReport;
  identity?: HostIdentity;
  records?: readonly string[];
  /** Tests only: the baseline builder (default baselineMatrix), the counting seam that proves the matrix is built once, not per decision. */
  baseline?: (build: Build, probe: Probe) => CapabilityReport;
}
export interface DisplayDecision { decision(): Decision; certified(): boolean }
const unknownDenied: Decision = Object.freeze({ allow: false, reason: 'unknown' });

export function composeDisplayDecision(deps: DisplayDeps): DisplayDecision {
  const probeDigest = '0'.repeat(64);
  const host = deps.host ?? { platform: process.platform, release: osRelease(), arch: process.arch, env: process.env };
  const own = hostIdentity(host, deps.app.version, deps.app.electron ?? process.versions.electron ?? 'unknown', probeDigest);
  // MSGR-11.289-DESKTOP nit 1: decision() runs once per listed chat and per call, so the baseline matrix is memoized, ONE entry keyed by the build and probe
  // values it is built from. Sharing it is safe because baselineMatrix() deep-freezes its result. The key is read on EVERY call, never fixed at compose time,
  // because deps.identity may change between calls (tests inject it); records and an injected report are still read per call, never memoized. A throwing
  // builder caches nothing (the catch below denies) and the next call builds again.
  let memo: { key: string; report: CapabilityReport } | null = null;
  const baselineOf = ({ build, probe }: HostIdentity): CapabilityReport => {
    const key = JSON.stringify([build.app, build.electron, probe.id, probe.schema, probe.sourceDigest]);
    if (memo?.key === key) return memo.report;
    const report = (deps.baseline ?? baselineMatrix)(build, probe);
    memo = { key, report };
    return report;
  };
  const decision = (): Decision => {
    try {
      const identity = deps.identity ?? own;
      return protectedDisplayDecision(deps.report ?? baselineOf(identity), identity, protectedRenderingRequires, deps.records ?? certifiedRecords());
    } catch { return unknownDenied; }
  };
  return Object.freeze({ decision, certified: () => decision().allow === true });
}

/** The window can turn its flag on and be shown. */
export interface RevealWindow { show(): void; isDestroyed(): boolean }
/** Turns the platform flag ON (the floor) before anything can show: `applied`, or `failed` when the OS call threw or there is no window. */
export const protectBeforeShow = (shield: Pick<ScreenshotShield, 'apply'>): 'applied' | 'failed' => (shield.apply(true) ? 'applied' : 'failed');
/**
 * The ONE reveal of a sensitive window: the flag first, then show(). A destroyed window is never shown. A failed apply still shows the
 * window (so the accessible withheld state can render): protected content is held back by the lock (`held` false), not by hiding the window.
 */
export function revealProtected(win: RevealWindow, shield: Pick<ScreenshotShield, 'apply'>): 'applied' | 'failed' {
  const state = protectBeforeShow(shield);
  if (!win.isDestroyed()) win.show();
  return state;
}
/**
 * Why protected rendering is withheld now, or null when it may render. The flag only chooses the copy and the reason word; it never grants:
 * `unsupported` (no OS API), `failed` (the flag could not be applied), `unverified` (no observed, certified evidence).
 */
export function withheldReason(flagPresent: boolean, applied: boolean, decision: Decision): WithheldReason | null {
  if (!flagPresent) return 'unsupported';
  if (!applied) return 'failed';
  return decision.allow === true ? null : 'unverified';
}
