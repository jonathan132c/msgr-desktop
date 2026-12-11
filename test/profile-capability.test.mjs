import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { readApplied, syncNamespace, linkedStateRecordId } from '../dist/main/sync.js';
import { chatRef } from '../dist/main/chats.js';
import { groupId, alice, bob, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerKey, profileFixture, profilePath, wire, within } from './fixtures/profile/harness.mjs';

test('profiles.view is one closed capability over listed refs and exact bounded pixel replies', async () => {
  const ref = 'ab'.repeat(16), entrypoint = 'file:///app/index.html';
  for (const payload of [{ ref: alice, index: -1 }, { ref, index: -2 }, { ref, index: 0.5 }, { ref, index: 1000 }, { ref, index: -1, aci: alice }]) {
    assert.equal(validateCapabilityRequest('profiles.view', payload).ok, false);
  }
  const response = { schemaVersion: 1, state: 'ready', found: true, name: 'Synthetic', about: '', members: 0, sharedName: 'Synthetic', username: 'synthetic.01', allowsShots: false,
    revision: 1, width: 1, height: 1, rgba: 'AQIDBA==' };
  const call = (result, senderUrl = entrypoint) => dispatchCapability({ 'profiles.view': () => result }, {
    channel: 'profiles.view', payload: { ref, index: -1 }, entrypoint, senderUrl,
  });
  assert.deepEqual(await call(response), response);
  for (const bad of [{ width: 161 }, { rgba: 'AQI=' }, { rgba: 'AQIDBB==' }, { state: 'protected' }, { url: 'https://synthetic.example' }, { key: 'test' },
    // MSGR-18.3-DESKTOP: the two contact-profile strings are required, bounded, and empty on a not-found answer.
    { sharedName: undefined }, { username: 7 }, { sharedName: 'x'.repeat(4097) },
    { allowsShots: undefined }]) {
    await assert.rejects(call({ ...response, ...bad }), { message: 'capability refused' });
  }
  const none = { schemaVersion: 1, state: 'none', found: false, name: '', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 1, width: 0, height: 0, rgba: '' };
  assert.deepEqual(await call(none), none);
  await assert.rejects(call({ ...none, username: 'leak.01' }), { message: 'capability refused' });
  await assert.rejects(call(response, 'file:///other/index.html'), { message: 'capability refused' });
  const contract = await readFile(new URL('../contracts/msgr-15-18-desktop.yaml', import.meta.url), 'utf8');
  for (const entry of ['profiles.view', 'profile-cipher-v1', 'content-profile-key', 'msgr-server-profile-get-response-v1']) assert.match(contract, new RegExp(entry.replace('.', '\\.')));
});

test('MSGR-33.8 R8: allowsShots is a REQUIRED boolean of profiles.view, and a found:false answer carrying true is refused by the dispatcher', async () => {
  const ref = 'ab'.repeat(16), entrypoint = 'file:///app/index.html';
  const found = { schemaVersion: 1, state: 'none', found: true, name: 'Synthetic', about: '', members: 0, sharedName: '', username: '', allowsShots: true, revision: 1, width: 0, height: 0, rgba: '' };
  const none = { ...found, found: false, name: '', allowsShots: false };
  const call = (result) => dispatchCapability({ 'profiles.view': () => result }, { channel: 'profiles.view', payload: { ref, index: -1 }, entrypoint, senderUrl: entrypoint });
  assert.equal((await call(found)).allowsShots, true);
  assert.equal((await call(none)).allowsShots, false);
  await assert.rejects(call({ ...none, allowsShots: true }), { message: 'capability refused' });
  for (const bad of [undefined, 'true', 1, null]) await assert.rejects(call({ ...found, allowsShots: bad }), { message: 'capability refused' });
});

test('the current active roster authorizes member indices, and delisting, block and protection withdraw pixels', async () => {
  const m = await messagesFixture();
  const h = m.h, f = profileFixture(h);
  try {
    const applied = readApplied(h.store());
    const group = applied.groups.find((g) => g.groupId === groupId);
    const conversations = [...applied.conversations, { id: 'profile-bob-request', kind: 'direct', recipientAci: bob,
      title: 'Pending phone label', requestState: 'pending', blocked: false, pinned: false, timerSeconds: 0 }];
    const pendingAci = '99999999-9999-4999-8999-999999999999';
    const groups = applied.groups.map((g) => (g === group ? { ...g, members: [...g.members, { aci: pendingAci, role: 'pending' }] } : g));
    const contacts = applied.contacts.map((c) => c.aci === bob ? { aci: bob, numberHashes: c.numberHashes } : c);
    const next = { ...applied, conversations, groups, contacts };
    await h.store().put(syncNamespace, linkedStateRecordId, next);
    const groupRow = f.chats.members().find((chat) => chat.groupId === groupId);
    const view = (ref, index = -1) => f.call('profiles.view', { ref, index });
    const roster = groups.find((g) => g.groupId === groupId).members.filter((member) => member.role !== 'pending');
    const index = roster.findIndex((member) => member.aci === bob);
    assert.ok(index >= 0);
    assert.equal((await view(groupRow.row.ref, index)).name, 'Pending phone label');
    assert.equal((await view(groupRow.row.ref, roster.length)).found, false);
    assert.equal((await view(chatRef('forged'))).found, false);
    const commit = f.nextCommit();
    f.responses.set(profilePath(bob), wire('Resolved member'));
    await f.profiles.learned(bob, peerKey.toString('base64'));
    await within(commit, 'member profile committed');
    const answer = await view(groupRow.row.ref, index);
    assert.equal(answer.name, 'Resolved member');
    assert.equal(Buffer.from(answer.rgba, 'base64').length, answer.width * answer.height * 4);
    assert.equal(answer.state, 'ready');
    assert.doesNotMatch(JSON.stringify(answer), new RegExp(bob + '|https:|profileKey'));
    f.protection.screenLocked(true);
    assert.deepEqual(await view(groupRow.row.ref, index), { schemaVersion: 1, found: false, name: '', about: '', members: 0, sharedName: '', username: '', allowsShots: false,
      state: 'protected', width: 0, height: 0, rgba: '', revision: answer.revision });
    f.protection.screenLocked(false);
    const unlocked = await view(groupRow.row.ref, index);
    assert.equal(unlocked.rgba, answer.rgba);
    assert.ok(unlocked.revision > answer.revision);
    await h.store().put(syncNamespace, linkedStateRecordId,
      { ...next, conversations: conversations.map((c) => c.recipientAci === bob ? { ...c, blocked: true } : c) });
    assert.equal((await view(groupRow.row.ref, index)).found, false);
    await f.chats.removeLocal(groupRow.id);
    assert.equal((await view(groupRow.row.ref)).found, false);
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('MSGR-18.3-DESKTOP a direct peer carries its raw profile name and synced username; groups and members carry neither', async () => {
  const m = await messagesFixture();
  const h = m.h, f = profileFixture(h);
  try {
    const applied = readApplied(h.store());
    const conversations = [...applied.conversations, { id: 'profile-bob-request', kind: 'direct', recipientAci: bob,
      title: 'Phone label', requestState: 'pending', blocked: false, pinned: false, timerSeconds: 0 }];
    const contacts = [...applied.contacts.filter((c) => c.aci !== bob), { aci: bob, numberHashes: [], username: 'bob.42' }];
    await h.store().put(syncNamespace, linkedStateRecordId, { ...applied, conversations, contacts });
    const view = (ref, index = -1) => f.call('profiles.view', { ref, index });
    const request = f.chats.pending().find((r) => r.aci === bob);
    const groupRow = f.chats.members().find((chat) => chat.groupId === groupId);
    // No profile shared yet: the displayed name falls back to the username, and the raw profile name is ''.
    let answer = await view(request.ref);
    assert.deepEqual([answer.name, answer.sharedName, answer.username], ['bob.42', '', 'bob.42']);
    const commit = f.nextCommit();
    f.responses.set(profilePath(bob), wire('Bob Builder'));
    await f.profiles.learned(bob, peerKey.toString('base64'));
    await within(commit, 'profile committed');
    answer = await view(request.ref);
    assert.deepEqual([answer.name, answer.sharedName, answer.username], ['Bob Builder', 'Bob Builder', 'bob.42']);
    const group = await view(groupRow.row.ref);
    assert.deepEqual([group.found, group.sharedName, group.username], [true, '', '']);
    const member = await view(groupRow.row.ref, 0);
    assert.deepEqual([member.sharedName, member.username], ['', ''], 'a roster member is never the contact profile');
    assert.doesNotMatch(JSON.stringify(answer), new RegExp(bob));
    const contract = await readFile(new URL('../contracts/msgr-18-3-desktop.yaml', import.meta.url), 'utf8');
    for (const entry of ['profiles.view', 'sharedName', 'username', 'index -1']) assert.ok(contract.includes(entry), entry);
  } finally { await f.cleanup(); await m.cleanup(); }
});
