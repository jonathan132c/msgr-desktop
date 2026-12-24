// MSGR-16.6-DESKTOP: the notification-content setting's IPC surface through the REAL dispatcher and registry (dist/main/security.js) and its
// ONE stored record, over the production message path (fixtures/messages/harness.mjs, the same composeNotifications main.ts calls): the
// closed shapes and copy, the per-computer sealed record that is never synced and fails closed when off-schema, persistence across a relaunch
// over the same encrypted store, and the app-lock gate that refuses a change while locked. Every negative has a positive control.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lockHarness } from './fixtures/app-lock/harness.mjs';
import { messagesFixture } from './fixtures/messages/harness.mjs';
import { ALICE, aliceSays, relayPuts, shown } from './fixtures/notifications/peers.mjs';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';

// Loaded tolerantly (the retained pre-fix run, a base with no notification settings, fails each test on its own missing behavior).
const { levelLabelsText, levelsText, notificationCapabilities, stateNotes } = await import('../dist/main/notification-security.js').catch(() => ({ notificationCapabilities: {}, stateNotes: {} }));

const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
const RECORD = ['inbox', 'notification-content'];
const channels = ['notifications.status', 'notifications.set'];

test('MSGR-16.6 AC1 settings: both channels are registered with the reviewed shapes, on the preload allowlist, and carry no name, text, id or key', async () => {
  assert.deepEqual(Object.keys(notificationCapabilities), channels);
  for (const channel of channels) assert.equal(capabilities[channel], notificationCapabilities[channel], channel);
  assert.deepEqual(Object.keys(capabilities['notifications.status'].request), []); assert.deepEqual(Object.keys(capabilities['notifications.set'].request), ['level']);
  const secrets = /aci|name|text|body|title|ref|id\b|key|token|number|hash/i;
  for (const channel of channels) for (const spec of [capabilities[channel].request, capabilities[channel].response]) assert.doesNotMatch(Object.keys(spec).join(' '), secrets, channel);
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  for (const channel of channels) assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`), `${channel} is on the preload allowlist`);
  assert.doesNotMatch(preload, /Notification/, 'the renderer holds no notification API');
});

test('MSGR-16.6 AC1 settings: a level outside the closed list, a field on status, a missing or extra field are refused whole as malformed-request; each closed level is accepted', () => {
  for (const level of ['nameAndMessage', 'name', 'nothing']) assert.equal(validateCapabilityRequest('notifications.set', { level }).ok, true, level);
  for (const bad of [{ level: 'everything' }, { level: '' }, { level: 'NAME' }, { level: 1 }, { level: null }, {}, { level: 'name', title: 'x' }, { level: 'name', body: 'a body' }]) {
    assert.deepEqual(validateCapabilityRequest('notifications.set', bad), { ok: false, reason: 'malformed-request' }, JSON.stringify(bad));
  }
  assert.equal(validateCapabilityRequest('notifications.status', {}).ok, true);
  assert.deepEqual(validateCapabilityRequest('notifications.status', { level: 'name' }), { ok: false, reason: 'malformed-request' });
});

test('MSGR-16.6 AC1 settings: the responses carry only main\'s closed copy; the dispatcher refuses any other label, state, level or field', async () => {
  const good = { schemaVersion: 1, level: 'name', levels: levelsText, labels: levelLabelsText, state: 'ready', note: '' };
  const serve = (channel, answer, payload = {}) => call({ [channel]: () => answer }, channel, payload);
  assert.deepEqual({ ...(await serve('notifications.status', good)) }, good, 'positive control');
  for (const bad of [{ ...good, labels: 'Everything\nName only\nNothing' }, { ...good, levels: 'name nothing' }, { ...good, level: 'loud' }, { ...good, state: 'broken' }, { ...good, note: 'free text' },
    { ...good, state: 'unavailable', note: '' }, { ...good, title: 'Alice' }, { ...good, schemaVersion: 2 }]) await assert.rejects(serve('notifications.status', bad), /capability refused/, JSON.stringify(bad));
  assert.deepEqual({ ...(await serve('notifications.status', { ...good, state: 'unavailable', note: stateNotes.unavailable })) }.state, 'unavailable');
  const set = { schemaVersion: 1, done: true, state: 'saved' };
  assert.deepEqual({ ...(await serve('notifications.set', set, { level: 'name' })) }, set, 'positive control');
  for (const bad of [{ ...set, state: 'unchanged-ish' }, { ...set, done: false }, { ...set, state: 'unavailable' }, { ...set, note: 'x' }]) await assert.rejects(serve('notifications.set', bad, { level: 'name' }), /capability refused/, JSON.stringify(bad));
});

test('MSGR-16.6 AC1 settings: the level is ONE sealed per-computer record {format, level}: absent reads the default, a set persists, the same value is `unchanged`, nothing is synced, and a relaunch over the same store reads it back', async () => {
  const f = await messagesFixture({ notifications: true });
  let g = null;
  try {
    assert.equal(f.h.store().get(...RECORD), undefined, 'absent before any choice');
    assert.equal((await f.call('notifications.status')).level, 'nameAndMessage');
    const puts = relayPuts(f), account = f.h.accountPuts();
    assert.deepEqual({ ...(await f.call('notifications.set', { level: 'name' })) }, { schemaVersion: 1, done: true, state: 'saved' });
    assert.deepEqual(f.h.store().get(...RECORD), { format: 'msgr-notification-content/1', level: 'name' }, 'exactly {format, level}');
    assert.deepEqual({ ...(await f.call('notifications.set', { level: 'name' })) }, { schemaVersion: 1, done: true, state: 'unchanged' });
    await f.settled('set');
    assert.deepEqual([relayPuts(f), f.h.accountPuts()], [puts, account], 'never synced: no relay request, no account-state write');
    g = await f.relaunch();
    assert.deepEqual(g.h.store().get(...RECORD), { format: 'msgr-notification-content/1', level: 'name' }, 'the same sealed record after a relaunch');
    assert.equal((await g.call('notifications.status')).level, 'name');
    await aliceSays(g, 'after the relaunch');
    assert.deepEqual(shown(g), [{ title: ALICE, body: 'New message' }], 'and the restored level governs what is shown');
  } finally { await (g ?? f).cleanup(); }
});

test('MSGR-16.6 AC1 settings: an OFF-SCHEMA record fails toward privacy (`nothing`, unavailable), is NEVER overwritten, and a notification then says only "Messenger"; a valid record is the control', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    for (const bad of [{ format: 'msgr-notification-content/2', level: 'name' }, { format: 'msgr-notification-content/1', level: 'loud' }, { format: 'msgr-notification-content/1', level: 'name', extra: 1 }, 'name', null, []]) {
      await f.h.store().put(...RECORD, bad);
      const status = await f.call('notifications.status');
      assert.deepEqual([status.level, status.state, status.note], ['nothing', 'unavailable', stateNotes.unavailable], JSON.stringify(bad));
      assert.deepEqual({ ...(await f.call('notifications.set', { level: 'nameAndMessage' })) }, { schemaVersion: 1, done: false, state: 'unavailable' });
      assert.deepEqual(f.h.store().get(...RECORD), bad, 'never overwritten');
    }
    await aliceSays(f, 'private text');
    assert.deepEqual(shown(f), [{ title: 'Messenger', body: 'New message' }], 'fail closed: the generic copy');
    await f.h.store().put(...RECORD, { format: 'msgr-notification-content/1', level: 'name' });
    assert.equal((await f.call('notifications.status')).state, 'ready', 'control: a valid record is ready again');
    assert.deepEqual({ ...(await f.call('notifications.set', { level: 'nameAndMessage' })) }, { schemaVersion: 1, done: true, state: 'saved' });
  } finally { await f.cleanup(); }
});

test('MSGR-16.6 AC1 settings (R3): while the app is locked notifications.set is refused before its handler runs (the gate), and unlocked it works', async () => {
  const f = await messagesFixture({ notifications: true }), lh = lockHarness();
  try {
    const gated = lh.app.gate(f.handlers);
    await lh.begin();
    assert.equal((await gated['notifications.set']({ level: 'name' })).done, true, 'control: unlocked');
    lh.lock.lockNow('manual');
    await assert.rejects(gated['notifications.set']({ level: 'nothing' }), /capability refused/);
    await assert.rejects(gated['notifications.status']({}), /capability refused/);
    assert.equal(f.h.store().get(...RECORD).level, 'name', 'the record is unchanged');
  } finally { await f.cleanup(); }
});
