// MSGR-12.2-DESKTOP native probe (Electron main; `npm run protection:native-evidence`, `npm run auth:native-evidence`). It records what THIS host
// actually did, through the production policy and adapters (dist/main/protection-capability.js, reauth-native.js, secret-store.js), as
// test/fixtures/protection/retained/<digest16>/native-[auth-]<platform>-<arch>.json (schema msgr-protection-native/1). A verdict is never read from
// a window flag: screenshot exclusion is judged by CAPTURED PIXELS, after a positive control (the same window must be visible to the capturer
// with protection off, or the verdict stays unknown). Recording history and the view-once window have no observation method in this ticket
// (they need an attended recorder and the protected viewer of MSGR-16.2) and are recorded unknown with that reason. Screen Recording permission
// absent = unknown (`screen-permission-<status>`). The Touch ID prompt runs only with --attended and is bounded, so the probe cannot hang a
// lane. A probe is an observation, never certification: MSGR-16.14-DESKTOP owns that.
import { app, BrowserWindow, desktopCapturer, safeStorage, systemPreferences } from 'electron';
import { readFile } from 'node:fs/promises';
import { release } from 'node:os';
import { electronReauth, credentialStorageProbe } from '../../dist/main/reauth-native.js';
import { electronSecretStore } from '../../dist/main/secret-store.js';
import { digest, nativeSchema, probeId, retained } from '../fixtures/protection/evidence.mjs';
import { finishProbe, makeDigestDir, writeEvidence } from '../evidence-dir.mjs';

const authMode = process.argv.includes('--auth'), attended = process.argv.includes('--attended');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
app.enableSandbox();
app.on('window-all-closed', () => {});

async function osRelease() {
  try {
    const fields = Object.fromEntries((await readFile('/etc/os-release', 'utf8')).split('\n').map((l) => l.match(/^([A-Z_]+)=("?)(.*)\2$/)).filter(Boolean).map((m) => [m[1], m[3]]));
    return { distro: String(fields.ID ?? '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 16), version: fields.VERSION_ID ?? 'unknown' };
  } catch { return { distro: '', version: 'unknown' }; }
}
async function hostIdentity(sourceDigest) {
  const linux = process.platform === 'linux' ? await osRelease() : null;
  const compositor = process.platform === 'darwin' ? 'quartz' : process.platform === 'win32' ? 'dwm'
    : process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY ? 'wayland' : process.env.DISPLAY ? 'x11' : 'unknown';
  return { os: process.platform, osVersion: process.platform === 'darwin' ? process.getSystemVersion() : process.platform === 'win32' ? release() : linux.version,
    distro: linux?.distro ?? '', arch: process.arch, compositor, build: { app: pkg.version, electron: process.versions.electron },
    probe: { id: probeId, schema: nativeSchema, sourceDigest } };
}

// ---- screenshot exclusion, from captured pixels ----------------------------------------------------------------------------------------
const magentaShare = (image) => {
  const { width, height } = image.getSize(), bitmap = image.toBitmap();
  let hits = 0;
  for (let i = 0; i + 3 < bitmap.length; i += 4) if (bitmap[i + 2] > 230 && bitmap[i + 1] < 40 && bitmap[i] > 230) hits += 1; // BGRA
  return width * height > 0 ? hits / (width * height) : 0;
};
const seen = async () => Math.max(0, ...(await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 640, height: 400 } })).map((s) => magentaShare(s.thumbnail)));
const visible = (share) => share > 0.02;

async function screenshotExclusion() {
  const none = (reason) => ({ result: null, apiPresent: null, reason });
  if (process.platform !== 'darwin' && process.platform !== 'win32') return null; // Linux: no exclusion API, the baseline row is `unsupported`
  const status = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted';
  if (status !== 'granted') return none(`screen-permission-${status}`);
  const win = new BrowserWindow({ width: 800, height: 600, x: 40, y: 40, show: false, webPreferences: { sandbox: true } });
  try {
    await win.loadURL(`data:text/html,${encodeURIComponent('<body style="margin:0;background:rgb(255,0,255)"></body>')}`);
    win.show();
    let control = false;
    for (let i = 0; i < 40 && !control; i += 1) { control = visible(await seen()); if (!control) await wait(250); } // bounded retry until the capturer sees the window
    if (!control) return none('capture-control-failed');
    win.setContentProtection(true);
    for (let i = 0; i < 6; i += 1) { await wait(300); if (visible(await seen())) return { result: 'unprotected', apiPresent: true, reason: 'pixels-visible-with-protection-on' }; }
    return { result: 'protected', apiPresent: true, reason: 'pixels-absent-with-protection-on' };
  } catch { return none('capture-failed'); } finally { win.destroy(); }
}

// ---- authentication and storage --------------------------------------------------------------------------------------------------------
async function touchId() {
  const none = (reason) => ({ result: null, apiPresent: false, reason });
  if (process.platform !== 'darwin') return null;
  const reauth = electronReauth({ systemPreferences, platform: process.platform, now: Date.now });
  const available = reauth.capabilities().find((c) => c.capability === 'reauth-touch-id')?.available === true;
  if (!available) return none('touch-id-unavailable');
  if (!attended) return { result: null, apiPresent: true, reason: 'attended-required' };
  const outcome = await Promise.race([reauth.authenticate('Verify this computer can ask for Touch ID', `probe-${Date.now()}-nonce`), wait(60_000).then(() => ({ kind: 'timeout' }))]);
  if (outcome.kind === 'authenticated') return { result: 'authenticated-path', apiPresent: true, reason: 'operator-authenticated' };
  return { result: null, apiPresent: true, reason: outcome.kind === 'timeout' ? 'prompt-timeout' : outcome.kind };
}
async function credentialStorage() {
  const stored = await credentialStorageProbe(electronSecretStore(safeStorage));
  return stored.status === 'available' ? { result: 'storage-only', apiPresent: true, reason: 'storage-available' } : { result: null, apiPresent: false, reason: `storage-${stored.status}` };
}

async function observe() {
  const entries = authMode
    ? [['credential-storage', await credentialStorage()], ['reauth-touch-id', await touchId()]]
    : [['screenshot-exclusion', await screenshotExclusion()], ['recording-history', { result: null, apiPresent: null, reason: 'requires-attended-recorder' }],
      ['view-once-window', { result: null, apiPresent: null, reason: 'requires-protected-viewer' }]];
  return entries.filter(([, verdict]) => verdict).map(([capability, verdict]) => ({ capability, result: verdict.result, source: 'native', executed: true, apiPresent: verdict.apiPresent, reason: verdict.reason }));
}

// Electron defers `ready` until the entry module has finished evaluating, so nothing here awaits it at the top level (a top-level await would never settle).
async function main() {
  await app.whenReady();
  await finishProbe({
    write: async () => {
      const sourceDigest = await digest(), dir = await makeDigestDir(retained, sourceDigest);
      const file = { schema: nativeSchema, host: await hostIdentity(sourceDigest), observations: await observe() };
      await writeEvidence(new URL(`native-${authMode ? 'auth-' : ''}${process.platform}-${process.arch}.json`, dir), `${JSON.stringify(file, null, 2)}\n`);
      process.stdout.write(`${authMode ? 'auth' : 'protection'} native observations written: ${file.observations.map((o) => `${o.capability}=${o.result ?? `unknown(${o.reason})`}`).join(', ')}\n`);
    },
    cleanup: async () => {}, exit: (status) => app.exit(status),
  });
}
setTimeout(() => app.exit(1), 5 * 60_000).unref(); // the probe can never hang a lane: no report, a non-zero exit
main().catch(() => app.exit(1));
