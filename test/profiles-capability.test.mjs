import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createDiagnosticLog } from '../dist/main/diagnostics.js';
import { capabilities, dispatchCapability, validateCapabilityRequest, windowPreferences } from '../dist/main/security.js';
import { profilesBoundary } from '../dist/main/profile-boundary.js';
import { profileCodec } from '../dist/main/profile-codec.js';
import { linkedStateRecordId, readApplied } from '../dist/main/sync.js';
import { alice, bob, groupId, entrypoint } from './fixtures/messages/harness.mjs';
import { profilesFixture, profileKey, profileName, profileAbout, deferred } from './fixtures/profiles/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';

test('malformed-capability-is-refused: reviewed exact requests, opaque handles and bounded indices only', async () => {
  assert.deepEqual(Object.keys(capabilities).filter((c) => c.startsWith('profiles.')), ['profiles.status', 'profiles.details', 'profiles.member', 'profiles.picture']);
  for (const [channel, payload] of [['profiles.status', { profileKey: 'secret' }], ['profiles.details', { aci: alice }], ['profiles.details', { ref: '../path' }],
    ['profiles.member', { ref: '', index: NaN }], ['profiles.member', { ref: '', index: 1000 }], ['profiles.member', { ref: '', index: -1 }],
    ['profiles.picture', { ref: '', memberRef: '', pictureRef: '' }], ['profiles.picture', { ref: '', memberRef: '', pictureRef: 'f'.repeat(32), url: 'https://objects.example' }]]) {
    assert.equal(validateCapabilityRequest(channel, payload).ok, false);
    await assert.rejects(dispatchCapability({ [channel]: () => { assert.fail('refused request reached handler'); } }, { senderUrl: entrypoint, entrypoint, channel, payload }), /capability refused/);
  }
  assert.deepEqual(capabilities['profiles.picture'].response, { schemaVersion: 'number', state: 'string', width: 'number', height: 'number', rgba: 'string' });
});
test('malformed pixel responses and extra sensitive fields never cross the dispatcher', async () => {
  const request = { ref: '', memberRef: '', pictureRef: 'a'.repeat(32) };
  for (const response of [{ schemaVersion: 1, state: 'ready', width: 161, height: 1, rgba: 'AAAA' },
    { schemaVersion: 1, state: 'ready', width: 1, height: 1, rgba: 'AAAA' },
    { schemaVersion: 1, state: 'protected', width: 1, height: 1, rgba: 'AAAAAA==' },
    { schemaVersion: 1, state: 'unavailable', width: 0, height: 0, rgba: '', profileKey: 'secret' }]) {
    await assert.rejects(dispatchCapability({ 'profiles.picture': () => response }, { senderUrl: entrypoint, entrypoint, channel: 'profiles.picture', payload: request }), /capability refused/);
  }
});
test('protected-or-stale-result-never-reveals-pixels before/after asynchronous decode, even across hide/show and service replacement', async () => {
  const a = await profilesFixture();
  try {
    a.install(alice, { avatar: a.jpeg() }); await a.incoming();
    const ref = a.h.chats.members().find((m) => m.aci === alice).row.ref, pictureRef = a.service.person(alice).pictureRef;
    const payload = { ref, memberRef: '', pictureRef };
    a.protection.screenLocked(true); assert.equal((await a.call('profiles.picture', payload)).state, 'protected'); a.protection.screenLocked(false);
    for (const transition of ['hide-show', 'lock', 'replacement', 'membership']) {
      const entered = deferred(), released = deferred(); let current;
      const service = { ...a.service, picture: async () => { entered.resolve(); await released.promise; return { width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 255]) }; } };
      current = service;
      let listed = true;
      const boundary = profilesBoundary({ profiles: () => current, chats: () => ({ members: () => listed ? a.h.chats.members() : [] }),
        context: a.h.context, store: a.h.store, protection: () => a.protection });
      const answer = dispatchCapability(boundary, { senderUrl: entrypoint, entrypoint, channel: 'profiles.picture', payload });
      await within(entered.promise, 'pixel decode entered');
      if (transition === 'hide-show') { a.protection.windowHidden(true); a.protection.windowHidden(false); }
      if (transition === 'lock') a.protection.screenLocked(true);
      if (transition === 'replacement') current = a.service;
      if (transition === 'membership') listed = false;
      released.resolve();
      assert.deepEqual(await within(answer, 'stale pixel reply settled'), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' }, transition);
      a.protection.screenLocked(false);
    }
    const foreign = { ...payload, ref: 'f'.repeat(32) };
    assert.equal((await a.call('profiles.picture', foreign)).state, 'unavailable');
    await assert.rejects(a.call('profiles.picture', payload, 'https://hostile.example/'), /capability refused/);
  } finally { await a.cleanup(); }
});
test('a committed roster revision invalidates reused access before an outstanding member picture can return pixels', async () => {
  const a = await profilesFixture(), entered = deferred(), released = deferred();
  let answer;
  try {
    a.install(bob, { avatar: a.jpeg() }); await a.service.learn(bob, profileKey.toString('base64'));
    const group = a.h.chats.members().find((m) => m.groupId === groupId), rgba = new Uint8Array([1, 2, 3, 255]);
    let decodes = 0;
    const service = { ...a.service, picture: async () => { decodes++; entered.resolve(); await released.promise; return { width: 1, height: 1, rgba }; } };
    const handlers = profilesBoundary({ profiles: () => service, chats: () => a.h.chats, context: a.h.context,
      store: a.h.store, protection: () => a.protection });
    const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const before = await call('profiles.status', {}), details = await call('profiles.details', { ref: group.row.ref });
    const people = await Promise.all(Array.from({ length: details.members }, (_, index) => call('profiles.member', { ref: group.row.ref, index })));
    const member = people.find((p) => p.name === profileName);
    assert.ok(member, 'the active member was resolved through the reused index');
    const payload = { ref: group.row.ref, memberRef: member.memberRef, pictureRef: member.pictureRef };
    answer = call('profiles.picture', payload); await within(entered.promise, 'member picture decode entered');
    const state = readApplied(a.h.store());
    state.groups.find((g) => g.groupId === groupId).members = state.groups.find((g) => g.groupId === groupId).members.filter((m) => m.aci !== bob);
    await a.h.store().put('profile', linkedStateRecordId, state);
    released.resolve();
    assert.deepEqual(await within(answer, 'revoked member picture settled'), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' });
    assert.deepEqual([...rgba], [0, 0, 0, 0], 'the discarded decode is erased');
    assert.notEqual((await call('profiles.status', {})).revision, before.revision);
    assert.equal((await call('profiles.picture', payload)).state, 'unavailable');
    assert.equal(decodes, 1, 'a revoked opaque member handle never reaches the decoder again');
  } finally { released.resolve(); await answer?.catch(() => undefined); await a.cleanup(); }
});
test('encrypted-cache-and-private-diagnostics: actual store files and production logger refuse content/key/JPEG canaries', async () => {
  const a = await profilesFixture();
  try {
    const jpeg = a.jpeg(); a.install(alice, { avatar: jpeg }); await a.incoming();
    const needles = [Buffer.from(profileName), Buffer.from(profileAbout), profileKey, Buffer.from(profileKey.toString('base64')), jpeg];
    for (const needle of needles) assert.ok(Buffer.concat(needles).includes(needle), 'scanner detects planted canaries');
    const scan = async (dir) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await scan(path); else {
          const bytes = await readFile(path);
          for (const needle of needles) assert.equal(bytes.includes(needle), false, 'managed store file contains no canary');
        }
      }
    };
    await scan(a.h.linked.s.dir);
    const lines = [], log = createDiagnosticLog((line) => lines.push(line));
    const raw = new Error(`${profileName} ${profileAbout} ${profileKey.toString('base64')} ${jpeg.toString('base64')}`);
    log('main.unhandled-rejection', raw);
    a.records.set(alice, raw); assert.equal(await a.service.refresh(alice), 'transport');
    assert.equal(lines.length, 1);
    for (const needle of needles) assert.equal(Buffer.from(lines.join('\n')).includes(needle), false);
    const ref = a.h.chats.members().find((m) => m.aci === alice).row.ref;
    await a.call('profiles.details', { ref }); const rendered = JSON.stringify(a.responses);
    for (const forbidden of [alice, profileKey.toString('base64'), 'avatarUrl', 'nameCiphertext', 'identityKey', a.h.ctx.deviceAuth().password]) assert.equal(rendered.includes(forbidden), false);
    assert.ok(a.gets.every((g) => g.method === 'GET' && g.body === null));
    assert.ok(a.network.requests.every((g) => g.options.method === 'GET' && Object.keys(g.options.headers).length === 0));
  } finally { await a.cleanup(); }
});
test('renderer-has-no-file/network-authority: sandbox, context isolation, Node denial and CSP stay pinned', async () => {
  const prefs = windowPreferences(); assert.equal(prefs.sandbox, true); assert.equal(prefs.contextIsolation, true); assert.equal(prefs.nodeIntegration, false);
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /connect-src 'none'/); assert.match(html, /default-src 'none'/);
  const renderer = await readFile(new URL('../src/renderer/profiles.js', import.meta.url), 'utf8');
  assert.doesNotMatch(renderer, /\bfetch\(|\bXMLHttpRequest\b|\brequire\(|node:|https?:\/\//);
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  assert.match(main, /objects: profileObjects\(\)/); assert.match(main, /mediaWorkerForkOptions\(\)/);
});
