// MSGR-30.3-DESKTOP through the verbatim renderer scripts (fixtures/chats/chats-ui.mjs: verified-badge.js + ui.js + chats.js, and
// with `safety` / `contactProfile` / `multichat` safety.js, contact-profile.js and multichat.js, in one vm context per window)
// over the production dispatcher and the REAL verification state (fixtures/messages/harness.mjs `safety: true`: the real encrypted
// store, libsignal peers, account sync and safety-numbers.ts). A phone's verify is the own-device verifySync receive path. Every
// wait is on a script's own data-* signal (second(): one chat-list poll answered), bounded and named. What a screen reader is
// told is read with the accname subset (fixtures/verified-badge/accname.mjs); the real Chromium AX tree, placement, clipping and
// paint are MEASURED in Electron by test/layout/verified-badge.mjs (gated by workspace-layout.test.mjs). Add members runs
// groups.js over the real chats.contact (fixtures/groups/groups-ui.mjs).
// Pre-fix red run: test/fixtures/verified-badge/prefix-red.mjs (retained/msgr-30-3-prefix-red.log).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { IdentityKeyPair } from '@signalapp/libsignal-client';
import { createChatLayout } from '../dist/main/chat-layout.js';
import { chatLayoutBoundary } from '../dist/main/chat-layout-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { loadGroupsUi } from './fixtures/groups/groups-ui.mjs';
import { alice, bob, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerDevice } from './fixtures/messages/peers.mjs';
import { second } from './fixtures/sounds/sounds-ui.mjs';
import { accessibleName } from './fixtures/verified-badge/accname.mjs';

const ALICE = 'Alice Liddell', GROUP = 'Book club', SELF = 'Note to Self';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const clone = (payload) => JSON.parse(JSON.stringify(payload));
const pinnedOf = (f, aci) => f.h.store().get('inbox', `peer-identity/${aci}`)?.value ?? null;
const anotherKey = () => Buffer.from(IdentityKeyPair.generate().publicKey.serialize()).toString('base64');
const sealPath = (await read('design/exports/DesktopContactInfo.dc.html')).match(/<path d="(M10\.49 1\.74Q[^"]+)" fill="url\(#vfade\)"/)[1];
const checkPath = 'M7.6 12.3l3 3 5.8-6.2';

/** Alice (and, with `withBob`, Bob through the group hand-off) pinned by sends the peers read, as safety-hold.test.mjs does. */
async function pinned({ withBob = false } = {}) {
  const f = await messagesFixture({ safety: true });
  await f.call('messages.send', { ref: await f.ref(ALICE), text: 'quartz-badge-ui-first', quoteRef: '' });
  await f.settled('Alice pinned');
  for (const n of [1, 2]) await f.reads(f.device(alice, n));
  if (withBob) { await f.call('messages.send', { ref: await f.ref(GROUP), text: 'quartz-badge-ui-group', quoteRef: '' }); await f.settled('Bob pinned by the group hand-off'); }
  return f;
}
/** This account's phone marks `aci` verified under `key` (default: the pinned key) over the own-device receive path. */
async function phoneVerifies(f, aci, key = pinnedOf(f, aci)) {
  f.h.clock.now += 1000;
  await f.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: aci, identityKey: key }]);
  await f.settled('phone verified');
}
/** Alice re-registers under a fresh identity; the next send discovers it and records the change. */
async function changeAlice(f) {
  const identity = Buffer.from(IdentityKeyPair.generate().serialize());
  f.accounts.set(alice, [1, 2].map((n) => peerDevice({ aci: alice, deviceId: n, identity, registrationId: 8000 + n })));
  await f.call('messages.send', { ref: await f.ref(ALICE), text: 'quartz-badge-ui-discovers', quoteRef: '' }); await f.settled('change discovered');
}
/** One renderer window over `f`: the production dispatcher answers (payloads JSON-cloned as IPC does); `hooks` are the test's edge seams. */
async function open(f, layout, hooks, options) {
  const layoutHandlers = chatLayoutBoundary(() => layout);
  const bridge = async (channel, payload) => {
    if (hooks.down && channel === 'chats.status') throw new Error('ipc down');
    if (channel === 'chats.layout' || channel === 'chats.setLayout') return dispatchCapability(layoutHandlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const answer = await f.call(channel, clone(payload));
    // A compromised answer: a group or Note to Self row claiming to be verified (the renderer must not trust it).
    return hooks.forge && channel === 'chats.list' && answer.found && answer.kind !== 'direct' ? { ...answer, verified: true } : answer;
  };
  const c = await loadChatsUi((channel, payload) => bridge(channel, clone(payload)), options);
  await c.rendered(1);
  await c.until(() => c.row(ALICE) !== null, 'Alice listed');
  return c;
}
async function setup(f, options = {}) {
  const layout = createChatLayout({ store: () => f.h.store(), linked: () => f.h.context().state === 'ready-for-initial-sync', rows: () => f.h.chats.rows().map((r) => r.ref) });
  const hooks = { down: false, forge: false };
  return { layout, hooks, window: (extra = {}) => open(f, layout, hooks, { safety: true, contactProfile: true, multichat: true, search: true, ...options, ...extra }) };
}
const isBadge = (n) => n.getAttribute('data-verified-badge') !== null;
const avatarOf = (c, title) => c.row(title).children[0];
/** What an avatar SHOWS: its badges (attributes + paths), its flag, what a screen reader is told of it and whether its row's label says "verified". */
const shows = (c, title) => {
  const avatar = avatarOf(c, title), badges = avatar.children.filter(isBadge);
  return { badges: badges.map((b) => ({ attrs: { ...b.attrs }, paths: b.children.map((p) => [p.getAttribute('class'), p.getAttribute('d')]) })), flag: avatar.dataset.verified,
    role: avatar.getAttribute('role'), hidden: avatar.getAttribute('aria-hidden'), name: accessibleName(avatar),
    rowVerified: String(c.row(title).getAttribute('aria-label')).split(', ').includes('verified') };
};
const onlyBadge = { badges: [{ attrs: { class: 'verified-badge', 'data-verified-badge': '', viewBox: '0 0 24 24', 'aria-hidden': 'true' },
  paths: [['verified-seal', sealPath], ['verified-check', checkPath]] }] };
const loads = (c) => Number(c.by('safety').dataset.loads ?? 0);
/** Alice's chat open, then (as a user) the profile, the Verify safety number screen and a TRUSTED Mark as verified. */
async function markVerifiedHere(c) {
  c.row(ALICE).click();
  await c.until(() => loads(c) >= 1, 'first safety.status answered');
  c.by('conversation-identity').dispatch('click', { isTrusted: true });
  await c.until(() => !c.by('contact-profile').hidden, 'the contact profile opened');
  c.by('contact-profile-verify').dispatch('click', { isTrusted: true });
  await c.until(() => !c.by('safety').hidden, 'the Verify safety number screen opened');
  c.by('safety-verify').dispatch('click', { isTrusted: false });
  await c.idle();
  assert.equal(c.by('safety').dataset.state, 'unverified', 'a script-made click verifies nothing');
  const before = loads(c);
  c.by('safety-verify').dispatch('click', { isTrusted: true });
  await c.until(() => loads(c) > before, 'reloaded after verify');
}
const revisionOf = async (f) => (await f.call('chats.status')).revision;

test('MSGR-30.3 AC1 / AC5 snapshot: a verified direct row wears the artboard\'s badge at its avatar and is named "verified"; an unverified row, a group and Note to Self wear none', async () => {
  const f = await pinned(), s = await setup(f);
  try {
    const c = await s.window();
    const unverified = { badges: [], flag: 'false', role: null, hidden: 'true', name: '', rowVerified: false };
    assert.deepEqual(shows(c, ALICE), unverified, 'control: pinned but never verified shows nothing');
    await phoneVerifies(f, alice); await second(c);
    assert.deepEqual(shows(c, ALICE), { ...onlyBadge, flag: 'true', role: 'img', hidden: null, name: `${ALICE}, verified`, rowVerified: true });
    assert.match(c.row(ALICE).getAttribute('aria-label'), /^Alice Liddell, verified(, |$)/, 'the row label is <name>, verified, <time>...');
    assert.match(shows(c, ALICE).name, /verified/i, 'AC5: the avatar\'s accessible name contains "verified"');
    for (const title of [GROUP, SELF]) assert.deepEqual(shows(c, title), unverified, `${title}: never a badge`);
    assert.equal(c.row(ALICE).dataset.verified, 'true'); assert.equal(c.row(GROUP).dataset.verified, 'false');
    // The badge stays one node through paints that change the row (a new unread count rewrites it in place), never stacking.
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'quartz-badge-ui-second', quoteRef: '' }); await f.settled('second send');
    await second(c);
    assert.equal(avatarOf(c, ALICE).children.filter(isBadge).length, 1, 'exactly one badge after a repaint');
  } finally { await c0(s, f); }
});
async function c0(s, f) { await s.layout.settled(); await f.cleanup(); }

test('MSGR-30.3 AC2: Mark as verified here, turning it off on the phone and on again here, a phone\'s verify, a superseding verify and a safety number change reach EVERY open window (list and Multi list) on its next poll, without a restart', async () => {
  const f = await pinned(), s = await setup(f);
  try {
    const w1 = await s.window(), w2 = await s.window({ safety: false, contactProfile: false });
    w1.by('multi-toggle').click();
    await w1.until(() => w1.workspace.dataset.multi === 'true', 'Multi on in window 1');
    const both = (expected) => assert.deepEqual([shows(w1, ALICE).badges.length, shows(w2, ALICE).badges.length], expected);
    both([0, 0]);
    const r0 = await revisionOf(f);
    // Window 1: a TRUSTED Mark as verified on this device.
    await markVerifiedHere(w1);
    const r1 = await revisionOf(f);
    assert.notEqual(r1, r0, 'the revision moved for the verification');
    await second(w1); await second(w2);
    both([1, 1]);
    assert.equal(w1.workspace.dataset.multi, 'true', 'window 1 still shows its Multi list');
    assert.equal(await revisionOf(f), r1, 'and it moved exactly once');
    // An idle poll repaints nothing (the same badge node), and a rejected poll keeps the last badges.
    const node = avatarOf(w2, ALICE).children.find(isBadge);
    await second(w2); assert.equal(avatarOf(w2, ALICE).children.find(isBadge), node, 'no repaint on an idle poll');
    s.hooks.down = true; await second(w2); s.hooks.down = false;
    both([1, 1]);
    // The phone turns Mark as verified OFF (verifySync naming no key): the badge goes from both lists, and window 1's safety screen
    // is back to Not verified with Mark as verified offered again.
    const r2 = await revisionOf(f);
    await phoneVerifies(f, alice, '');
    assert.notEqual(await revisionOf(f), r2, 'turning verification off moved the revision');
    await second(w1); await second(w2);
    both([0, 0]);
    assert.deepEqual([shows(w1, ALICE).name, shows(w2, ALICE).name, shows(w2, ALICE).rowVerified], ['', '', false], 'no "verified" name left in either list');
    assert.equal(w1.workspace.dataset.multi, 'true', 'window 1 still shows its Multi list');
    w1.tick(); await w1.until(() => w1.by('safety').dataset.state === 'unverified', 'window 1 re-read: unverified');
    assert.equal(w1.by('safety-verify').hidden, false, 'Mark as verified is offered again');
    // Turning it back on (here, trusted) brings it back everywhere.
    const before = loads(w1);
    w1.by('safety-verify').dispatch('click', { isTrusted: true });
    await w1.until(() => loads(w1) > before, 'reloaded after the second verify');
    await second(w1); await second(w2);
    both([1, 1]);
    // Another own device supersedes verify:<aci> naming another key: the badge goes everywhere.
    await phoneVerifies(f, alice, anotherKey());
    await second(w1); await second(w2);
    both([0, 0]);
    // The phone verifies the pinned key: it returns everywhere.
    await phoneVerifies(f, alice);
    await second(w1); await second(w2);
    both([1, 1]);
    // A safety number change clears it everywhere; a trusted Accept keeps it off (Accept is not Verify).
    await changeAlice(f); await second(w1); await second(w2);
    both([0, 0]);
    await w1.until(() => !w1.by('safety-changed').hidden, 'the changed warning shows in window 1');
    w1.by('safety-accept').dispatch('click', { isTrusted: true });
    await w1.until(() => w1.by('safety').dataset.state === 'unverified', 'accepted: unverified again');
    await second(w1); await second(w2);
    both([0, 0]);
  } finally { await c0(s, f); }
});

test('MSGR-30.3 AC3: the conversation header and the contact profile title show the badge next to a verified name and hide it again; the group header never does', async () => {
  const f = await pinned(), s = await setup(f);
  try {
    const c = await s.window({ multichat: false, search: false });
    const header = () => ({ hidden: c.by('conversation-verified').hidden, badges: c.by('conversation-verified').children.filter(isBadge).length });
    const profile = () => ({ hidden: c.by('contact-profile-verified').hidden, badges: c.by('contact-profile-verified').children.filter(isBadge).length });
    c.row(ALICE).click();
    await c.until(() => loads(c) >= 1, 'first safety.status answered');
    assert.deepEqual([header().hidden, profile().hidden], [true, true], 'control: not verified');
    assert.deepEqual([header().badges, profile().badges], [1, 1], 'each host already holds ONE shared badge, shown only while verified');
    await phoneVerifies(f, alice);
    c.tick(); await c.until(() => !c.by('conversation-verified').hidden, 'the header badge shows once safety.js re-read');
    c.by('conversation-identity').dispatch('click', { isTrusted: true });
    await c.until(() => !c.by('contact-profile').hidden, 'the contact profile opened');
    assert.deepEqual([header(), profile()], [{ hidden: false, badges: 1 }, { hidden: false, badges: 1 }], 'both show the badge');
    const seal = (id) => c.by(id).children.find(isBadge).children.map((p) => p.getAttribute('d'));
    assert.deepEqual([seal('conversation-verified'), seal('contact-profile-verified')], [[sealPath, checkPath], [sealPath, checkPath]], 'the artboard\'s seal and check, in both');
    // A safety number change hides both again.
    await changeAlice(f); c.tick();
    await c.until(() => c.by('conversation-verified').hidden, 'the header badge is gone after the change');
    await c.idle();
    assert.deepEqual([header().hidden, profile().hidden], [true, true]);
    // Opening a group, even if its row claimed to be verified, never shows the header badge.
    c.row(GROUP).click(); assert.equal(c.by('conversation-verified').hidden, true);
  } finally { await c0(s, f); }
});

test('MSGR-30.3 AC4: with every member verified, a group row and Note to Self still show no badge and no "verified" name; a forged group answer changes nothing', async () => {
  const f = await pinned({ withBob: true }), s = await setup(f);
  try {
    await phoneVerifies(f, alice); await phoneVerifies(f, bob);
    assert.deepEqual([...f.safety.verifiedPeers([alice, bob])].sort(), [alice, bob].sort(), 'precondition: both members are verified');
    const c = await s.window({ multichat: false, search: false });
    assert.equal(shows(c, ALICE).badges.length, 1, 'positive control in the same snapshot: Alice\'s DIRECT row wears it');
    const none = { badges: [], flag: 'false', role: null, hidden: 'true', name: '', rowVerified: false };
    assert.deepEqual(shows(c, GROUP), none, 'the group row, every member verified');
    assert.doesNotMatch(String(c.row(GROUP).getAttribute('aria-label')), /verified/i);
    assert.deepEqual(shows(c, SELF), none);
    c.row(GROUP).click(); assert.equal(c.by('conversation-verified').hidden, true, 'the group header shows no badge');
    // Defence in depth: a stubbed answer forging verified: true on a group / Note to Self row paints nothing.
    s.hooks.forge = true; await f.call('messages.send', { ref: await f.ref(GROUP), text: 'quartz-badge-ui-forge', quoteRef: '' }); await f.settled('group send moves the revision');
    await second(c);
    for (const title of [GROUP, SELF]) assert.deepEqual(shows(c, title).badges, [], `${title}: a forged verified:true paints no badge`);
    assert.equal(c.row(GROUP).dataset.verified, 'false');
  } finally { await c0(s, f); }
});

test('MSGR-30.3 AC5: a verified avatar\'s accessible name contains "verified", an unverified one has none, and the same avatar goes back to none after a safety number change', async () => {
  const f = await pinned(), s = await setup(f);
  try {
    const c = await s.window({ multichat: false, search: false });
    const name = () => accessibleName(avatarOf(c, ALICE));
    assert.equal(name(), '', 'an unverified avatar is decorative: aria-hidden, no name');
    await phoneVerifies(f, alice); await second(c);
    assert.equal(name(), `${ALICE}, verified`); assert.match(name(), /verified/i);
    assert.match(accessibleName(c.row(ALICE)), /^Alice Liddell, verified(, |$)/, 'the row names it too, once');
    assert.match(accessibleName(avatarOf(c, GROUP)) + accessibleName(avatarOf(c, SELF)), /^$/, 'the group and Note to Self avatars say nothing');
    await changeAlice(f); await second(c);
    assert.deepEqual([name(), avatarOf(c, ALICE).getAttribute('aria-hidden'), avatarOf(c, ALICE).getAttribute('role')], ['', 'true', null]);
  } finally { await c0(s, f); }
});

test('MSGR-30.3 Add members: the picker\'s rows lead with an avatar and a verified contact wears the badge; the checkbox is named once', async () => {
  const x = await groupsFixture({ safety: true });
  try {
    await x.f.call('messages.send', { ref: await x.f.ref(ALICE), text: 'quartz-badge-ui-picker', quoteRef: '' }); await x.f.settled('Alice pinned');
    for (const n of [1, 2]) await x.f.reads(x.f.device(alice, n));
    await phoneVerifies(x.f, alice);
    const ui = await loadGroupsUi(x.handlers);
    ui.setAvatarAnswer((detail) => { detail.initials = detail.title === ALICE ? 'AL' : 'UN'; detail.tint = 'blue'; });
    ui.click('group-new'); await ui.idle('contacts listed');
    const people = ui.by('group-create-list').children, [first, second] = [people.find((p) => p.dataset.name === ALICE), people.find((p) => p.dataset.name === 'Unknown')];
    const [avatar, other] = [first.children[0], second.children[0]];
    assert.deepEqual([first.children.map((n) => n.className.split(' ')[0]), avatar.className, avatar.textContent], [['avatar', 'group-person-name', 'group-check'], 'avatar group-person-avatar tint-blue', 'AL'],
      'the row is [avatar, name, check box]; the avatar\'s initials and tint are chats.js\'s answer');
    assert.deepEqual(ui.avatarAsks.length, 2, 'asked once per contact');
    assert.deepEqual(avatar.children.filter(isBadge).map((b) => b.children.map((p) => p.getAttribute('d'))), [[sealPath, checkPath]], 'Alice, verified: the artboard\'s badge on the avatar');
    assert.deepEqual(other.children.filter(isBadge), [], 'Bob, never verified: none');
    assert.deepEqual([accessibleName(avatar), accessibleName(other)], [`${ALICE}, verified`, ''], 'the avatars\' names');
    assert.deepEqual([accessibleName(first), accessibleName(second)], [`${ALICE}, verified`, 'Unknown'], 'each checkbox is named once, never "Alice, verified Alice"');
    assert.equal(first.getAttribute('aria-checked'), 'false', 'the row is still an unchecked checkbox');
  } finally { await x.cleanup(); }
});
