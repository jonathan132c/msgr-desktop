// MSGR-33.8-DESKTOP (renderer): the screenshot dot through the VERBATIM shots-dot.js + chats.js + profile.js (+ contact-profile.js,
// groups.js) in fake-DOM vm contexts (fixtures/chats/chats-ui.mjs, fixtures/groups/groups-ui.mjs), every bridge call answered by the
// production dispatcher over the REAL Profiles, the real chat list and a fake relay built to the MSGR-33.2-SERVER contract text
// (fixtures/profile/harness.mjs). What a screen reader is told is read with the accname subset (fixtures/verified-badge/accname.mjs);
// the shipped CSS is resolved through the shipped tokens (fixtures/verified-badge/css.mjs). The node DOM does no layout: placement
// and paint are MEASURED in Electron by test/layout/shots-dot.mjs (gated by workspace-layout.test.mjs). Every wait is on a signal the
// scripts write, bounded and named. Pre-fix red run: test/fixtures/screenshot-dot/prefix-red.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { readApplied, syncNamespace, linkedStateRecordId } from '../dist/main/sync.js';
import { contactProfileFixture } from './fixtures/contact-profile/state.mjs';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { loadGroupsUi } from './fixtures/groups/groups-ui.mjs';
import { alice, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerKey, profileFixture, profilePath, wire, within } from './fixtures/profile/harness.mjs';
import { flagsFalseVector, flagsTrueVector, sealFlags } from './fixtures/profile/flags.mjs';
import { accessibleName, excluded } from './fixtures/verified-badge/accname.mjs';
import { cascadedOn, contexts, shotsDotStyle } from './fixtures/verified-badge/css.mjs';
import { second } from './fixtures/sounds/sounds-ui.mjs';

const keyText = peerKey.toString('base64'), peerName = 'Fresh synthetic peer', memberName = 'Roster synthetic peer';
const isDot = (node) => typeof node.getAttribute === 'function' && node.getAttribute('data-shots-dot') !== null;
const dotsOf = (avatar) => avatar.children.filter(isDot);
const profileMember = (ui, name) => ui.by('details-members').children.find((row) => row.children[1].textContent === name);

/** One window over the real stack: alice's profile (with `flags`) resolved, the chat list rendered. `forge` rewrites a chats.list answer. */
async function windowWith(flags, { forge = null, profile = true, groupMember = false } = {}) {
  const m = await messagesFixture(), f = profileFixture(m.h);
  try {
    f.responses.set(profilePath(alice), wire(peerName, { flags }));
    const commit = f.nextCommit();
    await f.profiles.learned(alice, keyText);
    await within(commit, 'alice profile committed');
    if (groupMember) {
      const state = readApplied(m.h.store());
      await m.h.store().put(syncNamespace, linkedStateRecordId, { ...state, groups: state.groups.map((g) => g.groupId === groupId
        ? { ...g, members: [...g.members, { aci: alice, role: 'member' }] } : g) });
    }
    const ui = await loadChatsUi(async (channel, payload) => {
      const answer = await f.call(channel, payload);
      return forge && channel === 'chats.list' && answer.found ? forge(answer) : answer;
    }, { profiles: profile });
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    await ui.until(() => ui.row(peerName) !== null, 'the peer row listed');
    const title = (kind) => f.chats.members().find((c) => c.row.kind === kind).row.title;
    return { m, f, ui, title, cleanup: async () => { await f.cleanup(); await m.cleanup(); } };
  } catch (error) { await f.cleanup(); await m.cleanup(); throw error; }
}
const rowAvatar = (ui, title) => ui.row(title).children[0];

test('MSGR-33.8 AC3: a person whose flag is true wears ONE dot named "Allows screenshots" at the avatar; the row is named for it', async () => {
  const w = await windowWith(flagsTrueVector);
  try {
    const avatar = rowAvatar(w.ui, peerName);
    await w.ui.until(() => avatar.children.some((child) => child.tagName === 'CANVAS'), 'the picture renders beside the dot');
    const [dot] = dotsOf(avatar);
    assert.equal(dotsOf(avatar).length, 1);
    assert.equal(dot.parentNode, avatar, 'the dot is the avatar\'s direct child');
    assert.equal(accessibleName(dot), 'Allows screenshots');
    assert.equal(excluded(dot), false, 'no aria-hidden ancestor hides it');
    assert.deepEqual([avatar.dataset.shots, avatar.getAttribute('role'), avatar.getAttribute('aria-hidden'), accessibleName(avatar)], ['true', 'group', null, peerName]);
    assert.ok(String(w.ui.row(peerName).getAttribute('aria-label')).split(', ').includes('allows screenshots'));
    assert.equal(w.ui.row(peerName).dataset.allowsShots, 'true');
  } finally { await w.cleanup(); }
});

test('MSGR-33.8 AC3 (shipped CSS): top-left, max(8px, 25%), the warn colour and a 2px ring in the page background, in all four theme contexts', async () => {
  for (const context of contexts) {
    const style = await shotsDotStyle(context);
    assert.deepEqual([style.position, style.top, style.left, style.width, style.height, style.radius], ['absolute', '0', '0', 'max(8px, 25%)', 'max(8px, 25%)', '50%'], context.name);
    // MSGR-27.10-DESKTOP: a warn fill is the warn fade (warn-1 to warn-2), never the flat --warn, which is text only.
    assert.equal(style.background, style.warnFade, `${context.name}: the resolved --color-warn-fade`);
    assert.match(style.background.replace(/\s+/g, ''), /^linear-gradient\(135deg,#DE2D350%,#B01820100%\)$/i, `${context.name}: warn-1 to warn-2 at 135 degrees`);
    assert.equal(style.ring, `0 0 0 2px ${style.page}`, `${context.name}: the 2px ring is the resolved --color-bg`);
    assert.deepEqual([style.host.position, style.host.overflow], ['relative', 'visible'], 'the host stops clipping so the corner dot shows');
    assert.equal(style.layer, '1');
  }
  assert.equal((await shotsDotStyle(contexts[0])).warn, '#FF6B6B');
  assert.equal((await shotsDotStyle(contexts[1])).warn, '#C81E28');
});

test('MSGR-33.8 AC3 (shipped CSS cascade): every host wearing the dot stops clipping, the rail tile and the details avatar included', async () => {
  const el = (tag, id, classes, attrs = {}, ancestors = []) => ({ tag, id, classes, attrs, ancestors });
  const rail = el('nav', 'rail', ['rail']), details = el('aside', 'details', ['details']), head = el('div', null, ['details-head']);
  const hosts = {
    'chat row avatar': el('span', null, ['avatar'], { 'data-profile-ref': 'r', 'data-shots': 'true' }, [el('div', null, ['chat-row'])]),
    'group member avatar': el('span', null, ['avatar'], { 'data-shots': 'true' }, [details, el('li', null, ['profile-member'])]),
    'rail own-profile tile': el('span', 'rail-profile', ['rail-item', 'rail-profile'], { 'data-shots': 'true' }, [rail]),
    'details avatar': el('span', 'details-avatar', ['avatar'], { 'data-profile-ref': 'r', 'data-shots': 'true' }, [details, head]),
  };
  for (const [name, host] of Object.entries(hosts)) {
    const won = await cascadedOn(host, 'overflow');
    assert.equal(won?.value, 'visible', `${name}: overflow is won by ${won?.selector}`);
    const off = await cascadedOn({ ...host, attrs: { ...host.attrs, 'data-shots': 'false' } }, 'overflow');
    assert.notEqual(off?.value, 'visible', `${name}: control, without the dot the host still clips (${off?.selector})`);
  }
  // The Add members tiles (groups-add.js) never clip; the dot needs them to be its positioned anchor while it shows.
  const dialog = el('div', 'group-add-dialog', ['group-add']);
  for (const cls of ['group-add-tile', 'group-add-chip-tile']) {
    const host = el('span', null, [cls], { 'data-shots': 'true' }, [dialog]);
    assert.equal((await cascadedOn(host, 'position'))?.value, 'relative', `${cls}: the dot's anchor`);
    assert.notEqual((await cascadedOn({ ...host, attrs: { 'data-shots': 'false' } }, 'position'))?.value, 'relative', `${cls}: control, no dot no anchor`);
  }
});

for (const [name, flags] of [['the false vector', flagsFalseVector], ['no flagsCiphertext at all', undefined],
  ['a tampered ciphertext (a decrypt failure)', flagsTrueVector.replace(/^./, 'B').replace(/.$/, 'A')], ['a flag sealed under another key', sealFlags(Buffer.alloc(32, 0x66), true)]]) {
  test(`MSGR-33.8 AC3 negative: ${name} draws no dot and the name and avatar still render`, async () => {
    const w = await windowWith(flags);
    try {
      const avatar = rowAvatar(w.ui, peerName);
      await w.ui.until(() => avatar.children.some((child) => child.tagName === 'CANVAS'), 'the picture renders');
      assert.deepEqual(dotsOf(avatar), []);
      assert.deepEqual([avatar.dataset.shots, avatar.getAttribute('aria-hidden')], ['false', 'true']);
      assert.ok(!String(w.ui.row(peerName).getAttribute('aria-label')).includes('allows screenshots'));
    } finally { await w.cleanup(); }
  });
}

test('MSGR-33.8 AC3 negative: a forged group or Note to Self answer claiming the flag draws nothing (the kind is re-checked here)', async () => {
  const w = await windowWith(flagsTrueVector, { forge: (answer) => (answer.kind === 'direct' ? answer : { ...answer, allowsShots: true }) });
  try {
    assert.equal(dotsOf(rowAvatar(w.ui, peerName)).length, 1, 'positive control');
    for (const kind of ['group', 'noteToSelf']) {
      const title = w.title(kind);
      assert.deepEqual(dotsOf(rowAvatar(w.ui, title)), [], kind);
      assert.equal(w.ui.row(title).dataset.allowsShots, 'false');
    }
  } finally { await w.cleanup(); }
});

test('MSGR-33.8 AC4 header: the open direct chat\'s avatar wears the dot, a group header never does', async () => {
  const w = await windowWith(flagsTrueVector);
  try {
    w.ui.activateButton(w.ui.row(peerName), 'Enter');
    const header = w.ui.by('conversation-avatar');
    await w.ui.until(() => dotsOf(header).length === 1, 'the header avatar shows the dot');
    assert.equal(accessibleName(dotsOf(header)[0]), 'Allows screenshots');
    assert.equal(header.getAttribute('role'), 'group');
    w.ui.activateButton(w.ui.row(w.title('group')), 'Enter');
    await w.ui.until(() => w.ui.by('conversation-name').textContent === w.title('group'), 'the group header opened');
    await w.ui.idle();
    assert.deepEqual(dotsOf(header), []);
    assert.equal(header.getAttribute('role'), 'img', 'back to the header\'s own named image');
  } finally { await w.cleanup(); }
});

test('MSGR-33.8 AC4 group details: a member whose flag is true wears the dot, the group portrait and a member without one wear none', async () => {
  const w = await windowWith(flagsTrueVector, { groupMember: true });
  try {
    w.ui.activateButton(w.ui.row(w.title('group')), 'Enter');
    await w.ui.until(() => profileMember(w.ui, peerName) !== undefined, 'the roster lists the member');
    const member = profileMember(w.ui, peerName).children[0];
    await w.ui.until(() => dotsOf(member).length === 1, 'the member avatar shows the dot');
    assert.equal(accessibleName(dotsOf(member)[0]), 'Allows screenshots');
    assert.equal(profileMember(w.ui, peerName).children[1].getAttribute('aria-hidden'), 'true', 'the name is announced once, by the dotted avatar');
    assert.deepEqual(dotsOf(w.ui.by('details-avatar')), [], 'the group portrait');
    const others = w.ui.by('details-members').children.filter((row) => row.children[1].textContent !== peerName);
    assert.ok(others.length > 0, 'control: other members are listed');
    for (const row of others) {
      assert.deepEqual(dotsOf(row.children[0]), [], row.children[1].textContent);
      assert.equal(row.children[1].getAttribute('aria-hidden'), null, 'a member without the dot keeps its name span');
    }
  } finally { await w.cleanup(); }
});

test('MSGR-33.8 updates: a flag the phone turns off or on moves the revision once and the dot follows on the next poll in row, header and member, without a restart', async () => {
  const w = await windowWith(flagsTrueVector, { groupMember: true });
  try {
    const { f, ui } = w;
    ui.activateButton(ui.row(peerName), 'Enter');
    await ui.until(() => dotsOf(ui.by('conversation-avatar')).length === 1, 'header dot');
    const status = async () => (await f.call('chats.status')).revision;
    const before = await status();
    f.responses.set(profilePath(alice), wire(peerName, { flags: flagsFalseVector, version: 'v2' }));
    await f.profiles.refreshKnown('launch');
    const off = await status();
    assert.notEqual(off, before);
    assert.equal(await status(), off, 'the revision moved exactly once');
    ui.tick(); await second(ui);
    await ui.until(() => dotsOf(rowAvatar(ui, peerName)).length === 0 && dotsOf(ui.by('conversation-avatar')).length === 0, 'the dot is gone from the row and the header');
    f.responses.set(profilePath(alice), wire(peerName, { flags: flagsTrueVector, version: 'v3' }));
    await f.profiles.refreshKnown('launch');
    ui.tick(); await second(ui);
    await ui.until(() => dotsOf(rowAvatar(ui, peerName)).length === 1 && dotsOf(ui.by('conversation-avatar')).length === 1, 'the dot is back');
  } finally { await w.cleanup(); }
});

test('MSGR-33.8 R6: the verified badge (bottom-right) and the dot (top-left) coexist, a repaint never stacks either, and both facts are in the names', async () => {
  // chats.list is forged to say the direct row is verified too (as verified-badge-ui.test.mjs's hooks.forge does): chats.js runs the
  // badge's mark and then the dot's on every paint.
  const w = await windowWith(flagsTrueVector, { forge: (answer) => (answer.kind === 'direct' ? { ...answer, verified: true } : answer) });
  try {
    const avatar = rowAvatar(w.ui, peerName), badges = () => avatar.children.filter((n) => n.getAttribute('data-verified-badge') !== null);
    assert.deepEqual([badges().length, dotsOf(avatar).length], [1, 1]);
    assert.deepEqual([avatar.getAttribute('role'), accessibleName(avatar)], ['group', `${peerName}, verified`], 'the host is named once, with the verified fact');
    assert.deepEqual(String(w.ui.row(peerName).getAttribute('aria-label')).split(', ').slice(0, 3), [peerName, 'verified', 'allows screenshots']);
    w.ui.tick(); await second(w.ui); w.ui.tick(); await second(w.ui);
    assert.deepEqual([badges().length, dotsOf(avatar).length], [1, 1], 'repainted rows keep exactly one of each');
    assert.equal(accessibleName(dotsOf(avatar)[0]), 'Allows screenshots');
  } finally { await w.cleanup(); }
});

test('MSGR-33.8 extra surface: the rail\'s own-profile tile reads the account\'s own flag (Note to Self index 0)', async () => {
  const w = await windowWith(flagsTrueVector);
  try {
    const { f, m, ui } = w, key = Buffer.from(m.h.ctx.profileKey());
    f.responses.set(profilePath(m.h.ctx.aci), wire('Own synthetic name', { key, avatar: false, flags: sealFlags(key, true) }));
    assert.equal(await f.profiles.refreshOwn(), 'updated');
    ui.tick(); await second(ui);
    const rail = ui.by('rail-profile');
    await ui.until(() => dotsOf(rail).length === 1, 'the rail tile shows the dot');
    assert.equal(rail.getAttribute('role'), 'group');
    assert.deepEqual(dotsOf(rowAvatar(ui, w.title('noteToSelf'))), [], 'the Note to Self row itself never does');
  } finally { await w.cleanup(); }
});

test('MSGR-33.8 extra surface: the contact profile\'s large avatar wears the dot when profiles.view says so', async () => {
  const x = await contactProfileFixture();
  let c;
  try {
    x.profile.allowsShots = true;
    c = await loadChatsUi((channel, payload) => x.call(channel, JSON.parse(JSON.stringify(payload))),
      { wide: true, safety: true, timer: true, block: true, composer: true, contactProfile: true });
    await c.rendered(1);
    await c.until(() => c.row('Alice Liddell') !== null, 'Alice listed');
    c.row('Alice Liddell').click();
    await c.idle();
    const panel = c.by('contact-profile'), loads = () => Number(panel.dataset.loads ?? 0), before = loads();
    c.by('conversation-identity').dispatch('click', { isTrusted: true });
    await c.until(() => loads() > before, 'the profile answered');
    assert.equal(dotsOf(c.by('contact-profile-avatar')).length, 1);
    x.profile.allowsShots = false;
    c.tick(); await c.until(() => dotsOf(c.by('contact-profile-avatar')).length === 0, 'the dot follows the next read');
  } finally { await c?.idle(); await x.settled('contact profile settled'); await x.cleanup(); }
});

test('MSGR-33.8 extra surface: the New group picker\'s rows wear the dot for a contact chats.contact says allows screenshots', async () => {
  const x = await groupsFixture({ safety: true });
  try {
    const handlers = { ...x.handlers, 'chats.contact': async (payload) => {
      const answer = await x.handlers['chats.contact'](payload);
      return answer.found ? { ...answer, allowsShots: answer.name === 'Alice Liddell' } : answer;
    } };
    const ui = await loadGroupsUi(handlers);
    ui.setAvatarAnswer((detail) => { detail.initials = 'AL'; detail.tint = 'blue'; });
    ui.click('group-new'); await ui.idle('contacts listed');
    const people = ui.by('group-create-list').children, alicePerson = people.find((p) => p.dataset.name === 'Alice Liddell'), other = people.find((p) => p.dataset.name !== 'Alice Liddell');
    assert.equal(dotsOf(alicePerson.children[0]).length, 1);
    assert.deepEqual(dotsOf(other.children[0]), []);
    assert.equal(accessibleName(alicePerson), 'Alice Liddell, allows screenshots', 'the checkbox is named once, with the fact');
  } finally { await x.cleanup(); }
});
