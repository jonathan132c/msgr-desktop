// MSGR-16.2-DESKTOP: the app lock's IPC surface through the REAL dispatcher and registry (dist/main/security.js), and the ONE gate that
// renderer IPC cannot bypass. Every channel is enumerated from the registry, so one added later is covered by the gate test automatically.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lockHarness } from './fixtures/app-lock/harness.mjs';
import { loadModule } from './fixtures/protection/hosts.mjs';
import { callWindowChannels, mayCallWindowSender } from '../dist/main/call-security.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { createReactionNotifier } from '../dist/main/reaction-notify.js';

// Tolerant loads: the retained pre-fix run (a base with no app lock) fails each test on its own missing behavior, not one load error.
const { appLockCapabilities, availabilityNotes, lockLabel, lockPresetLabelsText, lockPresetsText, setNotes, unlockNotes } = (await loadModule('app-lock-security')) ?? {};
const lockOpenChannels = ['lock.status', 'lock.unlock', 'lock.now'];
const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedRecord: true, trustedCall: true });
const all = Object.keys(capabilities);
const content = all.filter((c) => !lockOpenChannels.includes(c));
/** A handler table over EVERY registry channel; each handler records that it ran. */
const everyChannel = () => { const ran = []; return { ran, table: Object.fromEntries(all.map((c) => [c, async () => { ran.push(c); return { marker: c }; }])) }; };

test('MSGR-16.2 AC2 credential: the four lock channels are registered with the reviewed shapes, and lock.unlock takes NO field at all', async () => {
  assert.deepEqual(Object.keys(appLockCapabilities), ['lock.status', 'lock.now', 'lock.unlock', 'lock.set']);
  for (const channel of Object.keys(appLockCapabilities)) assert.equal(capabilities[channel], appLockCapabilities[channel], channel);
  assert.deepEqual(Object.keys(capabilities['lock.unlock'].request), []); assert.deepEqual(Object.keys(capabilities['lock.status'].request), []); assert.deepEqual(Object.keys(capabilities['lock.now'].request), []);
  assert.deepEqual(Object.keys(capabilities['lock.set'].request), ['enabled', 'idleMinutes']);
  assert.deepEqual([...(await loadModule('app-lock')).lockOpenChannels], lockOpenChannels, 'the gate leaves exactly these three open');
  for (const channel of lockOpenChannels) assert.ok(Object.hasOwn(capabilities, channel), `${channel} is a registry channel (an unknown channel is refused as unknown-capability)`);
});

test('MSGR-16.2 AC2 credential: no password, result, nonce, method, key or timestamp is accepted from the renderer, and none is in any response shape', () => {
  assert.equal(validateCapabilityRequest('lock.unlock', {}).ok, true);
  for (const forged of [{ password: 'hunter2' }, { result: { kind: 'authenticated' } }, { sessionNonce: 'a'.repeat(24) }, { method: 'touch-id' }, { at: 1 }, { source: 'native' }, { kind: 'authenticated', source: 'native', sessionNonce: 'x' }]) {
    assert.deepEqual(validateCapabilityRequest('lock.unlock', forged), { ok: false, reason: 'malformed-request' }, JSON.stringify(forged));
    assert.deepEqual(validateCapabilityRequest('lock.now', forged), { ok: false, reason: 'malformed-request' });
    assert.deepEqual(validateCapabilityRequest('lock.status', forged), { ok: false, reason: 'malformed-request' });
  }
  assert.equal(validateCapabilityRequest('lock.set', { enabled: true, idleMinutes: 15 }).ok, true);
  for (const bad of [{ enabled: true, idleMinutes: 7 }, { enabled: true, idleMinutes: '5' }, { enabled: 'yes', idleMinutes: 5 }, { enabled: true }, { enabled: true, idleMinutes: 5, password: 'x' }, { enabled: true, idleMinutes: 0 }, { enabled: true, idleMinutes: NaN }]) {
    assert.deepEqual(validateCapabilityRequest('lock.set', bad), { ok: false, reason: 'malformed-request' }, JSON.stringify(bad));
  }
  const secrets = /pass|secret|nonce|token|key|credential|\bat\b|time|method|result/i;
  for (const channel of Object.keys(appLockCapabilities)) for (const spec of [capabilities[channel].request, capabilities[channel].response]) assert.doesNotMatch(Object.keys(spec).join(' '), secrets, channel);
});

test('MSGR-16.2 AC2 credential: the responses carry closed main-process copy, and the dispatcher refuses any other text, field or state', async () => {
  const h = lockHarness(), table = h.app.boundary;
  const status = await call(table, 'lock.status', {});
  assert.deepEqual({ ...status }, { schemaVersion: 1, state: 'unlocked', armed: true, enabled: true, idleMinutes: 5, presets: lockPresetsText, presetLabels: lockPresetLabelsText, label: lockLabel(5),
    hint: 'Ask for Touch ID to reopen', availability: 'ready', note: '', reason: 'none', revision: 0 });
  assert.deepEqual(await call(table, 'lock.now', {}), { schemaVersion: 1, locked: true });
  const locked = await call(table, 'lock.status', {}); assert.equal(locked.state, 'locked'); assert.equal(locked.reason, 'manual');
  assert.deepEqual({ ...(await call(table, 'lock.unlock', {})) }, { schemaVersion: 1, state: 'unlocked', reason: 'none', note: '' });
  h.prompt.mode = 'cancel'; await call(table, 'lock.now', {});
  assert.deepEqual({ ...(await call(table, 'lock.unlock', {})) }, { schemaVersion: 1, state: 'locked', reason: 'cancelled', note: unlockNotes.cancelled });
  const refuse = async (channel, answer) => assert.rejects(call({ [channel]: () => answer }, channel, channel === 'lock.set' ? { enabled: true, idleMinutes: 5 } : {}), /capability refused/, `${channel} ${JSON.stringify(answer)}`);
  await refuse('lock.status', { ...status, nonce: 'abc' }); await refuse('lock.status', { ...status, note: 'free text' }); await refuse('lock.status', { ...status, label: 'Lock after 7 minutes idle' });
  await refuse('lock.status', { ...status, armed: false }); await refuse('lock.status', { ...status, availability: 'ready', enabled: false, armed: true }); await refuse('lock.status', { ...status, idleMinutes: 7 });
  await refuse('lock.status', { ...status, state: 'locked' }); await refuse('lock.status', { ...status, schemaVersion: 2 });
  await refuse('lock.unlock', { schemaVersion: 1, state: 'unlocked', reason: 'cancelled', note: unlockNotes.cancelled }); await refuse('lock.unlock', { schemaVersion: 1, state: 'locked', reason: 'none', note: '' });
  await refuse('lock.unlock', { schemaVersion: 1, state: 'locked', reason: 'cancelled', note: 'Wrong password' }); await refuse('lock.unlock', { schemaVersion: 1, state: 'locked', reason: 'cancelled', note: unlockNotes.cancelled, sessionNonce: 'x' });
  await refuse('lock.set', { schemaVersion: 1, done: true, state: 'unconfirmed', note: setNotes.unconfirmed }); await refuse('lock.set', { schemaVersion: 1, done: true, state: 'saved', note: 'ok' });
  await refuse('lock.now', { schemaVersion: 1, locked: true, extra: 1 }); await refuse('lock.now', { schemaVersion: 1, locked: 'yes' });
  assert.equal(availabilityNotes.ready, ''); assert.match(availabilityNotes.uncertified, /not yet verified/);
});

test('MSGR-16.2 AC1 hidden: while locked EVERY registry channel except lock.status / lock.unlock / lock.now is refused before its handler runs; unlocked, every one answers unchanged', async () => {
  const h = lockHarness(), { ran, table } = everyChannel(), gated = h.app.gate(table);
  assert.deepEqual(Object.keys(gated), Object.keys(table), 'the same channels'); assert.equal(Object.isFrozen(gated), true);
  for (const channel of lockOpenChannels) assert.equal(gated[channel], table[channel], `${channel} is passed through untouched`);
  for (const channel of content) assert.deepEqual(await gated[channel]({}), { marker: channel }, `${channel} unlocked: identical answer`);
  assert.deepEqual(ran.splice(0), content);
  h.lock.lockNow('manual');
  for (const channel of content) await assert.rejects(gated[channel]({}), /capability refused/, `${channel} refused while locked`);
  assert.deepEqual(ran, [], 'no handler ran');
  for (const channel of lockOpenChannels) assert.deepEqual(await gated[channel]({}), { marker: channel });
  for (const named of ['chats.list', 'drafts.get', 'messages.open', 'messages.list', 'search.run', 'attachments.thumbnail', 'attachments.image', 'voice.play', 'viewOnce.open', 'notify.next', 'profiles.view',
    'call.status', 'voice.recordStart', 'call.place', 'calls.allow', 'lock.set']) { assert.ok(content.includes(named), `${named} is a gated channel`); }
});

test('MSGR-16.2 AC1 hidden: a handler that was running when the lock engaged answers nothing (its content never crosses)', async () => {
  const h = lockHarness(); let finish;
  const gated = h.app.gate({ 'chats.list': () => new Promise((resolve) => { finish = () => resolve({ rows: 'private' }); }) });
  const pending = gated['chats.list']({}); h.lock.lockNow('manual'); finish();
  await assert.rejects(pending, /capability refused/);
});

test('MSGR-16.2 AC2 forged: through the real dispatcher a locked app answers nothing but lock.* (the trusted routes too), and a forged lock.unlock payload is refused whole', async () => {
  const h = lockHarness(), served = { 'boundary.status': async () => ({ schemaVersion: 1, boundary: 'native-stub' }), ...h.app.boundary };
  const gated = h.app.gate(served);
  assert.deepEqual(await call(gated, 'boundary.status', {}), { schemaVersion: 1, boundary: 'native-stub' });
  h.lock.lockNow('manual');
  await assert.rejects(call(gated, 'boundary.status', {}), /capability refused/);
  for (const channel of ['voice.recordStart', 'call.place', 'calls.allow']) await assert.rejects(call(gated, channel, {}), /capability refused/, channel);
  await assert.rejects(call(gated, 'lock.unlock', { password: 'x' }), /capability refused/);
  await assert.rejects(call(gated, 'lock.unlock', { result: { kind: 'authenticated', source: 'native', sessionNonce: 'n', at: Date.now() } }), /capability refused/);
  await assert.rejects(call(gated, 'lock.set', { enabled: false, idleMinutes: 5 }), /capability refused/, 'a locked app cannot be switched off over IPC');
  assert.equal(h.lock.locked(), true); assert.equal(h.prompt.calls.length, 0, 'a forged call never reached the OS prompt');
  assert.equal((await call(gated, 'lock.status', {})).state, 'locked');
});

test('MSGR-16.2 AC2 forged: nothing a renderer can invoke releases the lock except lock.unlock with an allowed native result (not lock.now, not lock.set, not lock.status)', async () => {
  const h = lockHarness({ prompt: 'cancel' }), gated = h.app.gate({ ...h.app.boundary });
  h.lock.lockNow('manual');
  await call(gated, 'lock.now', {}); await call(gated, 'lock.status', {}); await assert.rejects(call(gated, 'lock.set', { enabled: false, idleMinutes: 5 }), /capability refused/);
  assert.equal(h.lock.locked(), true);
  assert.equal((await call(gated, 'lock.unlock', {})).state, 'locked'); assert.equal(h.lock.locked(), true);
  h.prompt.mode = 'ok'; assert.equal((await call(gated, 'lock.unlock', {})).state, 'unlocked');
});

test('MSGR-16.2 AC2 forged: the call window\'s sender may use lock.status / lock.unlock / lock.now only, and its preload lists exactly those; the workspace preload lists all four', async () => {
  for (const channel of ['lock.status', 'lock.unlock', 'lock.now']) { assert.equal(mayCallWindowSender(channel), true, channel); assert.ok(callWindowChannels.includes(channel)); }
  assert.equal(mayCallWindowSender('lock.set'), false); assert.equal(mayCallWindowSender('chats.list'), false);
  const callPreload = await readFile(new URL('../src/preload/call-window.cjs', import.meta.url), 'utf8'), workspace = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  const listed = (text) => [...text.matchAll(/'(lock\.[a-zA-Z]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(listed(callPreload), ['lock.now', 'lock.status', 'lock.unlock']); assert.deepEqual(listed(workspace), ['lock.now', 'lock.set', 'lock.status', 'lock.unlock']);
  assert.doesNotMatch(callPreload + workspace, /ipcRenderer\.on\(/, 'no listener: the lock signal is a fixed script main runs in the page');
});

test('MSGR-16.2 AC1 hidden: a locked app\'s reaction notification names nothing: title "Messenger", body "New message", with a positive control unlocked', () => {
  const sent = [];
  const member = { id: 'conv-1', aci: 'alice-aci', row: { kind: 'direct', ref: 'a'.repeat(32), title: 'Alice Liddell' } };
  const make = (generic) => createReactionNotifier({ members: () => [member], history: () => ({ quotable: () => ({ id: 'own-aci:5', messageRef: 'm'.repeat(32), outgoing: true, system: null }) }),
    attachmentKind: () => null, muted: () => false, focused: () => false, notify: (title, body) => { sent.push({ title, body }); }, generic });
  const doc = { v: 1, kind: 'reaction', timestamp: 9, targetTimestamp: 5, targetAuthorAci: 'own-aci', emoji: '👍', remove: false };
  make(() => false).reacted('conv-1', 'alice-aci', 'own-aci', doc, 'applied');
  make(() => true).reacted('conv-1', 'alice-aci', 'own-aci', doc, 'applied');
  make(() => { throw new Error('no lock state'); }).reacted('conv-1', 'alice-aci', 'own-aci', doc, 'applied');
  assert.deepEqual(sent, [{ title: 'Alice Liddell', body: 'Alice Liddell liked your comment' }, { title: 'Messenger', body: 'New message' }, { title: 'Messenger', body: 'New message' }]);
});
