import { app, BrowserWindow, ipcMain, session, utilityProcess } from 'electron';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capabilities, dispatchCapability, mayNavigate, mayRequest, permissionDecision, windowOpenAction, windowPreferences } from '../../dist/main/security.js';
import { bindScreenLock, bindWindow } from '../../dist/main/media-protection.js';
import { utilityChannel, mediaWorkerForkOptions } from '../../dist/main/media-decoder.js';
import { syncBoundary } from '../../dist/main/sync-boundary.js';
import { readApplied, syncNamespace, linkedStateRecordId } from '../../dist/main/sync.js';
import { createOnboarding } from '../../dist/main/onboarding.js';
import { onboardingBoundary } from '../../dist/main/onboarding-boundary.js';
import { EventEmitter } from 'node:events';
import { messagesFixture, alice, groupId } from '../fixtures/messages/harness.mjs';
import { peerKey, profileFixture, profilePath, wire, within } from '../fixtures/profile/harness.mjs';
import { digest, retained } from '../fixtures/profile/evidence.mjs';
import { finishProbe, makeDigestDir, writeEvidence } from '../evidence-dir.mjs';

const entrypoint = new URL('../../dist/renderer/index.html', import.meta.url).href;
const host = `${process.platform}-${process.arch}`;
const rendererName = 'Synthetic profile';
const report = { schema: 'msgr-profile-ui/1', host, electron: process.versions.electron, status: 'incomplete', checks: [] };
let win, directory, messageFixture, fixture, worker;
app.enableSandbox();
app.on('window-all-closed', () => {});
// The set's <digest16>/ directory (of the digest this report records), created up front.
const evidenceDir = digest().then((d) => makeDigestDir(retained, d));

const run = (script) => within(win.webContents.executeJavaScript(script), 'profile renderer measurement');
const wait = (expression, name) => within(win.webContents.executeJavaScript(`new Promise((resolve) => {
  const check = () => { if (${expression}) { observer.disconnect(); resolve(true); } };
  const observer = new MutationObserver(check);
  observer.observe(document, { childList: true, subtree: true, attributes: true }); check();
})`), name);
const shot = async (label) => {
  try {
    await within(win.webContents.executeJavaScript('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'),
      'profile frame presented before capture');
    const image = await within(win.webContents.capturePage(), 'profile screenshot capture');
    if (image.isEmpty()) throw new Error('empty capture');
    await writeEvidence(new URL(`ui-${host}-${label}.png`, await evidenceDir), image.toPNG());
    report.checks.push({ name: `${label} screenshot captured`, pass: true });
  } catch { report.checks.push({ name: `${label} screenshot captured`, pass: false }); }
};
const check = (name, valid) => { report.checks.push({ name, pass: valid === true }); assert.ok(valid, name); };
const geometry = (selector) => run(`(() => {
  const n = document.querySelector(${JSON.stringify(selector)});
  const r = n.getBoundingClientRect(), canvas = n.querySelector('canvas');
  return { width: r.width, height: r.height, rowHeight: n.closest('.chat-row')?.getBoundingClientRect().height,
    pixel: canvas ? [...canvas.getContext('2d').getImageData(0, 0, 1, 1).data] : null };
})()`);

async function probe() {
  directory = await mkdtemp(join(tmpdir(), 'msgr-profile-ui-'));
  app.setPath('userData', directory);
  await app.whenReady();
  report.sourceDigest = await digest();
  messageFixture = await messagesFixture();
  const h = messageFixture.h;
  fixture = profileFixture(h, { spawn() {
    worker = utilityProcess.fork(fileURLToPath(new URL('../../dist/main/media-worker.js', import.meta.url)), [], mediaWorkerForkOptions());
    return utilityChannel(worker);
  } });
  await h.store().put('inbox', 'onboarding', { format: 'msgr-onboarding/1', username: 'fixture.42', claimedAt: 1, completedAt: 2 });
  const state = readApplied(h.store());
  await h.store().put(syncNamespace, linkedStateRecordId, { ...state,
    groups: state.groups.map((group) => group.groupId === groupId ? { ...group, members: [...group.members, { aci: alice, role: 'member' }] } : group) });
  const onboarding = createOnboarding({ store: () => h.store(), linked: () => true, usernames: () => null, now: Date.now });
  const handlers = { ...messageFixture.handlers, ...fixture.handlers, ...syncBoundary(() => h.sync), ...onboardingBoundary(() => onboarding) };
  for (const channel of Object.keys(capabilities)) ipcMain.handle(channel, (event, payload) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('capability refused');
    return dispatchCapability(handlers, { senderUrl: event.senderFrame?.url ?? '', entrypoint, channel, payload });
  });
  session.defaultSession.setPermissionRequestHandler((_c, _p, callback) => callback(permissionDecision()));
  session.defaultSession.setPermissionCheckHandler(() => permissionDecision());
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayRequest(details.url, new URL('./', entrypoint).href) }));
  win = new BrowserWindow({ width: 1280, height: 800, webPreferences: { ...windowPreferences(),
    preload: fileURLToPath(new URL('../../dist/preload/preload.cjs', import.meta.url)) } });
  win.webContents.setWindowOpenHandler(windowOpenAction);
  win.webContents.on('will-navigate', (event, url) => { if (!mayNavigate(url, entrypoint)) event.preventDefault(); });
  bindWindow(win, fixture.protection);
  const monitor = Object.assign(new EventEmitter(), { getSystemIdleState: () => 'active' });
  bindScreenLock(monitor, fixture.protection);
  await win.loadURL(entrypoint);
  await wait(`document.body.dataset.view === 'workspace' && document.querySelector('[data-title="Alice Liddell"]')`, 'phone fallback in the production window');
  await run(`document.querySelector('[data-title="Alice Liddell"]').click()`);
  fixture.responses.set(profilePath(alice), wire(rendererName));
  const committed = fixture.nextCommit(), sender = messageFixture.device(alice);
  await messageFixture.pairWith(sender);
  await messageFixture.deliver([await messageFixture.frame(sender, { v: 1, kind: 'text', timestamp: h.clock.now,
    body: 'Synthetic text', profileKey: peerKey.toString('base64') })]);
  await within(committed, 'Electron profile commit');
  const row = `[data-title="${rendererName}"] .avatar`;
  await wait(`document.querySelector('${row} canvas') && document.querySelector('#conversation-avatar canvas') &&
    document.querySelector('#details-avatar canvas')`, 'received profile reaches list, header, and details');
  report.geometry = { list: await geometry(row), header: await geometry('#conversation-avatar'), details: await geometry('#details-avatar') };
  check('list, header and details render 44 by 44 with equal pixels', Object.values(report.geometry).every((box) => box.width === 44 && box.height === 44 &&
    box.pixel?.join() === report.geometry.list.pixel?.join() && box.pixel?.[3] > 0));
  check('chat row renders at least 64 CSS pixels high', report.geometry.list.rowHeight >= 64);
  check('profile decode ran in its own utility process', Boolean(worker?.pid && worker.pid !== process.pid && worker.pid !== win.webContents.getOSProcessId()));
  await shot('direct');
  await run(`document.querySelector('[data-title="Book club"]').click()`);
  await wait(`document.querySelector('#details-members canvas')`, 'active group member portrait');
  report.geometry.member = await geometry('#details-members .avatar:has(canvas)');
  check('active member renders matching pixels in a 36 by 36 avatar', report.geometry.member.width === 36 && report.geometry.member.height === 36
    && report.geometry.member.pixel?.join() === report.geometry.list.pixel?.join());
  await shot('members');
  monitor.emit('lock-screen');
  await wait(`!document.querySelector('.profile-pixels')`, 'screen lock removes profile pixels');
  await shot('protected');
  monitor.emit('unlock-screen');
  await wait(`document.querySelector('#details-members canvas')`, 'unlock restores newly authorized group portrait');
  check('controlled screen lock withdraws pixels and unlock restores them', true);
  if (report.checks.every((row) => row.pass)) report.status = 'observed-controlled';
  else process.exitCode = 1;
}

void probe().catch((error) => {
  if (String(error?.message).startsWith('Timed out waiting for ')) report.failure = error.message;
  else report.failure = report.checks.find((row) => !row.pass)?.name ?? 'native profile fixture failed';
  process.exitCode = 1;
}).finally(async () => {
  if (win && !win.isDestroyed()) win.destroy();
  await finishProbe({
    write: async () => writeEvidence(new URL(`ui-${host}.json`, await evidenceDir), JSON.stringify(report, null, 2) + '\n'),
    cleanup: async () => {
      await fixture?.cleanup();
      await messageFixture?.cleanup();
      if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
    exit: (code) => app.exit(code), code: process.exitCode ?? 0,
  });
});
