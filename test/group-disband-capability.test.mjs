// MSGR-33.5-DESKTOP: the registry, preload and composition pins of groups.disband, its whole-call refusals through the PRODUCTION dispatcher
// (forged IPC never reaches the service or the relay), the AC1 privileged boundary (a member's forged disband is refused in main with ZERO
// network calls; the broken candidate without the stored-roster re-check goes red here: fixtures/groups/retained/msgr-33-5-broken-candidate.log),
// the response bounds, no aci / groupId / key in any answer, and the static no-log check (AC5). Real encrypted store, real libsignal devices and
// the production services (fixtures/groups/state.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { alice, bob, bookClub, groupsFixture } from './fixtures/groups/state.mjs';
import { controls, held, noDirectSideEffects, seedBookClub } from './fixtures/groups/disband.mjs';

// Loaded through import().catch so this suite still loads on a pre-fix base (no such module), where its tests go red one by one, not as one load error
// (the retained pre-fix run: fixtures/groups/retained/msgr-33-5-prefix-red.log).
const boundaryModule = await import('../dist/main/group-disband-boundary.js').catch(() => ({}));

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;
const entry = 'file:///app/dist/renderer/index.html';
const word = (state) => ({ schemaVersion: 1, state });

test('the registry gains groups.disband LAST: an opaque ref in, a closed state word out; the preload, the record and main.ts compose it', async () => {
  // MSGR-15.6-DESKTOP: every later piece appends (this pin used to say LAST): groups.disband is followed only by Add members' two channels.
  assert.deepEqual(Object.keys(capabilities).slice(-9, -6), ['groups.disband', 'groups.addCandidates', 'groups.addMembers']); // MSGR-15.14-DESKTOP appended the four calls.* channels
  assert.deepEqual(capabilities['groups.disband'], { request: { ref: 'string' }, response: { schemaVersion: 'number', state: 'string' } });
  assert.deepEqual(Object.keys(boundaryModule), ['groupDisbandBoundary']);
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts'), record = await read('contracts/msgr-33-5-desktop.yaml');
  assert.match(preload, /'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose',\n {2}'screenshots\.status', 'screenshots\.set'\]\);/, 'the frozen allow-list names it, then only Add members\' two');
  assert.equal(preload.match(/'groups\.disband'/g).length, 1);
  assert.match(record, /capabilities:\n\s+- groups\.disband\n/, 'the contract record owns exactly this channel');
  assert.match(main, /const groupDisbander = createGroupDisbander\(\{ store: \(\) => openStore, context: \(\) => link\.context\(\), chats: \(\) => chats, wipe: groupWipe,/);
  assert.match(main, /lane: \(\) => messages\.pinLane\(\), sessions: syncSessions,/, 'the peers ride the message path\'s lane, the own devices the production own-device sessions');
  assert.match(main, /send: \(input\) => delivery\.sendNow\(input\)/, 'own devices through the ephemeral sendNow');
  assert.match(main, /client: \(\) => \(deliveryOrigin \? httpsGroups\(groupsSend, deviceAuth, \(id\) => groupDisband\.gone\(id\), seenGroup\) : null\), lane:/, 'the device-authed client with the wipe\'s observer');
  assert.match(main, /\.\.\.groupDisbandBoundary\(\(\) => \(link\.context\(\)\.state === 'ready-for-initial-sync' \? groupDisbander : null\)\),\n/);
  assert.match(main, /await groupDisband\.settled\(\); await groupDisbander\.settled\(\);/, 'drained before the wipe closes the store');
});

test('whole-call refusals: malformed or extra fields, a non-group chat, a group id and a foreign sender never reach the service or the relay', async () => {
  const x = await groupsFixture();
  try {
    const net = x.f.h.requests.length, groupRef = await x.ref('Book club'), directRef = await x.ref('Alice Liddell');
    const bad = [{ ref: groupRef.slice(1) }, { ref: `${groupRef}0` }, { ref: groupRef.toUpperCase() }, { ref: 'x'.repeat(32) }, { ref: bookClub }, { ref: groupRef, aci: alice },
      { ref: groupRef, groupId: bookClub }, { ref: groupRef, force: true }, {}, { ref: 7 }, { ref: directRef }];
    for (const payload of bad) await assert.rejects(x.call('groups.disband', payload), refused, JSON.stringify(payload));
    await assert.rejects(x.call('groups.disband', { ref: groupRef }, 'https://example.com/'), refused, 'a foreign sender');
    await x.settled('refused');
    assert.deepEqual([x.f.h.requests.length - net, x.relay.calls.length], [0, 0], 'nothing requested');
  } finally { await x.cleanup(); }
});

test('MSGR-33.5 AC1: a forged groups.disband by a member (and a pending member) answers forbidden in main with ZERO network calls and changes nothing', async () => {
  for (const role of ['member', 'pending']) {
    const x = await groupsFixture({ extraMembers: 1 });
    try {
      const ctx = await seedBookClub(x);
      await x.bookClubRole(role);
      assert.equal(x.group(bookClub).members.find((m) => m.aci === x.own).role, role, 'fixture: the stored roster does not make this account an admin');
      const before = await held(x, ctx), control = await controls(x), side = await noDirectSideEffects(x), net = x.f.h.requests.length, puts = x.f.h.puts.length;
      // No renderer at all: the call comes straight through the production dispatcher, as forged IPC would.
      assert.deepEqual(await x.call('groups.disband', { ref: ctx.ref }), word('forbidden'), role);
      await x.settled('forbidden');
      assert.equal(x.f.h.requests.length - net, 0, 'ZERO network calls: refused before any DELETE, key fetch or PUT');
      assert.deepEqual(x.relay.used('DELETE'), []);
      assert.equal(x.f.h.puts.length, puts, 'no store write');
      assert.deepEqual(await held(x, ctx), before, 'nothing changed');
      assert.deepEqual(await controls(x), control);
      assert.deepEqual(await noDirectSideEffects(x), side);
      assert.ok(x.relay.groups.has(bookClub), 'the relay still holds the group');
    } finally { await x.cleanup(); }
  }
});

test('an unlisted chat answers unavailable with ZERO requests; an unlinked service answers unavailable; an admin\'s answer carries no aci, group id or key', async () => {
  const x = await groupsFixture({ extraMembers: 1 });
  try {
    const net = x.f.h.requests.length;
    assert.deepEqual(await x.call('groups.disband', { ref: 'f'.repeat(32) }), word('unavailable'), 'a well-formed ref no chat is listed under');
    assert.equal(x.f.h.requests.length - net, 0);
    const none = boundaryModule.groupDisbandBoundary(() => null);
    assert.deepEqual(await none['groups.disband']({ ref: 'a'.repeat(32) }), word('unavailable'));
    const ctx = await seedBookClub(x);
    assert.deepEqual(await x.call('groups.disband', { ref: ctx.ref }), word('disbanded'));
    await x.settled('disbanded');
    const key = x.group(bookClub)?.key ?? Buffer.from('unused').toString('base64');
    for (const r of x.responses) for (const secret of [alice, bob, x.own, bookClub, key]) assert.ok(!r.includes(secret), `${r} leaks nothing`);
  } finally { await x.cleanup(); }
});

test('response bounds: a handler answering a state off the closed list, an extra field or another schema version is refused; the five words are accepted', async () => {
  const call = (reply) => dispatchCapability({ 'groups.disband': () => reply }, { senderUrl: entry, entrypoint: entry, channel: 'groups.disband', payload: { ref: 'c'.repeat(32) } });
  for (const state of ['disbanded', 'forbidden', 'offline', 'gone', 'unavailable']) assert.deepEqual(await call(word(state)), word(state));
  for (const bad of [word('left'), word('saved'), word(''), word('Disbanded'), { ...word('gone'), ref: 'c'.repeat(32) }, { schemaVersion: 2, state: 'gone' }, { schemaVersion: 1 }, { state: 'gone' }]) {
    await assert.rejects(call(bad), refused, JSON.stringify(bad));
  }
});

test('MSGR-33.5 AC5 (static): the disband service, its boundary, the client\'s DELETE and the renderer part log nothing; THE privileged check precedes the DELETE; one renderer send site', async () => {
  const service = await read('src/main/group-disband-send.ts'), boundary = await read('src/main/group-disband-boundary.ts'), ports = await read('src/main/groups-ports.ts');
  const ui = await read('src/renderer/groups-members.js');
  const deleteClient = ports.slice(ports.indexOf('delete: async'));
  const uiPart = ui.slice(ui.indexOf('// MSGR-33.5-DESKTOP: Disband group and its confirm'), ui.indexOf("rows.addEventListener('click'"));
  assert.ok(deleteClient.length > 100 && uiPart.length > 100, 'the slices found their code');
  for (const [name, source] of [['service', service], ['boundary', boundary], ['client delete', deleteClient], ['renderer part', uiPart]]) assert.doesNotMatch(source, /console\.|\blog\(/, name);
  assert.ok(service.indexOf("m.role === 'admin'") > 0 && service.indexOf("m.role === 'admin'") < service.indexOf('client.delete('), 'the stored-roster admin re-check comes before the DELETE');
  assert.ok(service.indexOf('client.delete(') < service.indexOf('lane.queue('), 'the DELETE comes before any document is queued');
  assert.equal([...ui.matchAll(/run\('groups\.disband'/g)].length, 1, 'one send site in groups-members.js');
  for (const file of ['groups.js', 'chats.js', 'compose.js', 'block.js', 'profile.js', 'ui.js']) assert.doesNotMatch(await read(`src/renderer/${file}`), /groups\.disband/, file);
});
