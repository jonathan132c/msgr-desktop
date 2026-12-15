// MSGR-33.11-DESKTOP AC4 (renderer) and AC8 (renderer): the production src/renderer/screenshot-lock.js verbatim over a fake DOM shaped like
// index.html's conversation (fixtures/screenshot-policy/ui.mjs), answered both by scripted statuses and by the REAL stack (the production
// dispatcher over the production screenshot service, so the words on the card are the main process's own); and the production chats.js
// over the real chat list for the locked row's preview. The fake DOM does no layout: it proves presence, DOM order and hidden state;
// measured geometry is NOT claimed here (a named gap: no Electron layout probe was run for the card or the banner).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { alice, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { loadScreenshotUi } from './fixtures/screenshot-policy/ui.mjs';

const REF = 'a'.repeat(32), T = 1_800_000_000_000;
const status = (extra = {}) => ({ schemaVersion: 1, found: true, kind: 'direct', required: false, settable: true, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 1, shielded: false, ...extra });
const lockedStatus = (extra = {}) => status({ locked: true, lockTitle: 'This computer can\'t block screenshots', lockBody: 'Mara only shares this chat with devices that block screenshots.', ...extra });
const page = (current) => loadScreenshotUi(async (channel) => (channel === 'screenshots.status' ? current.value : { schemaVersion: 1, done: false, state: 'unavailable', note: '' }));

test('MSGR-33.11 AC4 (renderer): a locked chat hides #transcript and the composer, keeps the header, and the card shows the title and the 1:1 body; unlocked restores only what it hid', async () => {
  const current = { value: lockedStatus() }, ui = await page(current);
  assert.notEqual(ui.source, '', 'screenshot-lock.js exists');
  await ui.choose(REF);
  const card = ui.by('screenshot-lock-card');
  assert.equal(card.hidden, false); assert.equal(card.dataset.state, 'locked');
  assert.equal(ui.by('screenshot-lock-title').textContent, 'This computer can\'t block screenshots');
  assert.equal(ui.by('screenshot-lock-body').textContent, 'Mara only shares this chat with devices that block screenshots.');
  assert.equal(ui.by('transcript').hidden, true); assert.equal(ui.by('composer').hidden, true);
  assert.equal(ui.by('conversation-head').hidden, false, 'the header stays');
  assert.equal(ui.conversation.dataset.locked, 'true');
  assert.equal(ui.by('composer-note').hidden, true, 'a node that was hidden already stays as it was');
  current.value = status();
  await ui.tick();
  assert.equal(card.hidden, true); assert.equal(ui.by('transcript').hidden, false); assert.equal(ui.by('composer').hidden, false);
  assert.equal(ui.by('composer-note').hidden, true, 'only what the lock hid is shown again'); assert.equal(ui.conversation.dataset.locked, 'false');
  assert.equal(ui.by('screenshot-lock-title').textContent, '');
});

test('MSGR-33.11 AC4 (renderer): a locked group shows the group body; a found:false answer or an unreadable one leaves the page as the main process last said', async () => {
  const current = { value: lockedStatus({ kind: 'group', lockBody: 'This group\'s admins only share it with devices that block screenshots.' }) }, ui = await page(current);
  await ui.choose(REF);
  assert.equal(ui.by('screenshot-lock-body').textContent, 'This group\'s admins only share it with devices that block screenshots.');
  current.value = { garbage: true }; await ui.tick();
  assert.equal(ui.by('screenshot-lock-card').hidden, false, 'an unreadable answer never invents an unlock');
  current.value = { schemaVersion: 1, found: false, kind: '', required: false, settable: false, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 0, shielded: false }; await ui.tick();
  assert.equal(ui.by('screenshot-lock-card').hidden, true); assert.equal(ui.by('transcript').hidden, false);
});

test('MSGR-33.11 AC8 (renderer): the banner sits ABOVE the composer in DOM order and never hides it; an empty banner removes it; sending is not blocked (the composer stays shown)', async () => {
  const text = 'Mara can\'t read this chat until they turn on Block screenshots.', current = { value: status({ banner: text }) }, ui = await page(current);
  await ui.choose(REF);
  const banner = ui.by('screenshot-banner');
  assert.equal(banner.hidden, false); assert.equal(banner.textContent, text); assert.equal(banner.dataset.state, 'shown');
  assert.ok(ui.order.indexOf('screenshot-banner') < ui.order.indexOf('composer'), 'above the composer, in document order');
  assert.equal(ui.by('composer').hidden, false); assert.equal(ui.by('composer').disabled, false); assert.equal(ui.by('transcript').hidden, false);
  // The banner alone never takes the composer away, even with the lock card up the other way round.
  current.value = status({ banner: '' }); await ui.tick();
  assert.equal(banner.hidden, true); assert.equal(banner.textContent, ''); assert.equal(banner.dataset.state, 'none');
  assert.equal(ui.by('composer').hidden, false);
});

test('MSGR-33.11 the script polls the SELECTED chat only, pauses while the page is hidden, and drops an answer for a chat that is no longer selected', async () => {
  const seen = [], ui = await loadScreenshotUi(async (channel, payload) => { seen.push(payload.ref); return status({ banner: payload.ref === REF ? 'x can\'t read this chat until they turn on Block screenshots.' : '' }); });
  await ui.choose(REF);
  assert.deepEqual(seen, [REF]); assert.equal(ui.armed(), 1, 'the next poll is armed');
  await ui.setHidden(true); await ui.tick();
  assert.equal(seen.length, 2, 'the armed poll that was due still ran once, then nothing is armed while hidden'); assert.equal(ui.armed(), 0);
  await ui.setHidden(false); await ui.settle();
  assert.equal(seen.length, 3, 'one ask on becoming visible');
  await ui.choose('b'.repeat(32));
  assert.equal(seen.at(-1), 'b'.repeat(32)); assert.equal(ui.by('screenshot-banner').hidden, true, 'the other chat has no banner');
});

test('MSGR-33.11 AC4 end to end: the words on the card are the main process\'s own (production dispatcher over the production service), and an unlocked chat shows none', async () => {
  const f = await messagesFixture();
  try {
    await f.pairWith(f.device(alice, 1));
    const ref = await f.ref('Alice Liddell'), ui = await loadScreenshotUi((channel, payload) => f.call(channel, payload));
    await ui.choose(ref);
    assert.equal(ui.by('screenshot-lock-card').hidden, true); assert.equal(ui.by('composer').hidden, false);
    await f.deliver([await f.frame(f.device(alice, 1), { v: 1, kind: 'screenshotPolicy', timestamp: T, blockScreenshotters: true }, { timestamp: f.h.clock.now })]);
    await ui.tick();
    assert.equal(ui.by('screenshot-lock-title').textContent, 'This computer can\'t block screenshots');
    assert.equal(ui.by('screenshot-lock-body').textContent, 'Alice Liddell only shares this chat with devices that block screenshots.');
    assert.equal(ui.by('transcript').hidden, true); assert.equal(ui.by('composer').hidden, true);
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 AC4 end to end (group): a group whose flag is on shows the group card', async () => {
  const g = await groupsFixture();
  try {
    await g.f.screenshots.state.update((s) => ({ ...s, groups: { [groupId]: { on: true, revision: 9 } } }));
    const ref = await g.ref('Book club'), ui = await loadScreenshotUi((channel, payload) => g.call(channel, payload));
    await ui.choose(ref);
    assert.equal(ui.by('screenshot-lock-body').textContent, 'This group\'s admins only share it with devices that block screenshots.');
    assert.equal(ui.by('composer').hidden, true);
  } finally { await g.cleanup(); }
});

test('MSGR-33.11 AC4 (renderer): chats.js shows exactly "Locked: screenshots allowed" as a locked row\'s preview, over any draft (an unlocked row\'s draft stays chats.test.mjs\'s)', async () => {
  const f = await messagesFixture();
  try {
    const forged = { locked: true, draftPreview: 'secret draft' };
    const ui = await loadChatsUi(async (channel, payload) => {
      const answer = await f.call(channel, payload);
      return channel === 'chats.list' && answer.found && answer.title === 'Alice Liddell' ? { ...answer, ...forged } : answer;
    });
    ui.by('sync').hidden = false; await ui.rendered(1);
    await ui.until(() => ui.row('Alice Liddell') !== null, 'the row listed');
    const preview = () => ui.row('Alice Liddell').children[1].children[1].children[0];
    assert.equal(preview().textContent, 'Locked: screenshots allowed'); assert.equal(ui.row('Alice Liddell').dataset.locked, 'true');
    assert.ok(String(ui.row('Alice Liddell').getAttribute('aria-label')).split(', ').includes('locked'));
    const src = await readFile(new URL('../src/renderer/chats.js', import.meta.url), 'utf8');
    assert.match(src, /Locked: screenshots allowed/);
  } finally { await f.cleanup(); }
});
