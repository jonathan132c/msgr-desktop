import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readApplied, syncNamespace, linkedStateRecordId } from '../dist/main/sync.js';
import { createQuoteAuthors } from '../dist/main/quotes.js';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { messagesFixture, alice, bob, groupId } from './fixtures/messages/harness.mjs';
import { deferred, peerKey, profileFixture, profilePath, wire, within } from './fixtures/profile/harness.mjs';

const pixels = (node) => node?.children.find((child) => child.tagName === 'CANVAS') ?? null;
const member = (ui, name) => ui.by('details-members').children.find((row) => row.children[1].textContent === name);
const profileOnly = 'aabbbbbb-aaaa-4aaa-8aaa-aabbbbbbbbbb';
const direct = (id, aci, title) => ({ id, kind: 'direct', recipientAci: aci, requestState: 'accepted', pinned: false,
  blocked: false, timerSeconds: 0, ...(title ? { title } : {}) });

test('profile, username, phone label and Unknown match across list, header, details and active members', async () => {
  const m = await messagesFixture(), h = m.h, f = profileFixture(h);
  try {
    const state = readApplied(h.store());
    const unknown = '99999999-9999-4999-8999-999999999995', contactOnly = '99999999-9999-4999-8999-999999999994';
    const invitee = '99999999-9999-4999-8999-999999999993';
    await h.store().put(syncNamespace, linkedStateRecordId, {
      ...state,
      contacts: [...state.contacts.map((c) => c.aci === alice ? { ...c, username: 'alice.42' } : c.aci === bob ? { ...c, username: 'bob.42' } : c)],
      groups: state.groups.map((g) => g.groupId !== groupId ? g : { ...g, members: [...g.members, ...[alice, contactOnly, unknown].map((aci) => ({ aci, role: 'member' })),
        { aci: invitee, role: 'pending' }] }),
      conversations: [...state.conversations, direct('profile-bob', bob, 'Bob phone label'), direct('profile-contact', contactOnly, 'Phone label'),
        direct('profile-contact-duplicate', contactOnly, 'Second phone label'), direct('profile-unknown', unknown)],
    });
    const resolved = 'Profile name';
    const commit = f.nextCommit();
    f.responses.set(profilePath(alice), wire(resolved));
    await f.profiles.learned(alice, peerKey.toString('base64'));
    await within(commit, 'display profile saved');
    const ui = await loadChatsUi(f.call, { profiles: true });
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    for (const name of [resolved, 'bob.42', 'Phone label', 'Second phone label', 'Unknown']) {
      assert.ok(ui.row(name));
      ui.activateButton(ui.row(name), 'Enter');
      // MSGR-11.204-DESKTOP nit 8: the name shows in #details-name; #details-title keeps ui.js's design heading.
      await ui.until(() => ui.by('details-name').textContent === name && !ui.by('details-avatar').hidden, `${name} details render`);
      assert.equal(ui.by('details-title').textContent, 'Details');
      await ui.idle();
      assert.equal(ui.by('conversation-name').textContent, name);
      if (name === resolved) {
        const rowPixels = pixels(ui.row(name).children[0])?.bitmap;
        assert.ok(rowPixels?.some((byte) => byte !== 0));
        assert.deepEqual(pixels(ui.by('conversation-avatar')).bitmap, rowPixels);
        assert.deepEqual(pixels(ui.by('details-avatar')).bitmap, rowPixels);
        assert.equal(ui.by('details-about').textContent, 'Synthetic about');
      } else {
        assert.equal(pixels(ui.by('conversation-avatar')), null);
        assert.ok(ui.by('details-avatar').textContent);
      }
    }
    const group = f.chats.members().find((item) => item.groupId === groupId);
    const rowCanvas = pixels(ui.row(resolved).children[0]);
    ui.activateButton(ui.row(group.row.title), 'Enter');
    await ui.until(() => Boolean(member(ui, resolved)), 'active member portraits rendered');
    assert.deepEqual(pixels(member(ui, resolved).children[0]).bitmap, pixels(ui.row(resolved).children[0]).bitmap);
    assert.ok(member(ui, 'bob.42') && member(ui, 'Phone label') && member(ui, 'Unknown'));
    assert.equal(member(ui, 'Second phone label'), undefined);
    const authors = createQuoteAuthors({ own: () => h.ctx.aci, store: h.store, members: f.chats.members, profileName: f.profiles.name });
    assert.equal(authors.author(group, contactOnly), 'Phone label');
    assert.equal(authors.author(group, invitee), null);
    assert.equal(ui.by('details-members').children.length, 5);
    assert.equal(pixels(ui.row(resolved).children[0]), rowCanvas);
    const details = ui.by('details-toggle');
    details.dispatch('click');
    await ui.idle();
    assert.equal(pixels(ui.row(resolved).children[0]), rowCanvas);
    details.dispatch('click');
    await ui.until(() => Boolean(member(ui, resolved)), 'member portraits after reopening Details');
    const memberCalls = () => ui.calls.filter((call) => call.channel === 'profiles.view' && call.payload.index >= 0).length;
    const before = memberCalls();
    await f.chats.recordConversationActivity(group.id, { at: h.clock.now + 1, unreadCount: 1, mentioned: false });
    ui.tick(); await ui.rendered(2); await ui.idle();
    assert.equal(memberCalls(), before);
  } finally { await f.cleanup(); await m.cleanup(); }
});
test('the details portrait sits beside the title block, which takes the free space before Close', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<div class="details-head"><span id="details-avatar"[^>]*><\/span><div class="details-heading">/);
  assert.match(css, /\.details-heading \{ flex: 1; min-width: 0; \}/);
});
test('the New message picker searches the phone roster and excludes an equally matching resolved profile', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h);
  try {
    for (const [aci, name] of [[alice, 'Matching phone contact'], [profileOnly, 'Matching profile outside roster']]) {
      const commit = f.nextCommit();
      f.responses.set(profilePath(aci), wire(name, { avatar: false }));
      await f.profiles.learned(aci, peerKey.toString('base64'));
      await within(commit, 'picker candidate profile committed');
    }
    const ui = await loadChatsUi(f.call, { profiles: true });
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    ui.activateButton(ui.compose, 'Enter');
    await ui.until(() => ui.by('picker').dataset.state === 'ready', 'New message roster rendered');
    ui.type('Matching');
    assert.deepEqual(ui.by('picker-list').children.map((option) => option.textContent), ['Matching phone contact']);
    ui.type('outside roster');
    assert.equal(ui.by('picker-list').children.length, 0);
    ui.key(ui.by('picker-filter'), 'Enter');
    await ui.idle();
    assert.equal(ui.calls.some((call) => call.channel === 'chats.start'), false);
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('hide clears backing pixels, stale IPC replies are discarded, and unlock reauthorizes portraits', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h);
  try {
    const name = 'Protected portrait', commit = f.nextCommit();
    f.responses.set(profilePath(alice), wire(name));
    await f.profiles.learned(alice, peerKey.toString('base64'));
    await within(commit, 'protected profile committed');
    let hold = null;
    const ui = await loadChatsUi(async (channel, body) => {
      const answer = await f.call(channel, body);
      if (channel === 'profiles.view' && hold) {
        const gate = hold; hold = null; gate.entered.resolve();
        await gate.release.promise;
      }
      return answer;
    }, { profiles: true });
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    ui.activateButton(ui.row(name), 'Enter');
    const header = ui.by('conversation-avatar');
    await ui.until(() => pixels(header)?.bitmap, 'visible portrait painted');
    const previous = pixels(header);
    await ui.idle();
    const gate = { entered: deferred(), release: deferred() };
    hold = gate; ui.tick();
    await within(gate.entered.promise, 'authorized reply retained');
    ui.setHidden(true);
    assert.equal(previous.width, 0);
    assert.equal(previous.height, 0);
    assert.equal(previous.bitmap?.some((byte) => byte !== 0), false);
    gate.release.resolve();
    await ui.idle();
    assert.equal(pixels(header), null);
    f.protection.screenLocked(true);
    ui.setHidden(false);
    await ui.idle();
    assert.equal(pixels(header), null);
    f.protection.screenLocked(false);
    ui.tick();
    await ui.until(() => pixels(header)?.bitmap, 'fresh authorized portrait after unlock');
    const revealed = pixels(header);
    await f.chats.removeLocal(f.chats.members().find((chat) => chat.aci === alice).id);
    ui.tick();
    await ui.until(() => ui.row(name) === null && revealed.width === 0 && revealed.height === 0, 'delisted portrait backing pixels cleared');
  } finally { await f.cleanup(); await m.cleanup(); }
});
