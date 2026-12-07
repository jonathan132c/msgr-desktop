// MSGR-18.3-DESKTOP (renderer): the contact profile through the VERBATIM ui.js + chats.js + compose.js + timer.js + safety.js +
// block.js + contact-profile.js (fixtures/chats/chats-ui.mjs `contactProfile` with `safety`, `timer`, `block`, `composer`), every
// bridge call answered by the production dispatcher over fixtures/contact-profile/state.mjs (the real message path, the real
// disappearing and Block services, msgr-server's block routes at the edge as the fake relay; profiles.view's answer is the
// test's, still checked by the real registry). Every wait is on a signal the scripts write (#contact-profile data-loads,
// #safety / #block data-state, #block-confirm data-acted, #timer-menu data-answers), bounded and named; no timer is ticked unless
// a test says so. The node DOM does no layout: presence, order, text and the shipped CSS are asserted, measured layout is not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { contactProfileFixture } from './fixtures/contact-profile/state.mjs';
import { profileOrder } from './fixtures/contact-profile/dom.mjs';
import { alice } from './fixtures/messages/harness.mjs';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { loadGroupsUi } from './fixtures/groups/groups-ui.mjs';

const ALICE = 'Alice Liddell', GROUP = 'Book club';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const trusted = (node, type = 'click', init = {}) => node.dispatch(type, { isTrusted: true, ...init });

async function profileUi({ wide = true, call = false } = {}) {
  const x = await contactProfileFixture();
  let c;
  try {
    c = await loadChatsUi((channel, payload) => x.call(channel, JSON.parse(JSON.stringify(payload))),
      { wide, safety: true, timer: true, block: true, composer: true, contactProfile: true });
    await c.rendered(1);
    await c.until(() => c.row(ALICE) !== null && c.row(GROUP) !== null, 'Alice and the group listed');
  } catch (error) { await x.cleanup(); throw error; }
  if (call) c.row(ALICE).dataset.call = 'Call'; // the header offers calls for this row (ui.js reads data-call)
  const panel = c.by('contact-profile'), loads = () => Number(panel.dataset.loads ?? 0);
  const calls = (channel) => c.calls.filter((k) => k.channel === channel).map((k) => JSON.parse(k.payload));
  /** Opens Alice's chat, waits for safety.js and block.js to read it, then opens her profile from the header. */
  const open = async () => {
    c.row(ALICE).click();
    await c.until(() => c.by('safety').dataset.state !== undefined && c.by('safety').dataset.state !== 'none' && ['blocked', 'unblocked'].includes(c.by('block').dataset.state), 'safety and block read the chat');
    const before = loads();
    trusted(c.by('conversation-identity'));
    await c.until(() => loads() > before, 'the profile answered');
  };
  const cleanup = async () => { await c.idle(); await x.settled('contact profile UI settled'); await x.cleanup(); };
  return { x, c, panel, loads, calls, open, cleanup };
}
/** Every node under `root` in document order. */
const walk = (root) => [root, ...root.children.flatMap(walk)];

test('MSGR-18.3 AC1 the header name opens the contact profile: name, Profile name + Username, the three actions and the rows in order; Verify safety number NOT shown', async () => {
  const u = await profileUi({ call: true });
  try {
    assert.ok(u.c.contactLoaded, 'contact-profile.js ran');
    const { c, panel } = u;
    c.row(ALICE).click();
    await c.idle();
    c.by('conversation-identity').dispatch('click', { isTrusted: false });
    assert.deepEqual([panel.hidden, c.by('details').dataset.screen ?? 'none'], [true, 'none'], 'a script-made click opens nothing');
    assert.equal(c.by('conversation-identity').getAttribute('aria-label'), `Contact info, ${ALICE}`, 'ui.js names the header control');
    await u.open();
    assert.deepEqual([panel.hidden, c.by('details').dataset.screen], [false, 'profile']);
    assert.equal(c.by('contact-profile-name').textContent, ALICE, 'the displayed name as the title');
    assert.deepEqual([c.by('contact-profile-name-row').hidden, c.by('contact-profile-profile-name').textContent], [false, ALICE]);
    assert.deepEqual([c.by('contact-profile-username-row').hidden, c.by('contact-profile-username').textContent, c.by('contact-profile-username').className],
      [false, 'alice.42', 'details-value cp-mono'], 'name.NN in the mono font');
    assert.deepEqual(['message', 'voice', 'video'].map((k) => !c.by(`contact-profile-${k}`).hidden), [true, true, true], 'Message, Voice and Video');
    // The fixture's synced chat carries a 1 hour timer (chats.timer's own label); Off is pinned in AC3.
    assert.deepEqual([c.by('contact-profile-timer-value').textContent, c.by('contact-profile-verify-value').textContent], ['1 hour', 'Not verified']);
    assert.equal(c.by('contact-profile-block').textContent, 'Block Alice');
    const order = walk(panel).map((n) => n.id).filter((id) => profileOrder.includes(id));
    assert.deepEqual(order, profileOrder, 'the artboard order, top to bottom');
    assert.equal(c.by('safety').hidden, true, 'Verify safety number is NOT shown until its row is activated');
    assert.equal(c.focused(), c.by('contact-profile-back'), 'focus on Back');
    assert.doesNotMatch(panel.textContent, /mute/i, 'no Mute row');
    assert.ok(walk(panel).every((n) => !/mute/i.test(n.id ?? '')), 'no Mute node');
    assert.deepEqual(u.calls('profiles.view'), [{ ref: c.row(ALICE).dataset.ref, index: -1 }], 'ONE profiles.view for the opened chat');
    // The shipped markup carries exactly this order (the fixture cannot drift from it) and no Mute row.
    const html = await read('src/renderer/index.html'), start = html.indexOf('<section id="contact-profile"'), section = html.slice(start, html.indexOf('</section>', start));
    const at = profileOrder.map((id) => section.indexOf(`id="${id}"`));
    assert.ok(at.every((i) => i > 0), 'every row in the shipped section');
    assert.deepEqual(at, [...at].sort((a, b) => a - b), 'in that order in index.html');
    assert.doesNotMatch(section, /mute/i);
  } finally { await u.cleanup(); }
});

test('MSGR-18.3 AC1 boundaries: no shared profile name hides its row, an unknown username hides its row, re-read on the poll', async () => {
  const u = await profileUi();
  try {
    const { c } = u;
    await u.open();
    assert.deepEqual(['voice', 'video'].map((k) => c.by(`contact-profile-${k}`).hidden), [true, true], 'no Voice / Video where the header offers no calls');
    u.x.profile.profileName = ''; u.x.profile.username = '';
    const before = u.loads();
    c.tick();
    await c.until(() => u.loads() > before, 'the periodic re-read');
    assert.deepEqual([c.by('contact-profile-name-row').hidden, c.by('contact-profile-username-row').hidden], [true, true]);
    assert.equal(c.by('contact-profile-name').textContent, ALICE, 'the title stays the displayed name');
  } finally { await u.cleanup(); }
});

test('MSGR-18.3 AC3 picking 1 week from Disappearing messages sends ONE chats.setTimer and the row reads 1 week on return (no poll ticked)', async () => {
  const u = await profileUi();
  try {
    const { c } = u, row = c.by('contact-profile-timer'), menu = c.by('timer-menu');
    await u.open();
    await c.until(() => !c.by('conversation-timer-button').hidden, 'timer.js read a settable chat');
    row.dispatch('click', { isTrusted: false });
    assert.equal(menu.hidden, true, 'a script-made click opens nothing');
    trusted(row);
    assert.deepEqual([menu.hidden, row.getAttribute('aria-expanded')], [false, 'true'], 'the EXISTING timer menu opens from the row');
    assert.equal(c.focused()?.textContent, '1 hour', 'the current preset (the row\'s value) focused');
    c.focused().dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([menu.hidden, c.focused()], [true, row], 'Escape closes and returns focus to the row');
    assert.deepEqual(u.calls('chats.setTimer'), [], 'nothing sent');
    trusted(row);
    const week = menu.children.find((b) => b.textContent === '1 week');
    week.dispatch('click', { isTrusted: false });
    assert.deepEqual(u.calls('chats.setTimer'), [], 'a script-made choice sends nothing');
    const asked = u.calls('chats.timer').length;
    trusted(week);
    // timer.js's own re-read after the answer (chats.timer, then #conversation-timer-button data-label), not the 3 s poll.
    await c.until(() => c.by('contact-profile-timer-value').textContent === '1 week', 'the row reads the new label on return');
    assert.ok(u.calls('chats.timer').length > asked, 'the label is a fresh chats.timer answer');
    assert.equal(c.by('conversation-timer-button').dataset.label, '1 week');
    assert.deepEqual(u.calls('chats.setTimer'), [{ ref: c.row(ALICE).dataset.ref, seconds: 604800 }], 'ONE chats.setTimer with the preset');
    assert.deepEqual([menu.hidden, c.focused(), row.getAttribute('aria-label')], [true, row, 'Disappearing messages, 1 week']);
    // Off when none: turning the timer off reads Off on return.
    trusted(row);
    trusted(menu.children.find((b) => b.textContent === 'Off'));
    await c.until(() => c.by('contact-profile-timer-value').textContent === 'Off', 'the row reads Off');
    assert.equal(u.calls('chats.setTimer').length, 2);
  } finally { await u.cleanup(); }
});

test('MSGR-18.3 AC4 Block <first name> confirms through the ONE existing dialog, blocks once against the relay, then reads Unblock <first name>', async () => {
  const u = await profileUi();
  try {
    const { c } = u, button = c.by('contact-profile-block'), box = c.by('block-confirm');
    await u.open();
    assert.deepEqual([button.textContent, button.disabled], ['Block Alice', false]);
    button.dispatch('click', { isTrusted: false });
    assert.equal(box.hidden, true, 'a script-made click opens nothing');
    trusted(button);
    assert.deepEqual([box.hidden, c.by('block-verb').textContent, c.by('block-name').textContent, c.focused()], [false, 'Block', ALICE, c.by('block-cancel')]);
    c.focused().dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([box.hidden, box.dataset.answer, c.focused()], [true, 'cancelled', button], 'Escape sends nothing, focus back on the button');
    trusted(button); c.by('block-ok').click();
    await c.idle();
    assert.deepEqual(u.calls('chats.block'), [], 'a script-made Block sends nothing');
    trusted(c.by('block-ok'));
    await c.until(() => box.dataset.acted === '1' && c.by('block').dataset.state === 'blocked' && button.textContent === 'Unblock Alice', 'blocked and re-read');
    assert.deepEqual(u.calls('chats.block'), [{ ref: c.row(ALICE).dataset.ref }], 'ONE chats.block for the opened chat');
    assert.deepEqual(u.x.server.calls, [['PUT', alice]], 'the relay\'s block list first');
    assert.equal(box.dataset.answer, 'done');
  } finally { await u.cleanup(); }
});

test('MSGR-18.3 AC5 a group header opens Group info as before: the details open, no contact profile, no profile read', async () => {
  const u = await profileUi({ wide: false });
  try {
    const { c } = u;
    c.row(GROUP).click();
    await c.idle();
    assert.equal(c.workspace.dataset.details, 'closed', 'the details start closed below 900 px');
    assert.equal(c.by('conversation-identity').getAttribute('aria-label'), `Group info, ${GROUP}`);
    trusted(c.by('conversation-identity'), 'keydown', { key: 'Enter' });
    await c.idle();
    assert.deepEqual([c.workspace.dataset.details, c.by('details-title').textContent, c.by('contact-profile').hidden, c.by('details').dataset.screen ?? 'none'],
      ['open', 'Group details', true, 'none']);
    assert.deepEqual(u.calls('profiles.view'), []);
  } finally { await u.cleanup(); }
  // groups.js over the SHIPPED #details markup (which now also holds #contact-profile): Group info shows, the profile stays hidden.
  const g = await groupsFixture();
  try {
    const ui = await loadGroupsUi(g.handlers);
    const s = await g.f.call('chats.status'), rows = [];
    for (let index = 0; index < s.rows; index++) { const r = await g.f.call('chats.list', { index }); rows.push({ ref: r.ref, title: r.title, kind: r.kind }); }
    ui.setRows(rows); ui.open(GROUP); await ui.idle('group info');
    assert.deepEqual([ui.by('group-info').hidden, ui.by('contact-profile').hidden], [false, true]);
  } finally { await g.cleanup(); }
});

test('MSGR-18.3 navigation: Enter opens, Back and Message close (Message returns to the conversation), a chat switch closes', async () => {
  const u = await profileUi();
  try {
    const { c, panel } = u, identity = c.by('conversation-identity');
    await u.open();
    trusted(c.by('contact-profile-back'));
    assert.deepEqual([panel.hidden, c.focused()], [true, identity], 'Back closes, focus on the header control');
    const before = u.loads();
    trusted(identity, 'keydown', { key: ' ' });
    await c.until(() => u.loads() > before, 'reopened by Space');
    assert.equal(panel.hidden, false);
    c.workspace.dataset.pane = 'list';
    trusted(c.by('contact-profile-message'));
    assert.deepEqual([panel.hidden, c.workspace.dataset.pane, c.focused()], [true, 'conversation', c.by('composer-field')]);
    await u.open();
    c.row(GROUP).click();
    assert.deepEqual([panel.hidden, c.by('details').dataset.screen], [true, 'none'], 'another chat closes the profile');
  } finally { await u.cleanup(); }
});

test('MSGR-18.3 Voice and Video follow the header: disabled while its call is, and under a changed safety number', async () => {
  const u = await profileUi({ call: true });
  try {
    const { c } = u, voice = c.by('contact-profile-voice'), video = c.by('contact-profile-video');
    await u.open();
    assert.deepEqual([voice.disabled, video.disabled], [true, true], 'the header\'s call button is disabled (calls are not built)');
    c.by('conversation-call').disabled = false;
    await u.open();
    assert.deepEqual([voice.disabled, video.disabled], [false, false], 'enabled exactly when the header\'s is');
    c.by('safety').dataset.state = 'changed';
    await c.until(() => voice.disabled && video.disabled, 'the changed-safety-number gate');
    assert.equal(c.by('contact-profile-verified').hidden, true);
  } finally { await u.cleanup(); }
});

test('MSGR-18.3 every row and button is 44 px tall with an accessible name, and every visual value lives in contact-profile.css', async () => {
  const [css, tokens, html, script] = await Promise.all(['src/renderer/contact-profile.css', 'src/renderer/tokens.css', 'src/renderer/index.html', 'src/renderer/contact-profile.js'].map(read));
  assert.match(tokens, /--size-control: 44px;/);
  assert.match(css, /--cp-row: var\(--size-control\);/);
  for (const rule of ['.cp-action', '.cp-row', '.cp-block', '.conversation-identity']) {
    assert.match(css, new RegExp(`\\n${rule.replace('.', '\\.')} \\{[^}]*min-height: var\\(--cp-row\\)`), `${rule} at least 44 px`);
  }
  const start = html.indexOf('<section id="contact-profile"'), section = html.slice(start, html.indexOf('</section>', start));
  for (const [, attrs, inner] of section.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const named = /aria-label="[^"]+"/.test(attrs) || inner.replace(/<[^>]+>/g, '').trim() !== '';
    assert.ok(named, `named: ${attrs}`);
    assert.match(attrs, /class="[^"]*(cp-back|cp-action|cp-row|cp-block)/, `a 44 px class: ${attrs}`);
  }
  for (const id of ['contact-profile-name-row', 'contact-profile-username-row']) assert.match(section, new RegExp(`id="${id}"[^>]*aria-label="[^"]+"`));
  assert.match(html, /<link rel="stylesheet" href="\.\/contact-profile\.css">/);
  assert.doesNotMatch(section, /style=/, 'no inline style');
  assert.doesNotMatch(script, /#[0-9a-f]{3,8}\b|\b\d+px\b|style\./i, 'no product value in the script');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'colours only from tokens.css');
});
