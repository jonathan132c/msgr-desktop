// MSGR-16.3-DESKTOP native probe (Electron main; `npm run window-protection:native-evidence`). It records what THIS host actually did when a window is
// protected through the PRODUCTION path (dist/main/window-protection.js revealProtected over screenshot-window.js createScreenshotShield), as
// test/fixtures/window-protection/retained/<digest16>/native-<platform>-<arch>.json (schema msgr-window-protection-native/1). A verdict is never read from the
// flag: screenshot exclusion is judged by CAPTURED PIXELS (desktopCapturer), after a positive control (the same magenta window, flag OFF, must be seen by the
// capturer, or the verdict stays unknown). Recording and history have no unattended method (an attended recorder is needed) and are recorded unknown with
// that reason. A missing Screen Recording permission is an executed unknown (`screen-permission-<status>`). The probe is an observation, NEVER certification:
// it writes no certification record and its schema has no `certified` field; MSGR-16.14-DESKTOP owns certification.
import { app, BrowserWindow, desktopCapturer, systemPreferences } from 'electron';
import { readFile } from 'node:fs/promises';
import { release } from 'node:os';
import { revealProtected } from '../../dist/main/window-protection.js';
import { createScreenshotShield } from '../../dist/main/screenshot-window.js';
import { digest, nativeSchema, probeId, retained } from '../fixtures/window-protection/evidence.mjs';
import { finishProbe, makeDigestDir, writeEvidence } from '../evidence-dir.mjs';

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
  if (process.platform !== 'darwin' && process.platform !== 'win32') return { result: null, apiPresent: false, reason: 'no-os-api' }; // Linux: the baseline row is `unsupported`
  const status = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted';
  if (status !== 'granted') return none(`screen-permission-${status}`);
  const win = new BrowserWindow({ width: 800, height: 600, x: 40, y: 40, show: false, webPreferences: { sandbox: true } });
  try {
    await win.loadURL(`data:text/html,${encodeURIComponent('<body style="margin:0;background:rgb(255,0,255)"></body>')}`);
    win.show();                                                       // the positive control: flag OFF, the capturer must see the window
    let control = false;
    for (let i = 0; i < 40 && !control; i += 1) { control = visible(await seen()); if (!control) await wait(250); }
    if (!control) return none('capture-control-failed');
    const shield = createScreenshotShield({ window: () => win });
    if (revealProtected(win, shield) !== 'applied') return none('flag-not-applied');   // the PRODUCTION path: flag on, then show
    for (let i = 0; i < 6; i += 1) { await wait(300); if (visible(await seen())) return { result: 'unprotected', apiPresent: true, reason: 'pixels-visible-with-protection-on' }; }
    return { result: 'protected', apiPresent: true, reason: 'pixels-absent-with-protection-on' };
  } catch { return none('capture-failed'); } finally { win.destroy(); }
}

async function observe() {
  const exclusion = await screenshotExclusion();
  const entries = [['screenshot-exclusion', exclusion], ['recording-history', { result: null, apiPresent: null, reason: 'requires-attended-recorder' }]];
  return entries.map(([capability, verdict]) => ({ capability, result: verdict.result, source: 'native', executed: true, apiPresent: verdict.apiPresent, reason: verdict.reason }));
}

// Electron defers `ready` until the entry module has finished evaluating, so nothing here awaits it at the top level (a top-level await would never settle).
async function main() {
  await app.whenReady();
  await finishProbe({
    write: async () => {
      const sourceDigest = await digest(), dir = await makeDigestDir(retained, sourceDigest);
      const file = { schema: nativeSchema, host: await hostIdentity(sourceDigest), observations: await observe() };
      await writeEvidence(new URL(`native-${process.platform}-${process.arch}.json`, dir), `${JSON.stringify(file, null, 2)}\n`);
      process.stdout.write(`window protection native observations written: ${file.observations.map((o) => `${o.capability}=${o.result ?? `unknown(${o.reason})`}`).join(', ')}\n`);
    },
    cleanup: async () => {}, exit: (status) => app.exit(status),
  });
}
setTimeout(() => app.exit(1), 5 * 60_000).unref(); // the probe can never hang a lane: no report, a non-zero exit
main().catch(() => app.exit(1));
