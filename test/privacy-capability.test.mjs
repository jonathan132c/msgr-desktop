// MSGR-16.1-DESKTOP: the registry, preload, composition and sole-caller pins of privacy.status / privacy.set, and the
// no-number pins: no capability answer carries a number and this computer has no number discovery or lookup path to gate
// (the two number settings persist and display here; production phone sync of desktop changes remains unimplemented).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/privacy-boundary.js';
import { capabilities } from '../dist/main/security.js';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('MSGR-16.1 the registry gains exactly privacy.status and privacy.set, newest last: closed names and values in, four settings and synced out', () => {
  // MSGR-19.6-DESKTOP appended notify.next after them.
  assert.deepEqual(Object.keys(capabilities).slice(-29), ['privacy.status', 'privacy.set', 'notify.next', 'profiles.view',
    'profiles.editView', 'profiles.editSave', 'profiles.pickPicture',
    'groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit',
    'groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave', 'groups.disband', 'groups.addCandidates', 'groups.addMembers',
    'call.status', 'call.place', 'call.accept', 'call.end', 'call.mute', 'call.peer',
    'calls.devices', 'calls.device', 'calls.allow', 'calls.choose']);
  assert.deepEqual(capabilities['privacy.status'], { request: {}, response: { schemaVersion: 'number', synced: 'boolean', readReceipts: 'boolean', indicators: 'boolean',
    numberVisibility: 'string', findByNumber: 'string' } });
  assert.deepEqual(capabilities['privacy.set'], { request: { setting: 'string', value: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.deepEqual(Object.keys(boundaryModule), ['privacyBoundary']);
});

test('MSGR-16.1 the preload bridges both channels; main.ts composes the service over the account sync\'s emit and the boundary into the one handler table', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  for (const channel of ['privacy.status', 'privacy.set']) assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`));
  assert.match(main, /const privacy = createPrivacy\(\{ store: \(\) => openStore, linked: \(\) => link\.context\(\)\.state === 'ready-for-initial-sync', now: Date\.now,\n  emit: \(event\) => accountSync\.emit\(event\) \}\);/);
  assert.match(main, /\.\.\.privacyBoundary\(\(\) => privacy\)/);
  // The service has no sender of its own: its only outward port is the account sync's emit.
  assert.doesNotMatch(await read('src/main/privacy.ts'), /enqueue|sendNow|httpsAuthed|fetch\(/);
});

test('MSGR-16.1 the renderer reaches the settings only through privacy.js, and only these two channels', async () => {
  const dir = new URL('../src/renderer/', import.meta.url), callers = [];
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.js'))) if (/invoke\('privacy\./.test(await readFile(new URL(file, dir), 'utf8'))) callers.push(file);
  assert.deepEqual(callers, ['privacy.js']);
  const source = await read('src/renderer/privacy.js');
  assert.deepEqual([...new Set([...source.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))].sort(), ['privacy.set', 'privacy.status']);
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML/, 'text only');
  // Deferred after about.js and before MSGR-16.5-DESKTOP's appearance.js (it only listens on <html>); MSGR-14.24-DESKTOP's voice.js is deferred last.
  assert.match(await read('src/renderer/index.html'), /<script src="\.\/about\.js" defer><\/script><script src="\.\/privacy\.js" defer><\/script><script src="\.\/appearance\.js" defer><\/script><script src="\.\/voice\.js" defer><\/script>/);
});

test('MSGR-16.1 no capability answer carries a number, a number hash or an aci, and no channel looks one up', () => {
  for (const [channel, { request, response }] of Object.entries(capabilities)) {
    for (const field of [...Object.keys(request), ...Object.keys(response)]) {
      // `numberVisibility` names a SETTING (who may see the number), never the number itself.
      if (field === 'numberVisibility') continue;
      assert.doesNotMatch(field, /^(e164|phone|number|numbers|numberHash|numberHashes|aci)$/i, `${channel}.${field}`);
    }
    assert.doesNotMatch(channel, /lookup|discover|directory|cdsi|contactDiscovery/i, channel);
  }
});

test('MSGR-16.1 no desktop number discovery path exists to gate: no main-process module requests a discovery or directory route', async () => {
  const dir = new URL('../src/main/', import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.ts'))) {
    assert.doesNotMatch(await readFile(new URL(file, dir), 'utf8'), /\/v1\/(directory|discovery|cdsi)|\/v2\/directory|contact-discovery/i, file);
  }
});
