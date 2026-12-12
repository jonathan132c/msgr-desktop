// MSGR-14.9-DESKTOP: the timer capabilities (registry schemas, preload, main.ts wiring, the one renderer caller), whole-call
// refusals through the production dispatcher, the no-identifier answers and the contract record's published field names
// against the production codec and the retained MSGR-7.5-IOS producer bytes.
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { accountStateWire, decodeAccountDocument, encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import * as boundaryModule from '../dist/main/disappearing-boundary.js';
import * as disappearingApi from '../dist/main/disappearing.js';
import { capabilities } from '../dist/main/security.js';
import { ALICE, alice, disappearingFixture } from './fixtures/disappearing/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const channels = ['chats.timer', 'chats.setTimer', 'settings.setDefaultTimer'];
// A namespace import, so the MSGR-11.109-DESKTOP pre-fix run (fixtures/disappearing/prefix-red.mjs) reaches each case on the
// base, whose module does not export presetLabels / defaultTimerText yet, instead of failing at module load.
const { timerPresets, systemRowText, timerLabel } = disappearingApi;
const presetLabels = disappearingApi.presetLabels ?? [], defaultTimerText = disappearingApi.defaultTimerText ?? (() => '');

test('the registry gains exactly chats.timer, chats.setTimer and settings.setDefaultTimer, last: opaque row ref and preset seconds in; no id, aci or key field', () => {
  assert.deepEqual(Object.keys(capabilities).slice(-73, -70), channels); // then MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.* (MSGR-15.6-DESKTOP appended two more, MSGR-15.9-DESKTOP six call.*, MSGR-15.14-DESKTOP four calls.*)
  // MSGR-11.109-DESKTOP: chats.timer also answers the canonical presets + labels, each setter the sentence to announce.
  assert.deepEqual(capabilities['chats.timer'], { request: { ref: 'string' },
    response: { schemaVersion: 'number', found: 'boolean', seconds: 'number', label: 'string', settable: 'boolean', defaultSeconds: 'number', presets: 'string', presetLabels: 'string' } });
  assert.deepEqual(capabilities['chats.setTimer'], { request: { ref: 'string', seconds: 'number' }, response: { schemaVersion: 'number', done: 'boolean', announcement: 'string' } });
  assert.deepEqual(capabilities['settings.setDefaultTimer'], { request: { seconds: 'number' }, response: { schemaVersion: 'number', done: 'boolean', announcement: 'string' } });
  for (const c of channels) for (const field of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) {
    assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation|timestamp/i, `${c}.${field}`);
  }
  assert.deepEqual(Object.keys(boundaryModule), ['disappearingBoundary']);
  assert.deepEqual([...timerPresets], [0, 30, 300, 3600, 28800, 86400, 604800, 2419200], 'DesktopSettings.dc.html Off .. 4 weeks');
});

test('the preload bridges the three channels; main.ts composes the boundary over the one scheduler, starts it on an unref\'d interval and stops it on quit', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'messages\.react', 'messages\.pin', 'messages\.pins', 'chats\.timer', 'chats\.setTimer', 'settings\.setDefaultTimer', 'chats\.report', 'messages\.delete',\n {2}'username\.status', 'username\.check', 'username\.change', 'username\.copyLink', 'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  assert.match(main, /\.\.\.disappearingBoundary\(\(\) => disappearing\)/);
  assert.match(main, /const disappearing = createDisappearing\(\{ store: \(\) => openStore, linked: \(\) => link\.context\(\)\.state === 'ready-for-initial-sync', now: Date\.now,\n\s+search: \(\) => search, chats: \(\) => chats, emit: \(event\) => accountSync\.emit\(event\) \}\);/);
  assert.match(main, /app\.on\('will-quit', \(\) => \{[^\n]*disappearing\.stop\(\);/);
});

test('timer.js is the only renderer script that invokes the timer channels, only from trusted activations, and reaches no storage, network or log', async () => {
  const dir = new URL('../src/renderer/', import.meta.url), callers = [];
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.js'))) {
    const text = await readFile(new URL(file, dir), 'utf8');
    if (channels.some((c) => text.includes(`'${c}'`))) callers.push(file);
  }
  assert.deepEqual(callers, ['timer.js']);
  const timer = await read('src/renderer/timer.js');
  assert.doesNotMatch(timer, /localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|console\.|innerHTML|outerHTML|insertAdjacentHTML/);
  assert.equal((timer.match(/if \(!event\.isTrusted/g) ?? []).length, 5,
    'the menu button, the contact profile\'s Disappearing messages row (MSGR-18.3-DESKTOP), a menu choice, a Settings click and a Settings key each refuse a synthetic event');
});

test('MSGR-11.109 AC6: disappearing.ts is the sole executable owner of the presets, labels and announcement wording; timer.js holds no copy', async () => {
  const timer = await read('src/renderer/timer.js'), owner = await read('src/main/disappearing.ts');
  assert.doesNotMatch(timer, /\b(?:28800|604800|2419200|86400)\b/, 'no preset seconds table');
  for (const label of ['30 seconds', '5 minutes', '1 hour', '8 hours', '1 week', '4 weeks', "'Off'"]) assert.equal(timer.includes(label), false, `no label ${label}`);
  assert.doesNotMatch(timer, /Disappearing messages (?:set to|turned off)|New chats: \$\{/, 'no announcement sentence template');
  assert.match(owner, /export const presetLabels = Object\.freeze\(\['Off', '30 seconds', '5 minutes', '1 hour', '8 hours', '1 day', '1 week', '4 weeks'\] as const\);/);
  assert.equal([...presetLabels].length, timerPresets.length, 'a label per preset, index for index');
  assert.deepEqual([...presetLabels], timerPresets.map(timerLabel));
  assert.equal(systemRowText(300), 'Disappearing messages set to 5 minutes', 'the wording is unchanged by the move');
  assert.equal(systemRowText(0), 'Disappearing messages turned off');
  assert.equal(defaultTimerText(604800), 'New chats: 1 week');
});

test('MSGR-11.109 AC6: through the production dispatcher every chats.timer form answers the canonical presets; each landed set answers its exact sentence', async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE), presets = timerPresets.join(' '), labels = presetLabels.join('\n');
    for (const payload of [{ ref }, { ref: '' }, { ref: 'f'.repeat(32) }]) {
      const t = await d.call('chats.timer', payload);
      assert.deepEqual([t.presets, t.presetLabels], [presets, labels], JSON.stringify(payload));
    }
    assert.deepEqual(await d.call('chats.setTimer', { ref, seconds: 0 }), { schemaVersion: 1, done: true, announcement: systemRowText(0) });
    assert.deepEqual(await d.call('settings.setDefaultTimer', { seconds: 300 }), { schemaVersion: 1, done: true, announcement: defaultTimerText(300) });
    await d.f.settled('sets');
  } finally { await d.cleanup(); }
});

test('dispatcher refusals: a malformed payload, a non-preset, a malformed ref or a foreign sender refuse the whole call and write nothing', async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE), puts = d.f.h.puts.length;
    const bad = [['chats.timer', {}], ['chats.timer', { ref, aci: alice }], ['chats.timer', { ref: 7 }], ['chats.setTimer', { ref }], ['chats.setTimer', { ref, seconds: '30' }],
      ['chats.setTimer', { ref, seconds: 45 }], ['chats.setTimer', { ref: ref.toUpperCase(), seconds: 30 }], ['settings.setDefaultTimer', { seconds: 3601 }],
      ['settings.setDefaultTimer', { seconds: 30, chat: ref }]];
    for (const [channel, payload] of bad) await assert.rejects(d.call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload)}`);
    await assert.rejects(d.call('chats.setTimer', { ref, seconds: 30 }, 'https://evil.example/index.html'), /capability refused/, 'a foreign sender');
    await d.f.settled('refused');
    assert.equal(d.f.h.puts.length, puts);
  } finally { await d.cleanup(); }
});

test('nothing identifying crosses IPC in a real round trip: the answers carry seconds, labels and flags, never an aci or conversation id', async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE), answers = [];
    answers.push(await d.call('chats.timer', { ref }), await d.call('chats.setTimer', { ref, seconds: 30 }), await d.call('chats.timer', { ref: '' }),
      await d.call('settings.setDefaultTimer', { seconds: 300 }));
    await d.f.settled('round trip');
    answers.push(...await d.f.transcript(ALICE));
    const text = JSON.stringify(answers);
    for (const secret of [alice, d.f.h.ctx.aci, 'conv-alice', 'system-timer']) assert.equal(text.includes(secret), false, secret);
  } finally { await d.cleanup(); }
});

test('the record\'s consumed / emitted fields are the codec\'s published names, and the retained MSGR-7.5-IOS producer bytes decode through them', async () => {
  const record = await read('contracts/msgr-14-9-desktop.yaml');
  const fields = [...record.match(/^ {4}fields:\n((?: {4}- .*\n)+)/m)[1].matchAll(/- (\S+)/g)].map((m) => m[1]);
  for (const f of fields) {
    assert.ok(Object.hasOwn(accountStateWire, f), `${f} is a published field`);
    assert.match(record, new RegExp(`^ {6}${f.replace('.', '\\.')}:\\n {8}name: ${accountStateWire[f]}\\n {8}nullable: false\\n {8}optional: false$`, 'm'));
  }
  const { vectors } = JSON.parse(await read('test/fixtures/account-sync/ios-vectors.json'));
  const ours = vectors.filter((v) => v.json.includes('"kind":"timerUpdate"') || v.json.includes('"kind":"privacySync"'));
  assert.ok(ours.some((v) => v.json.includes('timerUpdate')) && ours.some((v) => v.json.includes('privacySync')), 'the retained producer vectors carry both families');
  for (const v of ours) {
    const e = decodeAccountDocument(Buffer.from(v.json, 'utf8'));
    assert.ok(e, `${v.name} decodes through the production codec`);
    // What this computer emits for the same values is the producer's exact canonical document (before padding).
    assert.equal(encodeAccountDocument(e).toString('utf8').replace(/\0+$/, ''), v.json, `${v.name} re-encodes byte-identically`);
  }
});
