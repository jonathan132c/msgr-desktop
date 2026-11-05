// MSGR-14.20-DESKTOP probe phase (run by test/probe/launcher.mjs inside the REAL Electron main process): the isolated media
// worker and the window media protection, measured on the production objects main.ts composed.
//   - media: the production decoder (main.ts `media`) forks dist/main/media-worker.js through the production spawn
//     (utilityProcess.fork, mediaWorkerForkOptions); the forked process's pid differs from the main process's, its launch
//     environment (read with ps -E on macOS/Linux; a canary first proves ps -E reads the probe's own) holds none of the main
//     process's variables, only the mediaWorkerEnv marker (this check caught Electron 45 inheriting everything for env {}),
//     an Exif/GPS JPEG crosses the real utilityProcess port as a Uint8Array and returns sanitized with a
//     thumbnail, and a SIGKILLed worker is re-forked (new pid) on the next request;
//   - protection: the production window's real minimize / restore and hide / show move the production protection (main.ts
//     `protection`, bound by bindWindow); lock-screen / unlock-screen emitted on the real powerMonitor move it too (emitted
//     in-process: a real OS screen lock is NOT driven here and stays recorded incomplete); and attachments.thumbnail through
//     the production bridge answers `protected` only while the window is minimized (a linked-true protection bound to the
//     same window with the same bindWindow, because the probe profile is never linked, so the production one is always
//     `unlinked` too).
// MSGR-14.11-DESKTOP: also the image viewer's rendition through the same real worker, and attachments.image through the
// production bridge under the same protection (protected only while minimized).
// Every wait is bounded and named on the effect's own event (no fixed sleeps).
import { execFileSync } from 'node:child_process';
import { app, BrowserWindow, powerMonitor } from 'electron';
import { linkFlow, media, mediaWorkerProcess, protection, serveCapabilities, updater } from '../../dist/main/main.js';
import { attachmentsBoundary } from '../../dist/main/attachments-boundary.js';
import { linkBoundary } from '../../dist/main/link-boundary.js';
import { bindWindow, createMediaProtection } from '../../dist/main/media-protection.js';
import { nativeBoundary } from '../../dist/main/native-boundary.js';
import { updateBoundary } from '../../dist/main/update-boundary.js';
import { jpegFixture, metadataIn } from '../fixtures/attachments/exif-fixtures.mjs';

/** A process's launch environment as ps -E prints it after the command ('' where ps -E is unavailable, e.g. Windows). */
function launchEnv(pid) {
  if (process.platform === 'win32') return '';
  try { return execFileSync('/bin/ps', ['-E', '-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }); } catch { return ''; }
}
/** The variable NAMES (never values) in a ps -E line, so a report says what leaked without retaining it. */
const envNames = (line) => [...line.matchAll(/\s([A-Za-z_][A-Za-z0-9_]*)=/g)].map((m) => m[1]).sort();
const sanitized = (r, input) => r?.ok === true && r.format === 'jpeg' && r.bytes instanceof Uint8Array && metadataIn(input).length > 0 && metadataIn(r.bytes).length === 0
  && r.thumb !== null && r.thumb.rgba.length === r.thumb.width * r.thumb.height * 4;

export async function mediaProbe({ check, within }) {
  const input = new Uint8Array(jpegFixture({ metadata: true }));
  const first = await within(media.prepare(input), 20000, 'reply from the forked media worker');
  const child = mediaWorkerProcess(), pid = child?.pid;
  check('media: the production decoder forks the media worker as a separate utility process (own pid)', Number.isInteger(pid) && pid !== process.pid,
    { separatePid: Number.isInteger(pid) && pid !== process.pid });
  const own = launchEnv(process.pid), worker = Number.isInteger(pid) ? launchEnv(pid) : '';
  check('canary: ps -E reads the launch environment of the probe process', / HOME=/.test(own) && / PATH=/.test(own), { home: / HOME=/.test(own), path: / PATH=/.test(own) });
  // macOS CoreFoundation sets __CF_USER_TEXT_ENCODING in every new process itself; every other parent name counts as inherited.
  const parentNames = new Set(envNames(own)), workerNames = envNames(worker);
  const inherited = workerNames.filter((name) => parentNames.has(name) && name !== '__CF_USER_TEXT_ENCODING');
  check('media: the forked worker inherits no environment variable from the main process (only its marker)', worker.length > 0 && inherited.length === 0
    && workerNames.includes('MSGR_MEDIA_WORKER') && !/ HOME=| PATH=/.test(worker), { read: worker.length > 0, inherited, marker: workerNames.includes('MSGR_MEDIA_WORKER') });
  check('media: an Exif/GPS JPEG crosses the real utilityProcess port and returns sanitized with a thumbnail', sanitized(first, input),
    { ok: first?.ok, metadataIn: metadataIn(input).length, metadataOut: first?.ok ? metadataIn(first.bytes).length : null, thumb: first?.ok && first.thumb ? [first.thumb.width, first.thumb.height] : null });

  let second = null, pid2 = null;
  if (child && Number.isInteger(pid)) {
    const gone = new Promise((resolve) => child.once('exit', resolve));
    process.kill(pid, 'SIGKILL');
    await within(gone, 10000, 'the killed media worker exited');
    second = await within(media.prepare(input), 20000, 'reply from the re-forked media worker');
    pid2 = mediaWorkerProcess()?.pid ?? null;
  }
  check('media: a killed worker is re-forked on the next request (new pid) and answers', sanitized(second, input) && Number.isInteger(pid2) && pid2 !== pid && pid2 !== process.pid,
    { answered: second?.ok, newPid: Number.isInteger(pid2) && pid2 !== pid });
  // MSGR-14.11-DESKTOP: the image viewer's rendition of the same JPEG through the same real worker (16 x 16, within viewEdge).
  const view = await within(media.view(input), 20000, 'viewer rendition from the forked media worker');
  check('media: the viewer rendition of the same JPEG crosses the real utilityProcess port (decoded only in the worker, within viewEdge, no image bytes back)',
    view?.ok === true && view.view !== null && view.view.width === 16 && view.view.height === 16 && view.view.rgba.length === 16 * 16 * 4 && !('bytes' in view),
    { ok: view?.ok, size: view?.ok && view.view ? [view.view.width, view.view.height] : null, bytesBack: view ? 'bytes' in view : null });

  const win = BrowserWindow.getAllWindows()[0];
  const wc = win.webContents;
  const event = (name) => within(new Promise((resolve) => win.once(name, resolve)), 15000, `window ${name}`);
  const hidden = () => protection.reasons().hidden;
  if (!win.isVisible()) { const shown = event('show'); win.show(); await shown; }
  // macOS reports a window fully covered by other windows as hidden (its occlusion change emits 'hide' / 'show'), so a probe
  // launched behind a covering window would start protected. Raise it first and wait for that 'show'; if none comes, the
  // check below records the covered start as a failure.
  if (hidden()) { const shown = event('show'); win.moveTop(); win.focus(); app.focus({ steal: true }); await shown.catch(() => null); }
  const atStart = hidden();
  let next = event('minimize'); win.minimize(); await next;
  const minimized = hidden();
  next = event('restore'); win.restore(); await next;
  const restored = hidden();
  check('protection: minimize / restore of the production window drive the production protection', atStart === false && minimized === true && restored === false,
    { atStart, minimized, restored });
  next = event('hide'); win.hide(); await next;
  const hid = hidden();
  next = event('show'); win.show(); await next;
  const showed = hidden();
  check('protection: hide / show of the production window drive the production protection', hid === true && showed === false, { hid, showed });
  const before = protection.reasons().locked;
  powerMonitor.emit('lock-screen');
  const lockedNow = protection.reasons().locked;
  powerMonitor.emit('unlock-screen');
  const unlockedNow = protection.reasons().locked;
  check('protection: lock-screen / unlock-screen on the real powerMonitor drive the production protection (emitted in-process)', before === false && lockedNow === true && unlockedNow === false,
    { before, lockedNow, unlockedNow });

  const probeProtection = createMediaProtection({ linked: () => true }, { hidden: !win.isVisible() || win.isMinimized() });
  bindWindow(win, probeProtection);
  const ask = async (name, channel = 'attachments.thumbnail') => {
    const raw = await within(wc.executeJavaScript(`window.msgr.invoke('${channel}', { messageRef: '' }).then((v) => JSON.stringify(v), (e) => 'rejected:' + (e && e.name))`), 10000, name);
    return raw.startsWith('rejected:') ? { state: raw } : JSON.parse(raw);
  };
  const noPixels = (a) => a.width === 0 && a.height === 0 && a.rgba === '';
  try {
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow),
      ...attachmentsBoundary(() => { throw new Error('probe: no attachment store'); }, () => probeProtection) });
    const shownAnswer = await ask('thumbnail answer while shown'), shownImage = await ask('viewer answer while shown', 'attachments.image');
    next = event('minimize'); win.minimize(); await next;
    const minimizedAnswer = await ask('thumbnail answer while minimized'), minimizedImage = await ask('viewer answer while minimized', 'attachments.image');
    next = event('restore'); win.restore(); await next;
    const restoredAnswer = await ask('thumbnail answer after restore'), restoredImage = await ask('viewer answer after restore', 'attachments.image');
    check('protection: attachments.thumbnail answers protected through the production bridge only while the window is minimized',
      shownAnswer.state === 'none' && minimizedAnswer.state === 'protected' && minimizedAnswer.width === 0 && minimizedAnswer.height === 0 && minimizedAnswer.rgba === ''
      && restoredAnswer.state === 'none', { shown: shownAnswer.state, minimized: minimizedAnswer.state, restored: restoredAnswer.state });
    // MSGR-14.11-DESKTOP: the image viewer's capability under the SAME protection object (reused unchanged).
    check('protection: attachments.image (the image viewer) answers protected through the production bridge only while the window is minimized',
      shownImage.state === 'none' && minimizedImage.state === 'protected' && noPixels(minimizedImage) && restoredImage.state === 'none',
      { shown: shownImage.state, minimized: minimizedImage.state, restored: restoredImage.state });
  } finally {
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow) });
  }
}
