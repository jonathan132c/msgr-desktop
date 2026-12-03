// MSGR-18.3-DESKTOP through the verbatim renderer scripts (fixtures/chats/chats-ui.mjs `safety`, `composer`, `timer`, `block`,
// `contactProfile`: ui.js + chats.js + compose.js + timer.js + safety.js + block.js + contact-profile.js in one vm context) over
// the production dispatcher and the real message path (fixtures/contact-profile/state.mjs: fixtures/messages/harness.mjs with
// real libsignal peers, the production disappearing and Block services, msgr-server's block routes at the fake relay edge). The
// ONE answer not from the production dispatcher is profiles.view (the Profile name row's decrypted name): the profile fetch and
// decryption have their own suites (profiles.test.mjs / profile-ui.test.mjs), so `named` answers it in its exact registry shape.
// Every action is a trusted (isTrusted) activation unless the test says otherwise; waits are on the scripts' own data-* signals
// and painted values (until(), bounded and named), never a sleep.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { ALICE, USERNAME, alice, profileFixture } from './fixtures/contact-profile/state.mjs';

const PROFILE_NAME = 'Alice L.';
const named = (name) => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: name !== '', name, about: '', members: 0, revision: 1 });
const ui = (p, { profileName = PROFILE_NAME } = {}) => loadChatsUi((channel, payload) => (channel === 'profiles.view' ? Promise.resolve(named(profileName))
  : p.call(channel, JSON.parse(JSON.stringify(payload)))), { safety: true, composer: true, timer: true, block: true, contactProfile: true });
const trusted = (node) => node.dispatch('click', { isTrusted: true });
const n = (c, id, key) => Number(c.by(id).dataset[key] ?? 0);
const invoked = (c, channel) => c.calls.filter((x) => x.channel === channel).map((x) => JSON.parse(x.payload));
const read = (file) => readFile(new URL(`../src/renderer/${file}`, import.meta.url), 'utf8');
/** Opens `title`'s chat; for a direct chat resolves once safety.js, timer.js and block.js painted their profile rows. */
async function select(c, title) {
  await c.rendered(1);
  await c.until(() => c.row(title) !== null, `${title} listed`);
  const before = n(c, 'safety', 'loads');
  c.row(title).click();
  if (c.row(title).dataset.kind !== 'direct') { await c.idle(); return; }
  await c.until(() => n(c, 'safety', 'loads') > before, 'safety.status answered');
  await c.until(() => c.by('contact-profile-timer-value').textContent !== '' && !c.by('contact-profile-block').hidden, 'timer and block rows painted');
}
/** A trusted tap on the header's avatar + name block; resolves once the profile answered (`direct`) or nothing more is asked. */
async function tapHeader(c, { direct = true } = {}) {
  const before = n(c, 'contact-profile', 'loads');
  trusted(c.by('conversation-profile'));
  if (direct) await c.until(() => n(c, 'contact-profile', 'loads') > before, 'the profile answered');
  else await c.idle();
}
const shows = (c) => ({ open: !c.by('contact-profile').hidden, screen: c.by('details').dataset.screen, title: c.by('contact-profile-title').textContent,
  profileName: c.by('contact-profile-name-row').hidden ? null : c.by('contact-profile-profile-name').textContent,
  username: c.by('contact-profile-username-row').hidden ? null : c.by('contact-profile-username').textContent,
  timer: c.by('contact-profile-timer-value').textContent, verify: c.by('contact-profile-verify-value').textContent,
  verifyState: c.by('contact-profile-verify-value').dataset.state, check: !c.by('contact-profile-verified').hidden, block: c.by('contact-profile-block').textContent,
  message: !c.by('contact-profile-message').hidden, voice: !c.by('contact-profile-voice').hidden, video: !c.by('contact-profile-video').hidden });

test('AC1 a trusted tap on a direct chat\'s header opens the contact profile: name, Profile name, Username, actions and rows; no safety screen', async () => {
  const p = await profileFixture();
  try {
    const c = await ui(p);
    assert.ok(c.contactProfileLoaded, 'contact-profile.js ran');
    await select(c, ALICE);
    assert.equal(c.by('safety').hidden, true, 'selecting a direct chat no longer shows the safety-number screen in Details');
    c.by('conversation-profile').dispatch('click', { isTrusted: false });
    await c.idle();
    assert.equal(c.by('contact-profile').hidden, true, 'a scripted click opens nothing');
    assert.deepEqual(invoked(c, 'chats.profile'), []);
    await tapHeader(c);
    const s = shows(c);
    assert.deepEqual([s.open, s.screen, s.title, s.profileName, s.username], [true, 'profile', ALICE, PROFILE_NAME, USERNAME]);
    assert.deepEqual([s.message, s.voice, s.video, s.timer, s.verify, s.block], [true, false, false, '1 hour', 'Not verified', 'Block Alice']);
    assert.deepEqual(invoked(c, 'chats.profile'), [{ ref: await p.ref(ALICE) }]);
    assert.equal(c.by('conversation-profile').getAttribute('aria-label'), `Contact info, ${ALICE}`);
    assert.equal(c.by('safety').hidden, true, 'the profile shows only the Verify safety number ROW, never the screen');
    assert.equal(c.by('safety-changed').parentNode.id, 'conversation', 'the changed-identity banner stays in the conversation');
  } finally { await p.cleanup(); }
});

test('AC1 Voice and Video only where the header offers calls (none today), disabled under the changed-safety-number gate', async () => {
  const p = await profileFixture();
  try {
    const c = await ui(p);
    await select(c, ALICE);
    await tapHeader(c);
    assert.deepEqual([shows(c).voice, shows(c).video], [false, false], 'the header offers no call on desktop yet');
    c.by('conversation-call').hidden = false;
    trusted(c.by('contact-profile-back'));
    await tapHeader(c);
    assert.deepEqual([shows(c).voice, shows(c).video, c.by('contact-profile-voice').disabled], [true, true, false]);
    c.by('safety-changed').hidden = false;
    trusted(c.by('contact-profile-back'));
    await tapHeader(c);
    assert.deepEqual([c.by('contact-profile-voice').disabled, c.by('contact-profile-video').disabled], [true, true]);
  } finally { await p.cleanup(); }
});

test('AC1 the production markup renders the artboard top to bottom with stable test ids, 44 px rows and labels, and no Mute row', async () => {
  const [html, css] = await Promise.all([read('index.html'), read('workspace.css')]);
  const start = html.indexOf('<section id="contact-profile"'), end = html.indexOf('</section>', start), section = html.slice(start, end);
  assert.ok(start > 0 && html.indexOf('<aside id="details"') < start && start < html.indexOf('<section id="safety"'), 'the profile lives in the details area');
  const order = ['contact-profile-back', 'contact-profile-avatar', 'contact-profile-title', 'contact-profile-verified', 'contact-profile-message', 'contact-profile-voice',
    'contact-profile-video', 'contact-profile-name-row', 'contact-profile-username-row', 'contact-profile-timer', 'contact-profile-verify', 'contact-profile-block'];
  const at = order.map((id) => section.indexOf(`id="${id}"`));
  assert.ok(at.every((i) => i > 0), `every node present: ${order.filter((_, i) => at[i] < 0)}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in the artboard order');
  assert.match(html, /<section id="contact-profile" [^>]*data-testid="contact-profile"/);
  for (const id of ['contact-profile-verify', 'contact-profile-timer', 'contact-profile-block']) assert.match(section, new RegExp(`id="${id}"[^>]*data-testid="${id}"`), id);
  for (const id of ['contact-profile-back', 'contact-profile-message', 'contact-profile-voice', 'contact-profile-video', 'contact-profile-timer', 'contact-profile-verify']) {
    assert.match(section, new RegExp(`<button id="${id}"[^>]*aria-label="`), `${id} carries an accessibility label`);
  }
  for (const id of ['contact-profile-name-row', 'contact-profile-username-row']) assert.match(section, new RegExp(`id="${id}"[^>]*aria-label="`), id);
  assert.match(html, /<button id="conversation-profile" class="conversation-who" type="button" aria-label="Contact info"><span id="conversation-avatar"/);
  assert.match(html, /<div id="safety-changed"[^]*<div id="transcript"/, 'the changed warning sits in the conversation, before the transcript');
  assert.match(section, /id="contact-profile-username" class="details-value contact-profile-mono"/);
  assert.match(css, /\.contact-profile-mono \{[^}]*font-family: var\(--font-mono\)/, 'the username in the mono token font');
  assert.match(css, /\.contact-profile-row \{[^}]*min-height: var\(--size-control\)/, 'rows at least 44 px');
  assert.match(css, /\.contact-profile-block \{[^}]*min-height: var\(--size-control\)/, 'the block button at least 44 px');
  assert.match(css, /\.conversation-who \{[^}]*min-height: var\(--size-control\)/, 'the header tap target at least 44 px');
  assert.doesNotMatch(section, /Mute|mute/, 'no Mute notifications row');
  assert.doesNotMatch(section, /style=/);
  assert.doesNotMatch(await read('contact-profile.js'), /#[0-9a-f]{3,8}\b|\b\d+px\b|style\.|innerHTML/i, 'no product value or HTML injection in the script');
});

test('AC1 an unknown profile name and username hide their rows', async () => {
  const p = await profileFixture({ username: null, pinned: false });
  try {
    const c = await ui(p, { profileName: '' });
    await select(c, ALICE);
    await tapHeader(c);
    assert.deepEqual([shows(c).title, shows(c).profileName, shows(c).username], [ALICE, null, null]);
  } finally { await p.cleanup(); }
});

test('AC1 Message returns to the conversation (the composer has focus, the profile closes)', async () => {
  const p = await profileFixture({ pinned: false });
  try {
    const c = await ui(p);
    await select(c, ALICE);
    await tapHeader(c);
    trusted(c.by('contact-profile-message'));
    assert.deepEqual([c.by('contact-profile').hidden, c.by('details').dataset.screen], [true, 'details']);
    assert.equal(c.focused(), c.by('composer-field'));
  } finally { await p.cleanup(); }
});

test('AC2 Verify safety number opens the existing screen; Mark as verified, Back: the row reads Verified and the title shows the check', async () => {
  const p = await profileFixture();
  try {
    const c = await ui(p);
    await select(c, ALICE);
    await tapHeader(c);
    assert.deepEqual([shows(c).verify, shows(c).verifyState, shows(c).check], ['Not verified', 'unverified', false]);
    c.by('contact-profile-verify').dispatch('click', { isTrusted: false });
    assert.equal(c.by('safety').hidden, true, 'a scripted click navigates nowhere');
    trusted(c.by('contact-profile-verify'));
    assert.deepEqual([c.by('details').dataset.screen, c.by('safety').hidden, c.by('safety-back').hidden, c.by('contact-profile').hidden], ['safety', false, false, true]);
    assert.equal(c.by('safety-digits').children.length, 12, 'the existing screen with the 60 digits');
    const loads = n(c, 'safety', 'loads');
    trusted(c.by('safety-verify'));
    await c.until(() => n(c, 'safety', 'loads') > loads, 'reloaded after Mark as verified');
    assert.equal(c.by('safety-state').textContent, 'Verified');
    const reads = n(c, 'contact-profile', 'loads');
    trusted(c.by('safety-back'));
    await c.until(() => n(c, 'contact-profile', 'loads') > reads, 'the profile re-read on return');
    const s = shows(c);
    assert.deepEqual([s.screen, s.verify, s.verifyState, s.check], ['profile', 'Verified', 'verified', true]);
    assert.equal(c.by('contact-profile-verify').getAttribute('aria-label'), 'Verify safety number, Verified');
    assert.equal(c.by('conversation-verified').hidden, false, 'the header badge too');
    assert.equal(invoked(c, 'safety.verify').length, 1);
  } finally { await p.cleanup(); }
});

test('AC3 picking 1 week from Disappearing messages (the existing timer menu): the row reads 1 week on return, ONE timerUpdate reaches the phone', async () => {
  const p = await profileFixture();
  try {
    const c = await ui(p), ref = await p.ref(ALICE), row = c.by('contact-profile-timer'), menu = c.by('timer-menu');
    await select(c, ALICE);
    await tapHeader(c);
    assert.equal(shows(c).timer, '1 hour', 'the synced timer (3600 s)');
    row.dispatch('click', { isTrusted: false });
    assert.equal(menu.hidden, true, 'a scripted click opens nothing');
    trusted(row);
    assert.deepEqual([menu.hidden, row.getAttribute('aria-expanded')], [false, 'true']);
    const items = menu.children;
    assert.equal(items.find((i) => i.getAttribute('aria-checked') === 'true')?.textContent, '1 hour');
    const week = items.find((i) => i.textContent === '1 week');
    assert.ok(week, 'the existing presets offer 1 week');
    week.dispatch('click', { isTrusted: false });
    await c.idle();
    assert.deepEqual(invoked(c, 'chats.setTimer'), [], 'a scripted pick sets nothing');
    trusted(week);
    assert.deepEqual([menu.hidden, c.focused(), row.getAttribute('aria-expanded')], [true, row, 'false'], 'closed, focus back on the row');
    await c.until(() => shows(c).timer === '1 week', 'the row reads 1 week');
    assert.equal(shows(c).screen, 'profile');
    assert.equal(row.getAttribute('aria-label'), 'Disappearing messages, 1 week');
    assert.deepEqual(invoked(c, 'chats.setTimer'), [{ ref, seconds: 604800 }]);
    await c.idle(); await p.settled('timer synced');
    const docs = (await p.phoneGets()).filter((d) => d.kind === 'sentSync' && d.content.kind === 'timerUpdate');
    assert.deepEqual(docs.map((d) => [d.destinationAci, d.content.expireTimerSeconds]), [[alice, 604800]]);
  } finally { await p.cleanup(); }
});

test('AC4 Block <first name> runs the existing block flow: confirm first, Cancel sends nothing, Block blocks and the button reads Unblock', async () => {
  const p = await profileFixture();
  try {
    const ref = await p.ref(ALICE), c = await ui(p), button = c.by('contact-profile-block'), box = c.by('block-confirm');
    await select(c, ALICE);
    await tapHeader(c);
    assert.equal(shows(c).block, 'Block Alice');
    button.dispatch('click', { isTrusted: false });
    assert.equal(box.hidden, true, 'a scripted click opens nothing');
    trusted(button);
    assert.deepEqual([box.hidden, c.by('block-verb').textContent, c.by('block-name').textContent, c.focused()], [false, 'Block', ALICE, c.by('block-cancel')]);
    trusted(c.by('block-cancel'));
    await c.idle();
    assert.deepEqual([box.hidden, c.focused(), invoked(c, 'chats.block'), p.server.calls], [true, button, [], []], 'Cancel sends nothing');
    trusted(button);
    c.by('block-ok').click();
    await c.idle();
    assert.deepEqual(invoked(c, 'chats.block'), [], 'a script-made Block blocks nothing');
    trusted(c.by('block-ok'));
    await c.until(() => shows(c).block === 'Unblock Alice', 'blocked and re-read');
    assert.deepEqual(invoked(c, 'chats.block'), [{ ref }]);
    assert.deepEqual([p.server.calls, [...p.server.blocked]], [[['PUT', alice]], [alice]], "the server's block list first, at the fake relay");
    await c.idle(); await p.settled('block synced');
    assert.deepEqual((await p.phoneGets()).filter((d) => d.kind === 'blockSync').map((d) => [d.peerAci, d.blocked]), [[alice, true]]);
    const sent = await p.call('messages.send', { ref, text: 'quartz-profile-blocked', quoteRef: '' });
    assert.deepEqual([sent.sent, sent.state], [false, 'unsupported'], 'the existing block holds sends');
    assert.notEqual(c.row(ALICE), null, 'the blocked chat stays listed');
  } finally { await p.cleanup(); }
});

test('AC5 a group\'s header opens Group info (the Details view) as before: never the contact profile, no profile channel asked', async () => {
  const p = await profileFixture({ pinned: false });
  try {
    const c = await ui(p);
    await select(c, 'Book club');
    c.by('details-toggle').click();
    assert.equal(c.workspace.dataset.details, 'closed');
    await tapHeader(c, { direct: false });
    assert.deepEqual([c.workspace.dataset.details, c.by('details').dataset.screen, c.by('details-title').textContent, c.by('contact-profile').hidden],
      ['open', 'details', 'Group details', true]);
    assert.equal(c.by('conversation-profile').getAttribute('aria-label'), 'Group info, Book club');
    assert.deepEqual([...invoked(c, 'chats.profile'), ...invoked(c, 'profiles.view')], []);
  } finally { await p.cleanup(); }
});

test('a chat switch closes the profile and the safety screen; the profile is for the chat it was opened on', async () => {
  const p = await profileFixture({ pinned: false });
  try {
    const c = await ui(p);
    await select(c, ALICE);
    await tapHeader(c);
    trusted(c.by('contact-profile-verify'));
    await select(c, 'Book club');
    assert.deepEqual([c.by('contact-profile').hidden, c.by('safety').hidden, c.by('details').dataset.screen], [true, true, 'details']);
  } finally { await p.cleanup(); }
});

test('review: leaving a chat empties the safety-number screen, so it never shows the previous contact\'s digits or QR', async () => {
  const p = await profileFixture();
  try {
    const c = await ui(p);
    await select(c, ALICE);
    await tapHeader(c);
    trusted(c.by('contact-profile-verify'));
    assert.equal(c.by('safety-digits').children.length, 12, "Alice's number shown");
    await select(c, 'Book club');
    assert.deepEqual([c.by('safety-digits').children.length, c.by('safety-qr').hidden, c.by('safety-verify').hidden, c.by('safety-help').hidden,
      c.by('safety-state').textContent], [0, true, true, true, ''], 'no digits, QR, Mark as verified, help or state left behind');
  } finally { await p.cleanup(); }
});

test('review: opening the profile focuses Back and keeps the profile picture profile.js painted into the avatar', async () => {
  const p = await profileFixture({ pinned: false });
  try {
    const c = await ui(p);
    await select(c, ALICE);
    const avatar = c.by('contact-profile-avatar'), picture = c.document.createElement('canvas');
    picture.className = 'profile-pixels';
    avatar.append(picture);
    await tapHeader(c);
    assert.equal(picture.parentNode, avatar, 'the painted picture survives the initials write');
    assert.equal(c.focused(), c.by('contact-profile-back'), 'focus moves into the opened panel');
  } finally { await p.cleanup(); }
});

test('review: the profile rows keep the details-row divider, and a disabled row is muted', async () => {
  const css = await read('workspace.css');
  const rule = css.match(/\.contact-profile-row \{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /border-bottom: var\(--ws-line\) solid var\(--color-bg\)/, 'the divider survives the button border reset');
  assert.match(css, /\.contact-profile-row:disabled \{[^}]*color: var\(--color-muted\)/, 'a disabled row reads as disabled');
});
