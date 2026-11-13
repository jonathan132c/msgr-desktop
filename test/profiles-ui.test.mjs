import test from 'node:test';
import assert from 'node:assert/strict';
import { createChats } from '../dist/main/chats.js';
import { createProfiles } from '../dist/main/profiles.js';
import { chatsBoundary } from '../dist/main/chats-boundary.js';
import { profileCodec } from '../dist/main/profile-codec.js';
import { profileRoutes } from '../dist/main/profile-ports.js';
import { profilesBoundary } from '../dist/main/profile-boundary.js';
import { createMediaProtection } from '../dist/main/media-protection.js';
import { dispatchCapability } from '../dist/main/security.js';
import { linkedStateFormat, linkedStateRecordId, readApplied } from '../dist/main/sync.js';
import { alice, bob, entrypoint, groupId } from './fixtures/messages/harness.mjs';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { profilesFixture, profileKey, profileName } from './fixtures/profiles/harness.mjs';
import { jpegLevels, jpegRgb } from './fixtures/attachments/exif-fixtures.mjs';

test('unchanged profile polls do no detail/member/picture work; native access indexes are shared across rows and roster reads', async () => {
  const a = await profilesFixture();
  try {
    const state = readApplied(a.h.store()), group = state.groups.find((g) => g.groupId === groupId);
    const extra = Array.from({ length: 96 }, (_, i) => `70000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
    group.members.push(...extra.map((aci) => ({ aci, role: 'member' })));
    for (const [i, aci] of extra.slice(0, 24).entries()) {
      state.contacts.push({ aci, numberHashes: [], username: `member${i}.42` });
      state.conversations.push({ id: `profile-poll-${i}`, kind: 'direct', recipientAci: aci, title: `Contact ${i}`,
        timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' });
    }
    await a.h.store().put('profile', linkedStateRecordId, state);
    let builds = 0;
    const chats = { members: () => { builds++; return a.h.chats.members(); } };
    const handlers = { ...a.handlers, ...profilesBoundary({ profiles: () => a.service, chats: () => chats,
      store: a.h.store, context: a.h.context, protection: () => a.protection }) };
    const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const ui = await loadChatsUi(call, { profiles: true }); await ui.rendered(1); await ui.idle();
    ui.row('Book club').click(); await ui.idle();
    await ui.until(() => ui.by('profile-members').children.length === group.members.length, 'expanded roster painted');
    const calls = (channel) => ui.calls.filter((c) => c.channel === channel).length;
    const before = { details: calls('profiles.details'), members: calls('profiles.member'), pictures: calls('profiles.picture'), builds };
    assert.ok(before.details >= 24, 'the test exercises a multi-row list');
    assert.equal(before.members, group.members.length, 'one roster batch for the selection');
    assert.equal(before.builds, 1, 'all row and member access shares one validated native index');
    const rosterNodes = [...ui.by('profile-members').children];
    for (let poll = 0; poll < 5; poll++) {
      const statuses = calls('profiles.status');
      ui.tick(); await ui.idle();
      assert.ok(calls('profiles.status') > statuses, 'the controlled poll actually completed');
      assert.deepEqual({ details: calls('profiles.details'), members: calls('profiles.member'), pictures: calls('profiles.picture'), builds }, before);
      assert.deepEqual(ui.by('profile-members').children, rosterNodes, 'unchanged polls preserve roster DOM nodes');
    }
    // A member-only profile update changes no chat title/list revision, but must still invalidate the roster presentation.
    const listRevision = ui.rows.dataset.presentation, memberOnly = extra.at(-1);
    a.install(memberOnly, { name: 'Refreshed member' }); await a.service.learn(memberOnly, profileKey.toString('base64'));
    ui.tick(); await ui.idle();
    await ui.until(() => ui.by('profile-members').children.some((r) => r.children[1].textContent === 'Refreshed member'), 'member-only revision painted');
    assert.equal(ui.rows.dataset.presentation, listRevision);
    const profileRevision = (await call('profiles.status')).revision;
    const next = readApplied(a.h.store()); next.groups.find((g) => g.groupId === groupId).members = group.members.filter((m) => m.aci !== memberOnly);
    await a.h.store().put('profile', linkedStateRecordId, next);
    assert.notEqual((await call('profiles.status')).revision, profileRevision, 'roster edits advance the profile presentation revision');
    ui.tick(); await ui.idle();
    await ui.until(() => ui.by('profile-members').children.length === group.members.length - 1, 'removed membership invalidated cached roster');
    assert.ok(ui.by('profile-members').children.every((r) => r.children[1].textContent !== 'Refreshed member'));
    assert.equal(ui.row('Book club').getAttribute('aria-selected'), 'true');
  } finally { await a.cleanup(); }
});

test('production encrypted receive updates an already-selected header, details and row without focus/selection/transcript changes', async () => {
  const a = await profilesFixture();
  try {
    const ui = await loadChatsUi(a.call, { profiles: true }); await ui.rendered(1); await ui.idle();
    const selected = ui.row('Alice Liddell'); selected.click(); await ui.idle();
    const focus = ui.focused(), transcript = ui.by('transcript');
    a.install(); await a.incoming(); ui.tick();
    await ui.until(() => ui.by('conversation-name').textContent === profileName && ui.by('profile-name').textContent === profileName, 'resolved selected header and details');
    assert.equal(ui.row(profileName), selected); assert.equal(selected.getAttribute('aria-selected'), 'true');
    assert.equal(ui.focused(), focus); assert.equal(ui.by('transcript'), transcript);
  } finally { await a.cleanup(); }
});
const canvas = (node) => node.children.find((n) => n.tagName === 'CANVAS' && n.width > 0);
const expected = jpegRgb(jpegLevels.y[0]);
const pixels = (node) => { const c = canvas(node); assert.ok(c, 'canvas painted'); assert.equal(c.width, 16); assert.equal(c.height, 16);
  assert.ok([...c.bitmap.subarray(0, 3)].every((value, i) => Math.abs(value - expected[i]) <= 2)); assert.equal(c.bitmap[3], 255); };
test('all-four-surfaces-show-avatar-pixels: list, selected header, details and member rows use the real isolated JPEG decoder', async () => {
  const a = await profilesFixture();
  try {
    a.install(alice, { avatar: a.jpeg() }); await a.incoming();
    a.install(bob, { avatar: a.jpeg() }); await a.service.learn(bob, profileKey.toString('base64'));
    const ui = await loadChatsUi(a.call, { profiles: true }); await ui.rendered(1); await ui.idle();
    ui.row(profileName).click(); await ui.idle();
    await ui.until(() => canvas(ui.by('conversation-avatar')) && canvas(ui.by('profile-avatar')), 'header/details pixels painted');
    pixels(ui.row(profileName).children[0]); pixels(ui.by('conversation-avatar')); pixels(ui.by('profile-avatar'));
    ui.row('Book club').click(); await ui.idle();
    const member = () => ui.by('profile-members').children.find((r) => r.children[1].textContent === profileName);
    await ui.until(() => member() && canvas(member().children[0]), 'member-only avatar pixels painted'); pixels(member().children[0]);
    ui.setHidden(true);
    assert.equal(canvas(member().children[0]), undefined, 'hidden clears pixels immediately');
    await ui.idle();
    ui.setHidden(false); await ui.idle();
    await ui.until(() => canvas(member().children[0]), 'same-revision member pixels repainted after protection');
    pixels(member().children[0]);
  } finally { await a.cleanup(); }
});
test('fallback matrix uses profile, username, contact/title across list/header/details/members; group titles stay intact', async () => {
  // Closed synced snapshots cannot carry an empty optional username/title; absence represents their empty cases.
  for (const profile of [undefined, '', 'Profile 名字 🙂']) for (const username of [undefined, '', 'username.42']) for (const contact of [undefined, '', 'Contact 名字 🙂']) {
    const expected = profile || username || contact || 'Unknown'; // independent expected order from the ticket
    const own = '99999999-9999-4999-8999-999999999999', gid = '44444444-4444-4444-8444-444444444444';
    const state = { format: linkedStateFormat, applied: { timestamp: 1, snapshotId: gid }, contacts: [{ aci: alice, numberHashes: [], ...(username ? { username } : {}) }],
      groups: [{ groupId: gid, key: Buffer.alloc(32).toString('base64'), revision: 1, name: 'Group title', description: '', timerSeconds: 0,
        permissions: { addMembers: 'members', editInfo: 'members', pinMessages: 'members', sendMessages: 'members' }, inviteLinkApproval: false,
        members: [{ aci: own, role: 'admin' }, { aci: alice, role: 'member' }] }],
      conversations: [{ id: 'direct', kind: 'direct', recipientAci: alice, ...(contact ? { title: contact } : {}), timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' },
        { id: 'group', kind: 'group', groupId: gid, title: 'Group title', timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' }],
      settings: { readReceipts: false, typingIndicators: true, linkPreviews: false, defaultTimerSeconds: 0, numberVisibility: 'nobody', findByNumber: 'nobody' } };
    const data = new Map([[`profile/${linkedStateRecordId}`, state]]), store = { get: (n, id) => data.get(`${n}/${id}`), put: async (n, id, value) => { data.set(`${n}/${id}`, structuredClone(value)); } };
    const context = () => ({ state: 'ready-for-initial-sync', aci: own, deviceId: 2, profileKey: () => null, deviceAuth: () => ({ username: 'u', password: 'p' }) });
    const service = createProfiles({ context, store: () => store, objects: { get: async () => { throw new Error('unused'); } }, media: { prepare: async () => { throw new Error('unused'); } },
      routes: profileRoutes(async () => ({ status: 200, body: Buffer.from(JSON.stringify({ nameCiphertext: profileCodec.sealName(profileKey, profile || 'unused'),
        aboutCiphertext: profileCodec.sealAbout(profileKey, ''), identityKey: Buffer.concat([Buffer.of(5), Buffer.alloc(32)]).toString('base64'), updatedAt: 'version' })) })) });
    if (profile) await service.learn(alice, profileKey.toString('base64'));
    const chats = createChats({ store: () => store, linked: () => true, drafts: () => [], now: () => 1 });
    const protection = createMediaProtection({ linked: () => true }, { hidden: false });
    const handlers = { ...profilesBoundary({ profiles: () => service, chats: () => chats, store: () => store, context, protection: () => protection }),
      ...chatsBoundary(() => chats, () => 1) };
    const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const direct = chats.members().find((m) => m.aci === alice), group = chats.members().find((m) => m.groupId === gid);
    assert.equal(direct.row.title || 'Unknown', expected); assert.equal(group.row.title, 'Group title');
    assert.equal((await call('profiles.details', { ref: direct.row.ref })).name, expected);
    assert.equal((await call('profiles.member', { ref: group.row.ref, index: 1 })).name, expected);
    // The header consumes the SAME production chat row (through the actual renderer scripts).
    const ui = await loadChatsUi(call);
    await ui.rendered(1); ui.row(expected).click(); assert.equal(ui.by('conversation-name').textContent, expected);
    service.stop(); await service.settled();
  }
});
