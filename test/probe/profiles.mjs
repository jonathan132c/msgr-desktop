// Real Electron window + production IPC/codec/service/media utility process over an OS-secret-store-backed fixture.
// Network and counterpart devices are controlled. Emitted lock signals are not an actual OS-lock/capture observation.
import { BrowserWindow, powerMonitor, safeStorage } from 'electron';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openDeviceStore } from '../../dist/main/device-store.js';
import { electronSecretStore } from '../../dist/main/secret-store.js';
import { linkFlow, media, mediaWorkerProcess, serveCapabilities, updater } from '../../dist/main/main.js';
import { nativeBoundary } from '../../dist/main/native-boundary.js';
import { updateBoundary } from '../../dist/main/update-boundary.js';
import { linkBoundary } from '../../dist/main/link-boundary.js';
import { syncBoundary } from '../../dist/main/sync-boundary.js';
import { createOnboarding } from '../../dist/main/onboarding.js';
import { onboardingBoundary } from '../../dist/main/onboarding-boundary.js';
import { bindScreenLock, bindWindow } from '../../dist/main/media-protection.js';
import { profilesFixture, profileKey, profileName } from '../fixtures/profiles/harness.mjs';
import { profileDigest, nativeProfileChecks, pendingObservations } from '../fixtures/profiles/evidence.mjs';
import { linkHarness, phoneEnvelope } from '../fixtures/provisioning/flow.mjs';
import { alice, bob } from '../fixtures/messages/harness.mjs';
import { canonical } from '../fixtures/account-sync/phone.mjs';
import { jpegLevels, jpegRgb } from '../fixtures/attachments/exif-fixtures.mjs';
import { windowDriver } from './onboarding-window.mjs';

async function osLinked() {
  const dir = await mkdtemp(fileURLToPath(new URL('../fixtures/profiles/.native-', import.meta.url))), secret = electronSecretStore(safeStorage);
  const opened = await openDeviceStore(dir, secret);
  if (!opened.ok) { await rm(dir, { recursive: true, force: true }); throw new Error('profile OS store unavailable'); }
  const s = { dir, store: opened.store, reopen: () => openDeviceStore(dir, secret), cleanup: async () => { opened.store.close(); await rm(dir, { recursive: true, force: true }); } };
  try {
    const h = linkHarness({ store: s.store }), shown = await h.flow.newCode(), phone = phoneEnvelope(shown);
    h.channels[0].deliver(phone.frame); await h.flow.settled();
    const ctx = h.flow.context(); if (ctx.state !== 'ready-for-initial-sync') throw new Error('profile fixture failed to link');
    return { s, flow: h.flow, ctx, phone };
  } catch (error) { await s.cleanup(); throw error; }
}
export async function profilesProbe({ check, within }) {
  const checks = [], measurements = {};
  const record = (index, pass, detail) => { const result = { name: nativeProfileChecks[index], pass: pass === true, detail }; checks.push(result); check(result.name, result.pass, detail); };
  const win = BrowserWindow.getAllWindows()[0], wc = win.webContents, ui = windowDriver(wc, within);
  let a = null;
  const run = (source, name) => within(wc.executeJavaScript(source), 30000, name);
  const until = (condition, name) => run(`new Promise((resolve) => {
    const observer = new MutationObserver(recheck);
    function recheck() { if (${condition}) { observer.disconnect(); resolve(true); } }
    observer.observe(document.documentElement, { attributes: true, childList: true, characterData: true, subtree: true }); recheck();
  })`, name);
  const clickRow = async (ref) => {
    const point = await run(`(() => { const row = [...document.getElementById('chat-rows').children].find((r) => r.dataset.ref === ${JSON.stringify(ref)});
      row.scrollIntoView({ block: 'center' }); const b = row.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`, 'profile row measured');
    wc.focus(); for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
  };
  const sample = (selector) => run(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)}), canvas = node?.querySelector('canvas.profile-pixels');
    if (!canvas) return null;
    const b = canvas.getBoundingClientRect(), row = node.closest('.chat-row, .details-row')?.getBoundingClientRect(), c = getComputedStyle(canvas);
    return { width: b.width, height: b.height, visible: b.width > 0 && b.height > 0 && c.display !== 'none' && c.visibility !== 'hidden',
      rowHeight: row?.height ?? null, rgba: [...canvas.getContext('2d').getImageData(0, 0, 1, 1).data] };
  })()`, 'profile pixels and rectangle measured');
  try {
    const device = await osLinked();
    a = await profilesFixture({ device, worker: { decoder: media, children: [], stop: async () => {} } });
    bindWindow(win, a.protection); bindScreenLock(powerMonitor, a.protection); a.protection.windowHidden(!win.isVisible());
    const onboarding = createOnboarding({ store: a.h.store, linked: () => true, usernames: () => null, now: () => a.h.clock.now });
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(() => device.flow), ...syncBoundary(() => a.h.sync),
      ...onboardingBoundary(() => onboarding), ...a.handlers });
    win.setSize(1280, 800); win.show(); win.moveTop(); win.focus();
    await ui.reload('profile production window reload');
    const ref = a.h.chats.members().find((m) => m.aci === alice).row.ref;
    await until(`document.getElementById('chat-rows').children.length > 0 && document.body.dataset.view === 'workspace'`, 'profile workspace ready');
    await clickRow(ref);
    a.install(alice, { avatar: a.jpeg() }); await a.incoming();
    await until(`document.getElementById('conversation-name').textContent === ${JSON.stringify(profileName)} && document.getElementById('profile-name').textContent === ${JSON.stringify(profileName)}`, 'contact profile rendered without reselection');
    const selected = await run(`(() => { const row = [...document.getElementById('chat-rows').children].find((r) => r.dataset.ref === ${JSON.stringify(ref)});
      return row?.dataset.title === ${JSON.stringify(profileName)} && row.getAttribute('aria-selected') === 'true'; })()`, 'selected row retained');
    record(0, selected, { rowUpdated: selected, headerUpdated: true, detailsUpdated: true });

    await until(`document.getElementById('conversation-avatar').querySelector('canvas') && document.getElementById('profile-avatar').querySelector('canvas')`, 'native avatar paint');
    measurements.list = await sample(`[data-ref="${ref}"] .avatar`);
    measurements.header = await sample('#conversation-avatar'); measurements.details = await sample('#profile-avatar');
    a.install(bob, { avatar: a.jpeg() }); await a.service.learn(bob, profileKey.toString('base64'));
    const group = a.h.chats.members().find((m) => m.row.kind === 'group'); await clickRow(group.row.ref);
    await until(`document.getElementById('profile-members').querySelector('canvas')`, 'native member avatar paint');
    measurements.member = await sample('#profile-members .avatar:has(canvas.profile-pixels)');
    const expected = [...jpegRgb(jpegLevels.y[0]), 255];
    const rendered = Object.values(measurements).every((m) => m?.visible && m.width === 44 && m.height === 44
      && m.rgba[3] === 255 && m.rgba.slice(0, 3).every((value, i) => Math.abs(value - expected[i]) <= 2));
    const pid = mediaWorkerProcess()?.pid;
    record(1, rendered && measurements.list.rowHeight >= 64 && Number.isInteger(pid) && pid !== process.pid,
      { measurements, separateUtilityPid: Number.isInteger(pid) && pid !== process.pid });

    const own = a.h.ctx.aci, key = a.h.context().profileKey(), note = a.h.chats.members().find((m) => m.row.kind === 'noteToSelf').row.ref;
    a.install(own, { key, name: 'Own first' }); await a.service.refreshOwn(); await clickRow(note);
    for (const [index, sender] of [a.h.phone, a.h.live.find((d) => d.deviceId !== 1)].entries()) {
      if (!sender) throw new Error('linked counterpart unavailable');
      if (index) await a.h.reads(sender);
      const name = index ? 'Own linked change' : 'Own phone change'; a.install(own, { key, name, version: `own-${index}` });
      await a.h.deliver(await a.h.frames([canonical({ v: 1, kind: 'sentSync', timestamp: a.h.clock.now++, destinationAci: alice,
        content: { v: 1, kind: 'text', timestamp: a.h.clock.now, body: 'Controlled own message', profileKey: profileKey.toString('base64') } })], { sender }));
      await a.service.settled();
      await until(`document.getElementById('conversation-name').textContent === ${JSON.stringify(name)} && document.getElementById('profile-name').textContent === ${JSON.stringify(name)} && document.getElementById('rail-profile').getAttribute('aria-label') === ${JSON.stringify(name)}`, 'own native presentation refreshed');
    }
    key.fill(0); record(2, true, { phone: true, linkedDevice: true, usedLinkedContextKey: true });
    record(3, a.gets.length > 0 && a.gets.every((g) => g.method === 'GET' && g.body === null)
      && a.network.requests.every((r) => r.options.method === 'GET' && Object.keys(r.options.headers).length === 0),
    { relayProfileGets: a.gets.length, objectGets: a.network.requests.length, setupRoutesObservedSeparately: true });

    await clickRow(ref); await until(`document.getElementById('conversation-avatar').querySelector('canvas')`, 'avatar restored before protection');
    const hidden = new Promise((resolve) => win.once('hide', resolve)); win.hide(); await within(hidden, 15000, 'profile window hide');
    await until(`document.querySelectorAll('canvas.profile-pixels').length === 0`, 'hidden avatars erased');
    const shown = new Promise((resolve) => win.once('show', resolve)); win.show(); await within(shown, 15000, 'profile window show');
    await until(`document.getElementById('conversation-avatar').querySelector('canvas')`, 'shown avatar restored');
    powerMonitor.emit('lock-screen'); await until(`document.querySelectorAll('canvas.profile-pixels').length === 0`, 'emitted lock erased pixels');
    powerMonitor.emit('unlock-screen'); await until(`document.getElementById('conversation-avatar').querySelector('canvas')`, 'emitted unlock restored pixels');
    record(4, true, { hiddenErased: true, shownRestored: true, emittedLockErased: true, emittedUnlockRestored: true, actualOsLock: 'incomplete' });
    const retained = new URL('../fixtures/profiles/retained/', import.meta.url); await mkdir(retained, { recursive: true });
    await writeFile(new URL(`ui-${process.platform}-${process.arch}.png`, retained), (await wc.capturePage()).toPNG());
  } catch {
    for (let index = checks.length; index < nativeProfileChecks.length; index++) record(index, false, { observation: 'incomplete: native profile probe could not finish' });
  } finally {
    if (a) await a.cleanup();
    serveCapabilities({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow) });
    const retained = new URL('../fixtures/profiles/retained/', import.meta.url); await mkdir(retained, { recursive: true });
    await writeFile(new URL(`native-${process.platform}-${process.arch}.json`, retained), `${JSON.stringify({ ticket: 'MSGR-15.18-DESKTOP',
      sourceDigest: await profileDigest(), producedAt: new Date().toISOString(), platform: process.platform, arch: process.arch,
      status: checks.every((c) => c.pass) ? 'passed' : 'incomplete', checks, pending: pendingObservations }, null, 2)}\n`);
  }
}
