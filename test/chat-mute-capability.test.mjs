// MSGR-16.7-DESKTOP: the registry, preload and composition pins of chats.mute / chats.setMute and the REQUIRED chats.list `notify` word, whole-call
// refusals through the production dispatcher, and the blackboard proposal contracts/msgr-16-7-desktop.yaml against the PRODUCTION codecs
// (dist/main/account-sync-codec.js muteWire / muteEnums / muteOptional / muteNullable for the proposed msgr-linked-conversation-mute-v1, and
// dist/main/messages-codec.js mentionsWire / mentionsOptional for the consumed text `mentions`): every field / wire fact is the codec's exported
// name, optionality, nullability and exact enum spelling, the published MSGR-7.5-IOS inventory stays exactly as transcribed, and the renderer
// holds no mute authority beyond the two channels. Pre-fix red run: fixtures/notifications/retained/msgr-16-7-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateWire, muteEnums, muteKinds, muteNullable, muteOptional, muteWire } from '../dist/main/account-sync-codec.js';
import { accountReducers } from '../dist/main/account-sync-reducers.js';
import { mentionsOptional, mentionsWire } from '../dist/main/messages-codec.js';
import { muteCapabilities, notifyWords, presetLabelsText, presetsText } from '../dist/main/chat-mute-security.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { messagesFixture } from './fixtures/messages/harness.mjs';
import { ALICE, aliceSays, rowOf, shown } from './fixtures/notifications/peers.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';
import { assertPreloadRun, assertRegistryRun } from './capability-pin.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const record = parseYamlSubset(await read('contracts/msgr-16-7-desktop.yaml'));
const entry = 'file:///app/dist/renderer/index.html';
const call = (handlers, channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
const channels = ['chats.mute', 'chats.setMute'];
const REF = 'a'.repeat(32);

test('MSGR-16.7 registry: both channels are registered with the reviewed shapes, on the preload allowlist, composed in main.ts, and carry no aci, group id, conversation id, time or key', async () => {
  assertRegistryRun(capabilities, channels);
  for (const channel of channels) assert.equal(capabilities[channel], muteCapabilities[channel], channel);
  assert.deepEqual(Object.keys(capabilities['chats.mute'].request), ['ref']);
  assert.deepEqual(Object.keys(capabilities['chats.setMute'].request), ['ref', 'preset', 'mentionsOnly']);
  const secrets = /aci|group|conversation|until|time|key|token|number|hash|name/i;
  for (const channel of channels) for (const spec of [capabilities[channel].request, capabilities[channel].response]) assert.doesNotMatch(Object.keys(spec).join(' '), secrets, channel);
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assertPreloadRun(preload, channels);
  assert.match(main, /\.\.\.chatMute\.boundary/);
  assert.match(main, /chatNotify: \(member\) => chatMute\.notify\(member\)/, 'the notifiers read the same rule');
  assert.match(main, /messageNotify: \(c, a, t, m\) => notes\.messages\.received\(c, a, t, m\)/, 'the valid-mention bit reaches the notifier');
  assert.doesNotMatch(preload, /Notification/, 'the renderer holds no notification API');
});

test('MSGR-16.7 registry: chats.list carries the REQUIRED closed word `notify`; a missing or off-list word is refused whole', async () => {
  assert.equal(capabilities['chats.list'].response.notify, 'string');
  assert.deepEqual([...notifyWords], ['all', 'mentions', 'muted']);
  const row = { schemaVersion: 1, found: true, ref: REF, title: 'T', kind: 'direct', onTop: false, timeLabel: '', unreadCount: 0, mentioned: false, draftPreview: '', activity: 0, composing: false,
    composingPhrase: '', verified: false, allowsShots: false, locked: false, notify: 'all' };
  const serve = (answer) => call({ 'chats.list': () => answer }, 'chats.list', { index: 0 });
  assert.deepEqual({ ...(await serve(row)) }, row, 'positive control');
  for (const notify of ['mentions', 'muted']) assert.equal((await serve({ ...row, notify })).notify, notify);
  for (const bad of [{ ...row, notify: 'quiet' }, { ...row, notify: '' }, { ...row, notify: 1 }, (({ notify, ...rest }) => rest)(row)]) await assert.rejects(serve(bad), /capability refused/, JSON.stringify(bad));
});

test('MSGR-16.7 requests: only an opaque row ref and a closed preset (or `keep`) are accepted; anything else is refused whole', () => {
  for (const preset of ['off', '1h', '8h', '1d', '7d', 'always', 'keep']) assert.equal(validateCapabilityRequest('chats.setMute', { ref: REF, preset, mentionsOnly: false }).ok, true, preset);
  for (const bad of [{ ref: REF, preset: '2h', mentionsOnly: false }, { ref: REF, preset: 3600000, mentionsOnly: false }, { ref: REF, preset: 'always', mentionsOnly: 'yes' }, { ref: 'nope', preset: 'off', mentionsOnly: false },
    { ref: REF, preset: 'off', mentionsOnly: false, until: 5 }, { ref: REF, preset: 'off' }, { preset: 'off', mentionsOnly: false }, { ref: REF.toUpperCase(), preset: 'off', mentionsOnly: false }]) {
    assert.deepEqual(validateCapabilityRequest('chats.setMute', bad), { ok: false, reason: 'malformed-request' }, JSON.stringify(bad));
  }
  assert.equal(validateCapabilityRequest('chats.mute', { ref: REF }).ok, true);
  for (const bad of [{ ref: '' }, { ref: 'x'.repeat(32) }, { ref: REF, extra: 1 }, {}]) assert.deepEqual(validateCapabilityRequest('chats.mute', bad), { ok: false, reason: 'malformed-request' }, JSON.stringify(bad));
});

test('MSGR-16.7 responses: the dispatcher refuses any word, label, sentence, list or field main does not own', async () => {
  const status = { schemaVersion: 1, found: true, kind: 'group', state: 'off', mentionsOnly: true, mentionsAllowed: true, settable: true, label: 'Mute notifications…', value: 'Mentions only', presets: presetsText, presetLabels: presetLabelsText };
  const serve = (channel, answer, payload) => call({ [channel]: () => answer }, channel, payload);
  assert.deepEqual({ ...(await serve('chats.mute', status, { ref: REF })) }, status, 'positive control');
  assert.equal((await serve('chats.mute', { ...status, kind: 'direct', mentionsOnly: false, mentionsAllowed: false, state: 'timed', label: 'Unmute notifications', value: 'Muted until 14:05' }, { ref: REF })).value, 'Muted until 14:05');
  for (const bad of [{ ...status, kind: 'direct' }, { ...status, mentionsAllowed: false }, { ...status, label: 'Silence it' }, { ...status, value: 'Muted forever' }, { ...status, value: 'Muted until ' }, { ...status, state: 'paused' },
    { ...status, presets: 'off 1h' }, { ...status, presetLabels: 'a\nb' }, { ...status, schemaVersion: 2 }, { ...status, until: 123 }, { ...status, kind: 'request' }, { ...status, mentionsOnly: 'true' }]) {
    await assert.rejects(serve('chats.mute', bad, { ref: REF }), /capability refused/, JSON.stringify(bad));
  }
  const none = { schemaVersion: 1, found: false, kind: '', state: 'off', mentionsOnly: false, mentionsAllowed: false, settable: false, label: '', value: '', presets: '', presetLabels: '' };
  assert.equal((await serve('chats.mute', none, { ref: REF })).found, false);
  await assert.rejects(serve('chats.mute', { ...none, value: 'All messages' }, { ref: REF }), /capability refused/, 'a found:false form is wholly empty');
  const set = { schemaVersion: 1, done: true, state: 'applied', announcement: 'Notification setting saved.' }, payload = { ref: REF, preset: 'off', mentionsOnly: false };
  assert.deepEqual({ ...(await serve('chats.setMute', set, payload)) }, set, 'positive control');
  assert.equal((await serve('chats.setMute', { schemaVersion: 1, done: false, state: 'unsupported', announcement: '' }, payload)).state, 'unsupported');
  for (const bad of [{ ...set, announcement: 'Muted for 1 hour' }, { ...set, done: false }, { ...set, state: 'unsupported' }, { ...set, state: 'maybe' }, { ...set, announcement: '' },
    { schemaVersion: 1, done: false, state: 'unavailable', announcement: 'x' }, { ...set, until: 5 }]) await assert.rejects(serve('chats.setMute', bad, payload), /capability refused/, JSON.stringify(bad));
});

test('MSGR-16.7 composition: through the production dispatcher a forged ref refuses nothing it should answer empty, and the real answers satisfy the validator', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const unknown = await f.call('chats.mute', { ref: REF });
    assert.deepEqual([unknown.found, unknown.value, unknown.presets], [false, '', '']);
    const set = await f.call('chats.setMute', { ref: REF, preset: 'always', mentionsOnly: false });
    assert.deepEqual([set.done, set.state, set.announcement], [false, 'unavailable', '']);
    await assert.rejects(f.call('chats.setMute', { ref: await f.ref(ALICE), preset: 'always', mentionsOnly: false, until: 1 }), /capability refused/);
    await assert.rejects(f.call('chats.mute', { ref: await f.ref(ALICE) }, 'https://example.com/'), /capability refused/, 'a foreign sender');
    assert.equal((await rowOf(f, ALICE)).notify, 'all', 'control: nothing changed');
    await aliceSays(f, 'still alerts');
    assert.equal(shown(f).length, 1);
    const status = await f.call('chats.mute', { ref: await f.ref(ALICE) });
    assert.deepEqual([status.found, status.kind, status.state, status.value, status.label, status.settable, status.presets, status.presetLabels],
      [true, 'direct', 'off', 'All messages', 'Mute notifications…', true, 'off 1h 8h 1d 7d always', 'Unmute\nMute for 1 hour\nMute for 8 hours\nMute for 1 day\nMute for 7 days\nAlways']);
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 contract: the proposal exposes msgr-linked-conversation-mute-v1 (mock) and owns exactly chats.mute / chats.setMute', () => {
  assert.equal(record.key, 'MSGR-16.7-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: channels, registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes.map((e) => [e.name, e.type]), [['msgr-linked-conversation-mute-v1', 'mock']]);
  for (const fact of ['accountSync', 'rows', 'notifications', 'mentionsProducer', 'phoneTranscription', 'designArtboard', 'deferredObservations', 'namedGaps']) assert.ok(record.prerequisites[fact], fact);
  assert.match(record.prerequisites.deferredObservations, /NOT passed/);
  assert.match(record.consumes.textMentions, /MSGR-6\.2-ANDROID|mentions/);
});

test('MSGR-16.7 contract: every field/wire fact is the production decoder\'s exported name, nullability, optionality and enum spelling', () => {
  const { spec } = record.exposes[0];
  assert.deepEqual(spec.fields, Object.keys(muteWire));
  assert.deepEqual(Object.keys(spec.wire), spec.fields, 'one wire entry per field, in order');
  for (const field of spec.fields) {
    const w = spec.wire[field];
    assert.equal(w.name, muteWire[field], `${field}: serialized name`);
    assert.equal(w.nullable, muteNullable.includes(field), `${field}: nullable`);
    assert.equal(w.optional, muteOptional.includes(field), `${field}: optional`);
    assert.deepEqual(w.enum, muteEnums[field] ? [...muteEnums[field]] : undefined, `${field}: enum`);
  }
  assert.deepEqual([...muteKinds], ['muteSync']);
  assert.equal(typeof accountReducers.muteSync, 'function', 'one reducer for the extension');
  assert.deepEqual({ ...mentionsWire }, { 'text.mentions': 'mentions' });
  assert.deepEqual([...mentionsOptional], ['text.mentions'], 'the consumed field is optional');
});

test('MSGR-16.7 contract: the published MSGR-7.5-IOS inventory is unchanged and owns no mute kind', () => {
  assert.deepEqual([...accountEventKinds], ['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync']);
  assert.equal(accountFamilies.length, 10);
  assert.equal(Object.keys(accountStateWire).some((k) => k.startsWith('muteSync.')), false);
});
