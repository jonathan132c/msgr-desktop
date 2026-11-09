// MSGR-15.7-DESKTOP (renderer): Block / Unblock through the VERBATIM ui.js + chats.js + folders.js + requests.js + block.js
// (fixtures/chats/chats-ui.mjs `folders` + `requests` + `block`), every bridge call answered by the production dispatcher over
// fixtures/block/state.mjs (real store, real account sync, real libsignal phone, msgr-server's block routes at the edge). The
// three entry points (the details section of the selected direct chat, the chat row menu, a request's Block) each only OPEN
// the ONE confirm; Cancel / Escape / a script-made click send nothing and give focus back; only a trusted click on its Block /
// Unblock sends ONE call for the ref it was opened on; each answer is said once in #block-live. Every wait is on a signal the
// scripts write (#block data-state / data-loads, #block-confirm data-state / data-acted, #requests data-state), bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { blockFixture, dora, refs } from './fixtures/block/state.mjs';

async function blockUi() {
  const f = await blockFixture();
  let view;
  try { view = await loadChatsUi((channel, payload) => f.call(channel, JSON.parse(JSON.stringify(payload))), { folders: true, requests: true, block: true }); }
  catch (error) { await f.cleanup(); throw error; }
  const by = view.by, box = by('block-confirm');
  await view.until(() => view.rows.dataset.state === 'linked' && by('folder-tabs').dataset.state === 'linked', 'rows and tabs rendered');
  const press = (node) => node.dispatch('click', { isTrusted: true });
  const calls = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  const acted = () => Number(box.dataset.acted ?? 0);
  const said = () => view.announced.filter((a) => a.region === 'block-live').map((a) => a.text);
  const cleanup = async () => { await view.idle(); await f.settled('ui block synced'); await f.cleanup(); };
  return { f, view, by, box, press, calls, acted, said, cleanup };
}

test('the details section of the selected direct chat: Block opens the confirm only on a trusted click; Escape / Cancel send nothing; a trusted Block blocks once', async () => {
  const u = await blockUi();
  try {
    assert.ok(u.view.blockLoaded, 'block.js ran');
    const { by } = u, section = by('block'), opener = by('block-open');
    u.view.row('Alice Liddell').click();
    await u.view.until(() => section.dataset.state === 'unblocked', 'the section shows the chat unblocked');
    assert.deepEqual([section.hidden, by('block-state').textContent, opener.textContent], [false, 'Not blocked', 'Block']);
    opener.click();
    assert.equal(u.box.hidden, true, 'a script-made click opens nothing');
    u.press(opener);
    assert.deepEqual([u.box.hidden, u.box.dataset.state, by('block-verb').textContent, by('block-name').textContent], [false, 'open', 'Block', 'Alice Liddell']);
    assert.deepEqual([by('block-copy-block').hidden, by('block-copy-unblock').hidden], [false, true], 'the Block disclosure shows');
    assert.match(by('block-copy-block').textContent, /Nothing is sent to them\./, 'the shipped disclosure');
    assert.equal(u.view.focused(), by('block-cancel'), 'focus on Cancel');
    u.view.focused().dispatch('keydown', { key: 'Tab' });
    assert.equal(u.view.focused(), by('block-ok'), 'Tab stays inside');
    u.view.focused().dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([u.box.hidden, u.box.dataset.answer, u.view.focused()], [true, 'cancelled', opener], 'Escape closes, focus back on Block');
    u.press(opener); u.press(by('block-cancel'));
    assert.deepEqual([u.box.hidden, u.view.focused()], [true, opener], 'Cancel closes, focus back');
    u.press(opener); by('block-ok').click();
    assert.equal(u.box.hidden, false, 'a script-made Block click sends nothing and keeps the dialog');
    await u.view.idle();
    assert.deepEqual(u.calls('chats.block'), [], 'nothing sent so far');
    u.press(by('block-ok'));
    await u.view.until(() => u.acted() === 1, 'the block answered');
    assert.deepEqual(u.calls('chats.block'), [{ ref: refs.alice }], 'ONE chats.block for the selected chat');
    assert.equal(u.box.dataset.answer, 'done');
    await u.view.until(() => section.dataset.state === 'blocked', 'the section re-read');
    assert.deepEqual([by('block-state').textContent, opener.textContent], ['You blocked this person', 'Unblock']);
    assert.deepEqual(u.said(), ['Blocked. They can no longer reach you here.'], 'said once');
  } finally { await u.cleanup(); }
});

test('Unblock is the explicit, trusted second action: its own disclosure, ONE chats.unblock, and the section back to Block', async () => {
  const u = await blockUi();
  try {
    const { by } = u, section = by('block'), opener = by('block-open');
    u.view.row('Alice Liddell').click();
    await u.view.until(() => section.dataset.state === 'unblocked', 'shown');
    u.press(opener); u.press(by('block-ok'));
    await u.view.until(() => section.dataset.state === 'blocked', 'blocked');
    u.press(opener);
    assert.deepEqual([by('block-verb').textContent, by('block-ok').textContent, by('block-copy-block').hidden, by('block-copy-unblock').hidden], ['Unblock', 'Unblock', true, false]);
    assert.match(by('block-copy-unblock').textContent, /don't come back/, 'the shipped disclosure: nothing is resurrected');
    u.press(by('block-ok'));
    await u.view.until(() => section.dataset.state === 'unblocked', 'unblocked');
    assert.deepEqual(u.calls('chats.unblock'), [{ ref: refs.alice }], 'ONE chats.unblock');
    assert.deepEqual(u.said(), ['Blocked. They can no longer reach you here.', 'Unblocked. New messages from them can arrive again.']);
    assert.equal(u.calls('chats.unblock').length, 1, 'nothing else ever asked to unblock');
  } finally { await u.cleanup(); }
});

test('the chat row menu: Block shows only for a direct row, labelled from ONE chats.blockStatus for the ref it was opened on, and opens the confirm', async () => {
  const u = await blockUi();
  try {
    const { by } = u, item = by('row-menu-block'), menu = by('row-menu');
    u.view.row('Book club').dispatch('contextmenu', { isTrusted: true });
    await u.view.idle();
    assert.deepEqual([menu.hidden, item.hidden], [false, true], 'a group row offers no Block');
    menu.dispatch('keydown', { key: 'Escape' });
    const before = u.calls('chats.blockStatus').length;
    u.view.row('Alice Liddell').dispatch('contextmenu', { isTrusted: true });
    await u.view.idle();
    assert.equal(item.textContent, 'Block');
    assert.deepEqual(u.calls('chats.blockStatus').slice(before), [{ ref: refs.alice }], 'one status ask for the opened ref');
    u.press(item);
    assert.deepEqual([menu.hidden, u.box.hidden, by('block-name').textContent, u.view.focused()], [true, false, 'Alice Liddell', by('block-cancel')]);
    u.press(by('block-cancel'));
    assert.equal(u.view.focused(), u.view.row('Alice Liddell'), 'Cancel gives focus back to the row');
    assert.deepEqual(u.calls('chats.block'), [], 'Cancel sent nothing');
    u.view.row('Alice Liddell').dispatch('contextmenu', { isTrusted: true });
    await u.view.idle();
    u.press(item); u.press(by('block-ok'));
    await u.view.until(() => u.acted() === 1, 'answered');
    assert.deepEqual(u.calls('chats.block'), [{ ref: refs.alice }]);
    u.view.row('Alice Liddell').dispatch('contextmenu', { isTrusted: true });
    await u.view.idle();
    assert.deepEqual([item.hidden, item.textContent], [false, 'Unblock'], 'the item now reads Unblock');
  } finally { await u.cleanup(); }
});

test('a request\'s Block blocks it without acknowledging it: the confirm names the sender, the list reloads without it, nothing is accepted', async () => {
  const u = await blockUi();
  try {
    const { by, f } = u;
    by('chat-requests').click();
    await u.view.requestStep(1);
    const row = by('request-rows').children.find((r) => r.dataset.ref === refs.dora), button = row.children.find((c) => String(c.className).includes('request-block'));
    assert.equal(button.getAttribute('aria-label'), 'Block Dora Quinn');
    assert.equal(by('request-rows').children.find((r) => r.dataset.ref === refs.club).children.some((c) => String(c.className).includes('request-block')), false, 'a group request has no Block');
    button.click();
    assert.equal(u.box.hidden, true, 'a script-made click opens nothing');
    u.press(button);
    assert.deepEqual([u.box.hidden, by('block-name').textContent, by('block-verb').textContent], [false, 'Dora Quinn', 'Block']);
    u.view.focused().dispatch('keydown', { key: 'Escape' });
    assert.equal(u.view.focused(), button, 'focus back on that Block');
    u.press(button); u.press(by('block-ok'));
    await u.view.until(() => u.view.signals.requests.some((s) => s.state === 'blocked'), 'the list reloaded');
    const last = u.view.signals.requests.at(-1);
    assert.deepEqual(last.requests.map((r) => r.ref), [refs.cara, refs.club], 'Dora left the list');
    assert.deepEqual(u.calls('chats.block'), [{ ref: refs.dora }]);
    assert.deepEqual(u.calls('chats.accept'), [], 'never accepted');
    await f.settled('blocked from the request');
    assert.equal(f.h.requests.some((r) => r.path === `/v1/messages/${dora}`), false, 'nothing addressed to the requester');
  } finally { await u.cleanup(); }
});
