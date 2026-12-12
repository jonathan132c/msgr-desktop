// MSGR-12.9-DESKTOP AC2/AC3: Settings > Linked devices is read-only and cannot link another device; Cancel sends
// nothing and preserves the link; Confirm reaches the shared wipe through the production dispatcher. Driven through the
// production registry, unlink boundary, dispatcher and renderer script (src/renderer/settings.js) over a real link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as unlinkBoundaryModule from '../dist/main/unlink-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { pendingRevocationFile, readPendingRevocation } from '../dist/main/wipe.js';
import { snapshotTree } from './fixtures/fake-secret-store.mjs';
import { unlinkHarness, within } from './fixtures/unlink/harness.mjs';
import { drain, loadSettingsUi } from './fixtures/unlink/settings-ui.mjs';

const { unlinkBoundary } = unlinkBoundaryModule;
const entry = 'file:///app/dist/renderer/index.html';
// Explicit arity, not a default parameter: an explicit `undefined` payload must reach the dispatcher as undefined.
const call = (handlers, channel, ...args) => dispatchCapability(handlers,
  { senderUrl: args.length > 1 ? args[1] : entry, entrypoint: entry, channel, payload: args.length > 0 ? args[0] : {} });
const boundaryFor = (h, pending = false) => unlinkBoundary({ context: () => h.link().context(), unlink: () => h.service, pendingRevocation: async () => pending });

test('AC3: the registry gains exactly a read-only devices view and the unlink confirm; nothing can mint a code or link another device', () => {
  // Followed only by MSGR-12.10-DESKTOP's read-only idle.status, MSGR-12.12-DESKTOP's read-only delivery.status and
  // MSGR-12.7-DESKTOP's read-only sync pair and MSGR-11.126-DESKTOP's read-only sync.conversations, then MSGR-13.2-DESKTOP's
  // chats.* channels (none links or names a device).
  const channels = Object.keys(capabilities), at = channels.indexOf('settings.devices');
  assert.deepEqual(channels.slice(at, at + 7), ['settings.devices', 'unlink.confirm', 'idle.status', 'delivery.status', 'sync.status', 'sync.conversation', 'sync.conversations']);
  assert.deepEqual(channels.slice(at + 7), ['chats.status', 'chats.list', 'chats.contact', 'chats.start', 'search.run', 'search.result', 'messages.open', 'messages.list',
    'chats.layout', 'chats.setLayout',
    'chats.folders', 'chats.folder', 'chats.folderCreate', 'chats.folderRename', 'chats.folderReorder', 'chats.folderDelete', 'chats.folderMove', 'chats.folderUndo',
    'chats.requests', 'chats.request', 'chats.accept', 'messages.send', 'drafts.get', 'drafts.set',
    'attachments.begin', 'attachments.append', 'attachments.send', 'attachments.pick', 'attachments.pickVideo', 'attachments.video', 'attachments.save', 'attachments.retry', 'attachments.thumbnail', 'attachments.image', 'attachments.animation',
    'safety.status', 'safety.verify', 'safety.accept', 'messages.openUrl', 'messages.read',
    'typing.set', 'typing.status', 'messages.edit', 'onboarding.status', 'onboarding.username', 'onboarding.claim', 'onboarding.complete',
    'chats.pin', 'chats.delete', 'chats.disbandAllowed', 'chats.disband', 'preview.generate', 'preview.cancel', 'preview.card', 'messages.react', 'messages.pin', 'messages.pins', 'chats.timer', 'chats.setTimer', 'settings.setDefaultTimer', 'chats.report', 'messages.delete', 'username.status', 'username.check', 'username.change', 'username.copyLink', 'username.resetLink', 'chats.blockStatus', 'chats.block', 'chats.unblock',
    // MSGR-16.12-DESKTOP: Help and About (the app version, a fixed named external link; no device, code or provisioning).
    'about.status', 'about.openLink',
    // MSGR-16.9-DESKTOP: Secure backups' read-only status (no device, code or provisioning).
    'backups.status',
    // MSGR-16.5-DESKTOP: this computer's appearance (a mode word only, never synced).
    'appearance.status', 'appearance.set',
    // MSGR-14.24-DESKTOP: received voice-note playback controls (opaque refs; no device, code or provisioning).
    'voice.play', 'voice.pause', 'voice.setSpeed', 'voice.stop', 'voice.status',
    'voice.recordStatus', 'voice.recordList', 'voice.recordDevice', 'voice.recordChoose',
    'voice.recordStart', 'voice.recordStop', 'voice.recordCancel', 'voice.recordSend',
    // MSGR-23.4-DESKTOP: the Stories list and its local switch (no device, code or provisioning).
    'stories.status', 'stories.list', 'stories.setEnabled', 'stories.post', 'stories.postMedia', 'stories.ownMedia', 'stories.customLists', 'stories.customList', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList', 'stories.groupAudiences', 'stories.groupAudience',
    // MSGR-16.1-DESKTOP: the Privacy screen's settings (no device, code or provisioning).
    'privacy.status', 'privacy.set',
    // MSGR-19.6-DESKTOP: the in-window reaction notification feed (no device, code or provisioning).
    'notify.next', 'profiles.view', 'profiles.editView', 'profiles.editSave', 'profiles.pickPicture',
    'groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit',
    'groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave', 'groups.disband', 'groups.addCandidates', 'groups.addMembers',
    'call.status', 'call.place', 'call.accept', 'call.end', 'call.mute', 'call.peer',
    'calls.devices', 'calls.device', 'calls.allow', 'calls.choose']);
  assert.deepEqual(capabilities['settings.devices'], { request: {}, response: { schemaVersion: 'number', state: 'string', deviceName: 'string', remoteRevocationPending: 'boolean' } });
  assert.deepEqual(capabilities['unlink.confirm'], { request: {}, response: { schemaVersion: 'number', state: 'string' } });
  // The only link channels are this computer's own code (12.6); none takes input, so none could carry another device.
  // MSGR-16.4-DESKTOP's username.copyLink / username.resetLink name the USERNAME link (no device, code or provisioning), so they are left out.
  // Exactly two reviewed exemptions by NAME (MSGR-16.4-DESKTOP's opaque username link: no device credential crosses either), never a
  // namespace, so any later link / device / code channel still has to be reviewed here.
  // MSGR-16.12-DESKTOP adds one more reviewed exemption by NAME: about.openLink opens a fixed external web link (the AGPL text) by a
  // closed name; it takes no device, code or provisioning input and returns a flag.
  // MSGR-15.14-DESKTOP: calls.devices / calls.device list this computer's microphones, speakers and cameras by opaque refs (hardware, never a
  // linked device): two more reviewed exemptions by NAME.
  const usernameLinkChannels = ['username.copyLink', 'username.resetLink', 'about.openLink', 'calls.devices', 'calls.device'];
  assert.deepEqual(Object.keys(capabilities).filter((c) => /link|device|code|provision/i.test(c) && c !== 'voice.recordDevice' && !usernameLinkChannels.includes(c)), ['link.status', 'link.newCode', 'settings.devices', 'unlink.confirm']);
  for (const channel of ['settings.devices', 'unlink.confirm', 'link.newCode']) assert.deepEqual(capabilities[channel].request, {}, channel);
  assert.deepEqual(Object.keys(unlinkBoundaryModule), ['unlinkBoundary']);
});
test('AC3: settings.devices shows this computer only, read-only, with no id, credential or key', async () => {
  const h = await unlinkHarness();
  try {
    const handlers = boundaryFor(h);
    assert.deepEqual(Object.keys(handlers), ['settings.devices', 'unlink.confirm']); assert.equal(Object.isFrozen(handlers), true);
    const view = await call(handlers, 'settings.devices');
    assert.deepEqual(view, { schemaVersion: 1, state: 'linked', deviceName: 'Messenger Desktop', remoteRevocationPending: false });
    const text = JSON.stringify(view);
    for (const secret of [h.ctx.aci, String(h.ctx.deviceId), h.ctx.deviceAuth().password, h.ctx.identityKeyPair().toString('base64')]) {
      assert.ok(!text.includes(secret), 'no id or secret reaches the renderer');
    }
    for (const payload of [null, [], { deviceId: 3 }, { link: true }, 'x', undefined]) {
      await assert.rejects(call(handlers, 'settings.devices', payload), /^Error: capability refused$/);
      await assert.rejects(call(handlers, 'unlink.confirm', payload), /^Error: capability refused$/);
    }
    await assert.rejects(call(handlers, 'unlink.confirm', {}, 'https://evil.example/'), /^Error: capability refused$/);
    assert.equal(h.deletes.length + h.wipes.items.length, 0, 'a refused request never reaches the unlink');
    assert.equal((await call(boundaryFor(h, true), 'settings.devices')).remoteRevocationPending, true);
  } finally { await h.cleanup(); }
});
test('MSGR-11.114: dispatcher returns failed for an unlinked confirmation', async () => {
  const h = await unlinkHarness();
  try {
    const canary = { retained: 'unlink-dispatcher-canary' };
    await h.store().put('session', 'unlink-confirm-canary', canary);
    h.ports.context = () => ({ state: 'unlinked' });
    const handlers = unlinkBoundary({ context: () => h.ports.context(), unlink: () => h.service, pendingRevocation: async () => false });
    const before = await snapshotTree(h.s.dir), state = h.service.state();
    const pages = h.pages.map((page) => ({ url: page.url, loads: [...page.loads] }));
    const viewBefore = await call(handlers, 'settings.devices', {}, entry);
    assert.deepEqual(viewBefore, { schemaVersion: 1, state: 'unlinked', deviceName: '', remoteRevocationPending: false });
    assert.deepEqual(await within(call(handlers, 'unlink.confirm', {}, entry), 'dispatcher refused unlinked confirmation'),
      { schemaVersion: 1, state: 'failed' });
    assert.deepEqual(await call(handlers, 'settings.devices', {}, entry), viewBefore, 'the settings view is unchanged');
    assert.equal(h.service.state(), state, 'the service state is unchanged');
    assert.deepEqual(h.marks, [], 'no durable unlink marker');
    assert.deepEqual(h.deletes, [], 'no DELETE'); assert.deepEqual(h.probes, [], 'no probe');
    assert.deepEqual(h.wipes.items, [], 'no shared wipe'); assert.deepEqual(h.steps, [], 'no wipe steps');
    assert.deepEqual(h.authUse, [], 'no authenticated work'); assert.deepEqual(h.relinked.items, [], 'no relink');
    assert.deepEqual(h.pages.map((page) => ({ url: page.url, loads: [...page.loads] })), pages, 'no window reset');
    assert.deepEqual(h.store().get('session', 'unlink-confirm-canary'), canary, 'the canary remains readable');
    assert.deepEqual(await snapshotTree(h.s.dir), before, 'every stored byte is unchanged');
  } finally { h.service.stop(); await h.cleanup(); }
});
test('AC2: unlink.confirm through the production dispatcher revokes, runs the shared wipe and reports unlinked', async () => {
  const h = await unlinkHarness({ deleteStatus: 204 });
  try {
    const handlers = boundaryFor(h);
    assert.deepEqual(await call(handlers, 'unlink.confirm'), { schemaVersion: 1, state: 'unlinked' });
    assert.equal(h.deletes.length, 1); assert.deepEqual(h.wipes.items, [null]);
    await h.relinked.next(0, 'relinked');
    assert.deepEqual(await call(handlers, 'settings.devices'), { schemaVersion: 1, state: 'unlinked', deviceName: '', remoteRevocationPending: false });
  } finally { await h.cleanup(); }
});
test('AC2: in the production settings script, Cancel sends nothing and leaves the link and every stored byte intact', async () => {
  const h = await unlinkHarness();
  try {
    const handlers = boundaryFor(h);
    const before = await snapshotTree(h.s.dir);
    const ui = await loadSettingsUi((channel) => call(handlers, channel, {}));
    await ui.rendered(1); await drain();
    assert.equal(ui.nodes.devices.dataset.state, 'linked');
    assert.equal(ui.nodes['devices-name'].textContent, 'Messenger Desktop');
    assert.equal(ui.nodes['unlink-open'].hidden, false, 'Unlink this computer is offered while linked');
    assert.equal(ui.nodes['unlink-dialog'].hidden, true, 'the dialog starts closed');
    ui.click('unlink-open');
    assert.equal(ui.nodes['unlink-dialog'].hidden, false, 'the confirm dialog opens'); assert.equal(ui.nodes.devices.dataset.dialog, 'open');
    assert.equal(ui.focused.at(-1), 'unlink-cancel', 'focus lands on the safe choice');
    ui.click('unlink-cancel');
    assert.equal(ui.nodes['unlink-dialog'].hidden, true); assert.equal(ui.nodes.devices.dataset.dialog, 'closed');
    ui.click('unlink-open'); ui.fire('unlink-dialog', 'keydown', { key: 'Escape' });
    assert.equal(ui.nodes['unlink-dialog'].hidden, true, 'Escape cancels too');
    await drain();
    assert.deepEqual(ui.calls.map((c) => c.channel), ['settings.devices'], 'Cancel never reaches the main process');
    assert.equal(h.link().context().state, 'ready-for-initial-sync', 'still linked');
    assert.deepEqual(await snapshotTree(h.s.dir), before, 'the device store is byte-identical');
    assert.equal(h.deletes.length + h.wipes.items.length, 0);
  } finally { await h.cleanup(); }
});
test('AC2: in the production settings script, Confirm sends unlink.confirm once and the screen then reads unlinked', async () => {
  const h = await unlinkHarness();
  try {
    const handlers = boundaryFor(h);
    const ui = await loadSettingsUi((channel) => call(handlers, channel, {}));
    await ui.rendered(1);
    ui.click('unlink-open'); ui.click('unlink-confirm');
    assert.equal(ui.nodes['unlink-confirm'].disabled, true, 'no double submit while unlinking');
    assert.equal(ui.nodes['devices-status'].textContent, 'Unlinking this computer.');
    await ui.rendered(2);
    assert.deepEqual(ui.calls.map((c) => c.channel), ['settings.devices', 'unlink.confirm', 'settings.devices']);
    // The payloads come from the vm realm (another Object.prototype), so compare their serialized form.
    assert.deepEqual(ui.calls.map((c) => JSON.stringify(c.payload)), ['{}', '{}', '{}']);
    assert.equal(ui.nodes.devices.dataset.state, 'unlinked'); assert.equal(ui.nodes['unlink-open'].hidden, true);
    assert.equal(ui.nodes['unlink-dialog'].hidden, true);
    assert.equal(ui.nodes['devices-row'].hidden, true, 'MSGR-11.60: once unlinked, no This computer row is listed');
    assert.equal(h.deletes.length, 1); assert.deepEqual(h.wipes.items, [null]);
    await drain();
    assert.equal(ui.pending(), 1, 'unlinked again: polling resumes, so a new link in this window is shown');
  } finally { await h.cleanup(); }
});
// The main process never pushes to the renderer, so the screen polls settings.devices while not linked: a QR link in the
// running window, or a settings.devices call that lands before the real link flow is composed at startup, must not leave
// it stuck on "not linked" with no Unlink button. Time is controlled: the loader's fake setTimeout runs only on tick().
const view = (state) => ({ schemaVersion: 1, state, deviceName: state === 'linked' ? 'Messenger Desktop' : '', remoteRevocationPending: false });
test('AC2: linking while the settings screen is open shows the link and offers Unlink this computer without a restart', async () => {
  const ui = await loadSettingsUi(async (channel, n) => view(n === 1 ? 'unlinked' : 'linked'));
  await ui.rendered(1); await drain();
  assert.equal(ui.nodes.devices.dataset.state, 'unlinked'); assert.equal(ui.nodes['unlink-open'].hidden, true);
  assert.equal(ui.pending(), 1, 'one poll is armed while not linked');
  assert.ok(ui.timers[0].ms >= 500 && ui.timers[0].ms <= 2000, 'polled at about once a second');
  assert.equal(ui.tick(), 1); await ui.rendered(2);
  assert.equal(ui.nodes.devices.dataset.state, 'linked'); assert.equal(ui.nodes['unlink-open'].hidden, false);
  assert.equal(ui.nodes['devices-status'].textContent, 'This computer is linked to your phone.');
  assert.deepEqual(ui.calls.map((c) => c.channel), ['settings.devices', 'settings.devices']);
});
test('AC2: polling stops once linked (startup race), stops on an unavailable bridge, and never touches the dialog', async () => {
  const ui = await loadSettingsUi(async (channel, n) => view(n <= 2 ? 'unlinked' : 'linked'));
  await ui.rendered(1); await drain();
  assert.equal(ui.pending(), 1, 'only one poll is ever pending');
  ui.tick(); await ui.rendered(2); await drain();
  assert.equal(ui.pending(), 1, 'still not linked: the next poll is armed');
  ui.tick(); await ui.rendered(3); await drain();
  assert.equal(ui.nodes.devices.dataset.state, 'linked');
  assert.equal(ui.pending(), 0, 'linked is terminal: no timer left pending');
  assert.equal(ui.nodes['unlink-dialog'].hidden, true, 'a poll never opens the dialog');
  assert.equal(ui.calls.length, 3);
  const down = await loadSettingsUi(async () => { throw new Error('ipc down'); });
  await down.rendered(1); await drain();
  assert.equal(down.nodes.devices.dataset.state, 'unavailable'); assert.equal(down.pending(), 0, 'unavailable is terminal too');
  assert.equal(down.nodes['devices-row'].hidden, true, 'MSGR-11.60: an unavailable view lists no This computer row');
});
// MSGR-11.60-DESKTOP: the Linked devices list shows the This computer row only while this computer is linked. The
// vm harness measures the row's `hidden` property; the shipped CSS pin below is what makes it collapse for real,
// because `.devices-item { display: flex }` overrides the UA [hidden] default.
test('MSGR-11.60: an unlinked computer lists no This computer row on the first render', async () => {
  const ui = await loadSettingsUi(async () => view('unlinked'));
  await ui.rendered(1);
  assert.equal(ui.nodes.devices.dataset.state, 'unlinked');
  assert.equal(ui.nodes['devices-row'].hidden, true, 'no This computer row while unlinked');
  assert.equal(ui.nodes['devices-name'].textContent, '');
});
test('MSGR-11.60: a linked computer keeps the This computer row and its device name on the first render', async () => {
  const h = await unlinkHarness();
  try {
    const ui = await loadSettingsUi((channel) => call(boundaryFor(h), channel, {}));
    await ui.rendered(1);
    assert.equal(ui.nodes.devices.dataset.state, 'linked');
    assert.equal(ui.nodes['devices-row'].hidden, false, 'the This computer row is listed while linked');
    assert.equal(ui.nodes['devices-name'].textContent, 'Messenger Desktop');
  } finally { await h.cleanup(); }
});
test('MSGR-11.60: a poll that finds the computer linked shows the row; the earlier unlinked render hid it', async () => {
  const ui = await loadSettingsUi(async (channel, n) => view(n === 1 ? 'unlinked' : 'linked'));
  await ui.rendered(1); await drain();
  assert.equal(ui.nodes['devices-row'].hidden, true, 'first render: unlinked, no row');
  assert.equal(ui.tick(), 1, 'the armed poll fires'); await ui.rendered(2);
  assert.equal(ui.nodes.devices.dataset.state, 'linked');
  assert.equal(ui.nodes['devices-row'].hidden, false, 'subsequent render: linked, row shown');
  assert.equal(ui.nodes['devices-name'].textContent, 'Messenger Desktop');
});
test('MSGR-11.60: the shipped markup starts the row hidden and the shipped CSS really collapses a hidden row', async () => {
  const html = await readFile(new URL('../dist/renderer/index.html', import.meta.url), 'utf8');
  const start = html.indexOf('<section id="devices"');
  const region = html.slice(start, html.indexOf('</section>', start));
  assert.match(region, /<li\b[^>]*id="devices-row"[^>]*hidden>/, 'nothing claims membership before the first answer');
  const css = await readFile(new URL('../src/renderer/link.css', import.meta.url), 'utf8');
  assert.match(css, /\.devices-item\[hidden\] \{ display: none; \}/);
});
test('AC3: a remaining remote revocation is named on the settings screen', async () => {
  const ui = await loadSettingsUi(async () => ({ schemaVersion: 1, state: 'unlinked', deviceName: '', remoteRevocationPending: true }));
  await ui.rendered(1);
  assert.match(ui.nodes['devices-status'].textContent, /^This computer is not linked\. The server could not be told/);
});
test('AC3: Unlink from an unreadable store sends nothing, yet records the owed revocation and tells the user to finish it on the phone', async () => {
  const h = await unlinkHarness();
  try {
    // A tampered linked-device record: the store opens, but no device id or credential can be read from it.
    await h.s.store.put('protocol', 'linked-device', { format: 'tampered' });
    assert.equal(h.link().context().state, 'unreadable');
    const handlers = unlinkBoundary({ context: () => h.link().context(), unlink: () => h.service,
      pendingRevocation: () => readPendingRevocation(h.s.dir).then((pending) => pending !== null) });
    const ui = await loadSettingsUi((channel) => call(handlers, channel, {}));
    await ui.rendered(1);
    assert.equal(ui.nodes.devices.dataset.state, 'unreadable'); assert.equal(ui.nodes['unlink-open'].hidden, false);
    ui.click('unlink-open'); ui.click('unlink-confirm');
    await ui.rendered(2);
    assert.equal(h.deletes.length + h.probes.length, 0, 'no credential can be read, so nothing authenticated is sent');
    assert.deepEqual(h.wipes.items, ['unknown'], 'the shared wipe, told the remote revocation is owed for an unknown device id');
    await h.relinked.next(0, 'relinked');
    assert.deepEqual(await readPendingRevocation(h.s.dir), { deviceId: null }, 'the owed revocation is recorded, with no id to hold');
    assert.deepEqual(JSON.parse(await readFile(join(h.s.dir, pendingRevocationFile), 'utf8')), { format: 'msgr-pending-revocation/1', deviceId: null });
    assert.equal(ui.nodes.devices.dataset.state, 'unlinked');
    assert.match(ui.nodes['devices-status'].textContent, /^This computer is not linked\. .*also remove this computer from Linked devices on your phone\.$/);
  } finally { await h.cleanup(); }
});
test('AC3: the settings markup lists this computer read-only and holds no link-another-device control or input', async () => {
  const html = await readFile(new URL('../dist/renderer/index.html', import.meta.url), 'utf8');
  const start = html.indexOf('<section id="devices"');
  assert.ok(start > 0, 'the Linked devices region is in the BUILT entrypoint');
  const region = html.slice(start, html.indexOf('</section>', start));
  assert.match(region, /<h2 id="devices-title">Linked devices<\/h2>/);
  assert.deepEqual([...region.matchAll(/<button\b[^>]*id="([^"]+)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]),
    [['unlink-open', 'Unlink this computer'], ['unlink-cancel', 'Cancel'], ['unlink-confirm', 'Unlink']]);
  assert.doesNotMatch(region, /<input\b|<textarea\b|<select\b|contenteditable|<form\b|<a\b/i);
  assert.doesNotMatch(region, /link a (new )?device|scan|link code|add device/i);
  assert.match(region, /<div id="unlink-dialog"[^>]*role="alertdialog"[^>]*hidden>/);
  // An inline panel without a focus trap must not claim modality: aria-modal would hide the still-reachable page controls.
  assert.doesNotMatch(region, /aria-modal/);
  assert.match(html, /<script src="\.\/settings\.js" defer><\/script>/);
  const ui = await readFile(new URL('../src/renderer/settings.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|prompt\(/);
  assert.deepEqual([...ui.matchAll(/invoke\('([^']+)', (\{\})\)/g)].map((m) => [m[1], m[2]]), [['settings.devices', '{}'], ['unlink.confirm', '{}']]);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});
test('the Linked devices surface takes every visual value from tokens.css through link.css, the screen\'s one theme file', async () => {
  const css = await readFile(new URL('../src/renderer/link.css', import.meta.url), 'utf8');
  const tokens = await readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('.devices {'));
  assert.ok(block.length > 0 && block.includes('.unlink-dialog'));
  assert.doesNotMatch(block, /#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(|font-family:(?!\s*var\()/, 'no literal color or font');
  for (const [, name] of block.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(tokens.includes(`${name}: `) || css.includes(`${name}: `), name);
});
