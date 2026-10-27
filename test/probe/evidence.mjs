// Launch-evidence contract (MSGR-12.1-DESKTOP), shared by the probe (test/probe/launcher.mjs) and the gate
// (test/probe-evidence.test.mjs) so neither restates the other. The launcher writes one retained report per
// OS/arch under test/probe/reports/ and stamps it with launchDigest(): a SHA-256 over every source that decides
// what a hostile renderer can reach at launch, plus the probe itself. The gate recomputes the digest, so a
// committed report proves the CURRENT code, never a stale one. CRLF is normalized so a Windows checkout digests
// the same text. No Electron import here: the gate runs under plain node.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const ticket = 'MSGR-12.1-DESKTOP';
export const repoRoot = new URL('../../', import.meta.url);
export const reportsDir = new URL('reports/', import.meta.url);
export const reportName = (platform, arch) => `${platform}-${arch}.json`;
/** The OS floors from docs/adr/0001-electron-architecture.md, as Node platform/arch report names. */
export const osFloors = Object.freeze([
  { floor: 'macOS 13+', reports: ['darwin-arm64.json', 'darwin-x64.json'] },
  { floor: 'Windows 10/11', reports: ['win32-x64.json', 'win32-arm64.json'] },
  { floor: 'Debian/Ubuntu x64', reports: ['linux-x64.json'] },
]);

export const launchSources = Object.freeze(['package.json', 'scripts/copy-ui.mjs', 'src/main/main.ts',
  'src/main/native-boundary.ts', 'src/main/security.ts', 'src/preload/preload.cjs', 'src/renderer/index.html',
  'src/renderer/shell.css', 'src/renderer/tokens.css', 'test/probe/evidence.mjs', 'test/probe/launcher.mjs',
  // MSGR-16.17-DESKTOP: the updater, its update boundary, the renderer update UI and the probe's update fixtures.
  'src/main/release-config.ts', 'src/main/update-boundary.ts', 'src/main/update-manifest.ts', 'src/main/update-ports.ts',
  'src/main/updater.ts', 'src/renderer/update.js', 'test/fixtures/update/make-fixtures.mjs', 'test/fixtures/update/run-case.mjs',
  'scripts/release-config.mjs']);

export async function launchDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of launchSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}

/** Every check a launch report must carry, in order; each must pass. Canaries prove the harness itself ran. */
export const requiredChecks = Object.freeze([
  'canary: production entrypoint loaded',
  'canary: renderer executes probes',
  'no Node globals in the renderer',
  'window.open is denied (returns null)',
  'window.open creates no window',
  'navigation to a remote origin is denied',
  'navigation to an OS file is denied',
  'renderer fetch of a remote origin is unavailable',
  'renderer fetch of an OS file is unavailable',
  'renderer fetch of the compiled main process is unavailable',
  'renderer XMLHttpRequest of the compiled main process is unavailable',
  'renderer WebSocket to a remote origin is unavailable',
  'bridge surface is exactly window.msgr.invoke',
  'canary: baseline global scan saw Chromium globals',
  'the preload adds exactly one global, msgr (no registration or recovery-key surface)',
  'canary: request filter admits the bundled entrypoint',
  'request filter cancels a main-process load of the compiled main process',
  'request filter cancels a main-process load of an OS file',
  'request filter cancels a main-process load of a remote origin',
  'unknown capability fails closed',
  'registration request fails closed',
  'recovery-key request fails closed',
  'malformed payload fails closed',
  'null payload fails closed',
  'canary: reviewed capability round-trips the exact schema',
  // MSGR-16.17-DESKTOP: the production updater and update UI, measured in the production window.
  'production updater is wired and stays unconfigured (no network) without a release trust root',
  'update UI renders the production unconfigured state',
  'update.status refuses a malformed payload',
  'update.install refuses a malformed payload',
  'update UI renders the no-offer state before a verified offer',
  'update UI shows the verified offered version and its signed release notes',
  'tampered update metadata never reaches the update UI',
  'wrong-signer update metadata never reaches the update UI',
  'rollback update metadata never reaches the update UI',
  'failed-download update metadata never reaches the update UI',
  'failed-verification update metadata never reaches the update UI',
  'the update UI adds no global and keeps the bridge surface exactly window.msgr.invoke',
]);

/** Retained reports name paths relative to the checkout, never the host's absolute (user-identifying) path. */
export const redact = (text, root = repoRoot.href) => text.split(root).join('file:///<repo>/');
