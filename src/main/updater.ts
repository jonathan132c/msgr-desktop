import { compareVersions, maxEnvelopeBytes, parseVersion, verifyArtifactInSlices, verifyEnvelope } from './update-manifest.js';

/**
 * The automatic updater (MSGR-16.17-DESKTOP): a main-process state machine over injected ports (network, staging,
 * OS installer hand-off, time), so tests drive the production code with controlled failures. Order of checks:
 * feed (download) -> Ed25519 signature + exact fields + platform (verification) -> version vs installed (rollback /
 * current) -> artifact from the feed's own https origin (download, incl. a wrong size) -> SHA-256 (verification)
 * -> staging. Only then is an offer recorded, and only an offer's version/notes ever leave snapshot(). A check never
 * installs and never touches the installed app; install() hands only the verified staged artifact to the OS
 * installer, and only after an explicit request. It holds no protocol key material and logs nothing.
 */
/** The exact wire spellings of update.status `state` and `reason` (contracts/msgr-16-17-desktop.yaml pins them). */
export const updateStates = Object.freeze(['unconfigured', 'idle', 'checking', 'current', 'downloading', 'ready', 'installing', 'failed'] as const);
export const updateReasons = Object.freeze(['', 'download', 'verification', 'rollback', 'install'] as const);
export type UpdateState = typeof updateStates[number];
export type UpdateReason = typeof updateReasons[number];
export interface UpdateSnapshot { state: UpdateState; reason: UpdateReason; offeredVersion: string; notes: string }
export type FetchPort = (url: string, limit: number) => Promise<Uint8Array>;
export interface StagePort { write(file: string, bytes: Uint8Array): Promise<string>; discard(): Promise<void> }
export type InstallPort = (path: string) => Promise<void>;
export interface TimerPort { set(ms: number, fn: () => unknown): unknown; clear(id: unknown): void }
export interface UpdaterPorts {
  currentVersion: string; platform: string; feedUrl: string | null; trustRoot: string | null;
  fetch: FetchPort; stage: StagePort; install: InstallPort; timer: TimerPort; firstCheckMs: number; intervalMs: number;
}
export interface Updater {
  check(): Promise<UpdateSnapshot>; install(): Promise<UpdateSnapshot>; snapshot(): UpdateSnapshot;
  start(): void; stop(): void; scheduled(): boolean;
}

const snap = (state: UpdateState, reason: UpdateReason = '', offeredVersion = '', notes = ''): UpdateSnapshot =>
  Object.freeze({ state, reason, offeredVersion, notes });
/** The feed URL as an https: URL without credentials, else null (shared with the release configuration). */
export function httpsFeed(feedUrl: unknown): URL | null {
  if (typeof feedUrl !== 'string') return null;
  try { const url = new URL(feedUrl); return url.protocol === 'https:' && url.username === '' && url.password === '' ? url : null; } catch { return null; }
}

export function createUpdater(ports: UpdaterPorts): Updater {
  const feed = httpsFeed(ports.feedUrl);
  const configured = feed !== null && typeof ports.trustRoot === 'string' && ports.trustRoot !== ''
    && parseVersion(ports.currentVersion) !== null;
  let current: UpdateSnapshot = configured ? snap('idle') : snap('unconfigured');
  let offer: { version: string; notes: string; path: string } | null = null;
  let inFlight: Promise<UpdateSnapshot> | null = null;
  let timerId: unknown = null; let running = false;

  const fail = async (reason: UpdateReason): Promise<UpdateSnapshot> => {
    offer = null;
    try { await ports.stage.discard(); } catch { /* staging is best-effort cleanup; the failure is still reported */ }
    return (current = snap('failed', reason));
  };
  const run = async (): Promise<UpdateSnapshot> => {
    if (!feed) return current;
    // A re-check while a verified offer is staged keeps it ready (visible, installable): the same version is never
    // downloaded again, and a failed feed/artifact fetch or verification keeps the staged offer instead of discarding
    // it. So does a replayed older (rollback) or equal-to-installed (current) manifest: it is refused like any other
    // re-check failure and never discards the newer verified offer. Only a newer, verified, staged artifact replaces
    // it. Without a staged offer (a first check), rollback fails and current reports current, as before.
    const prior = current.state === 'ready' ? offer : null;
    const refuse = (reason: UpdateReason): Promise<UpdateSnapshot> => (prior ? Promise.resolve(current) : fail(reason));
    if (!prior) current = snap('checking');
    let envelope: Uint8Array;
    try { envelope = await ports.fetch(feed.href, maxEnvelopeBytes); } catch { return refuse('download'); }
    const verdict = verifyEnvelope(envelope, ports.trustRoot);
    if (!verdict.ok || verdict.manifest.platform !== ports.platform) return refuse('verification');
    const { manifest } = verdict;
    const order = compareVersions(manifest.version, ports.currentVersion);
    if (order === null || order < 0) return refuse('rollback');
    if (prior && order === 0) return current;
    if (order === 0) { offer = null; await ports.stage.discard().catch(() => {}); return (current = snap('current')); }
    if (prior && manifest.version === prior.version) return current;
    const artifactUrl = new URL(manifest.artifact.file, feed);
    if (artifactUrl.origin !== feed.origin) return refuse('verification');
    if (!prior) current = snap('downloading');
    let artifact: Uint8Array;
    try { artifact = await ports.fetch(artifactUrl.href, manifest.artifact.size); } catch { return refuse('download'); }
    if (artifact.length !== manifest.artifact.size) return refuse('download');
    // Hashed in slices with an event-loop turn between them (never one synchronous call over the whole artifact). The
    // artifact itself stays buffered in memory until verified (bounded by the signed size): only verified bytes are
    // ever written to the staging directory, so an unverified installer never lands on disk (MSGR-11.55-DESKTOP).
    if (!(await verifyArtifactInSlices(artifact, manifest))) return refuse('verification');
    let path: string;
    try { path = await ports.stage.write(manifest.artifact.file, artifact); } catch { return fail('download'); }
    offer = { version: manifest.version, notes: manifest.notes, path };
    return (current = snap('ready', '', manifest.version, manifest.notes));
  };
  const check = (): Promise<UpdateSnapshot> => {
    if (!configured || current.state === 'installing') return Promise.resolve(current);
    inFlight ??= run().catch(() => fail('download')).finally(() => { inFlight = null; });
    return inFlight;
  };
  const schedule = (ms: number): void => {
    timerId = ports.timer.set(ms, async () => {
      timerId = null;
      const result = await check();
      if (running && timerId === null) schedule(ports.intervalMs);
      return result;
    });
  };
  return Object.freeze({
    check,
    snapshot: () => current,
    scheduled: () => timerId !== null,
    async install(): Promise<UpdateSnapshot> {
      if (inFlight || current.state !== 'ready' || !offer) return current;
      const verified = offer;
      try { await ports.install(verified.path); } catch { return fail('install'); }
      return (current = snap('installing', '', verified.version, verified.notes));
    },
    start(): void {
      if (!configured || running) return;
      running = true; schedule(ports.firstCheckMs);
    },
    stop(): void {
      running = false;
      if (timerId !== null) { ports.timer.clear(timerId); timerId = null; }
    },
  });
}
