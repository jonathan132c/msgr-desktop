// MSGR-16.7-DESKTOP (renderer): chat-mute.js, chats.js's data-notify and sounds.js / toasts.js's gating through the VERBATIM built scripts
// (fixtures/chats/chats-ui.mjs + fixtures/sounds/sounds-ui.mjs, a fake DOM), every bridge call answered by the PRODUCTION dispatcher over the real
// message path (fixtures/messages/harness.mjs, real libsignal peers), so the rows carry the real chats.list `notify` word. Presence and behavior only:
// the MEASURED geometry (row height, padding, baseline, menu placement) is test/chat-mute-layout.test.mjs, read from the Electron report.
// Asserted: the Notifications row is the FIRST child of the details card, above Who can send (markup); its value and the menu's words are main's;
// only a TRUSTED click sends ONE chats.setMute; Escape / an untrusted click send nothing; focus returns to the opener; a muted row plays no
// incoming sound while an audible one in the same second still does; a mentions-only row sounds only for a mention. Pre-fix red run:
// fixtures/notifications/retained/msgr-16-7-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { composeFolders } from './fixtures/folders/state.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { second, withSounds } from './fixtures/sounds/sounds-ui.mjs';
import { ALICE, GROUP, aliceSays, saysInGroup, setMute } from './fixtures/notifications/peers.mjs';

const dist = (name) => readFile(new URL(`../dist/renderer/${name}`, import.meta.url), 'utf8');
const src = (name) => readFile(new URL(`../src/renderer/${name}`, import.meta.url), 'utf8');
const presetLabels = ['Unmute', 'Mute for 1 hour', 'Mute for 8 hours', 'Mute for 1 day', 'Mute for 7 days', 'Always'];

/** The production UI over the real message path (folders for the row menu), the sound script, then chat-mute.js with index.html's nodes it needs. */
async function ui(f, { sounds = false } = {}) {
  const folders = composeFolders(f.h);
  const routed = { call: (channel, payload) => (channel.startsWith('chats.folder') ? folders.call(channel, payload) : f.call(channel, payload)) };
  const view = await loadSearchUi(routed, { composer: true, folders: true });
  await view.rendered(1);
  await view.until(() => view.by('folder-tabs').dataset.state === 'linked', 'the production folder menu is ready');
  if (sounds) await withSounds(view, { focused: true });
  // index.html's nodes: the Notifications row (first of the card), the mute menu and its live region.
  const make = (tag, id, hidden = false) => { const n = view.document.createElement(tag); n.id = id; n._hidden = hidden; return n; };
  const card = view.document.createElement('div'); card.id = 'group-rules';
  const row = make('button', 'chat-notify-row', true), value = make('span', 'chat-notify-value');
  row.appendChild(make('span', 'chat-notify-label')); row.appendChild(value);
  card.appendChild(row);
  const menu = make('div', 'mute-menu', true), live = make('p', 'mute-live');
  for (const n of [card, menu, live]) view.body.appendChild(n);
  vm.runInContext(await dist('chat-mute.js'), view.context, { filename: 'chat-mute.js' });
  const calls = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  return { f, view, row, value, menu, live, calls, item: view.by('row-menu-notify'), rowMenu: view.by('row-menu'), press: (n) => n.dispatch('click', { isTrusted: true }),
    labels: () => menu.children.map((c) => c.textContent) };
}
async function openRowMenu(u, title) {
  const r = u.view.row(title);
  r.dispatch('contextmenu', { isTrusted: true });
  await u.view.until(() => !u.rowMenu.hidden && u.rowMenu.dataset.ref === r.dataset.ref, `${title}: the row menu opened`);
  // The item is shown by the script's own chats.mute answer (a plain `hidden` write wakes no waiter): settle the bridge, bounded.
  for (let i = 0; i < 50 && u.item.hidden; i++) await u.view.idle();
  assert.equal(u.item.hidden, false, `${title}: the notification item was labelled from chats.mute`);
  return r;
}

test('MSGR-16.7 markup: Notifications is the FIRST row of Group details, above Who can send but OUTSIDE the "Permissions" group; a button with a menu, and the row menu\'s item is distinct from the window-local sound mute', async () => {
  const html = await src('index.html');
  const row = html.indexOf('id="chat-notify-row"'), title = html.indexOf('id="group-rules-title"'), rules = html.indexOf('<div id="group-rules"'), send = html.indexOf('data-permission="sendMessages"');
  assert.ok(row > 0 && row < title && title < rules && rules < send, 'Notifications precedes the Permissions heading, its group and Who can send');
  assert.match(html, /<div id="chat-notify-card" class="details-rows chat-notify-card"><button id="chat-notify-row" class="details-row chat-notify-row" type="button" aria-haspopup="menu" aria-controls="mute-menu"[^>]*hidden><span>Notifications<\/span><span id="chat-notify-value" class="details-value"><\/span><\/button><\/div>/,
    'the FIRST and only row of its own card, so the Permissions group\'s accessible name never covers it');
  assert.match(html, /<div id="mute-menu" class="folder-menu timer-menu mute-menu" role="menu"/);
  assert.match(html, /<button id="row-menu-notify" class="folder-menu-item" type="button" role="menuitem"[^>]*hidden>/);
  assert.match(html, /id="row-menu-mute"[^>]*>Mute sounds until window closes</, 'MSGR-20.3\'s window-local item stays');
  assert.doesNotMatch(html, /No Mute row: desktop has no mute setting/, 'the stale comment is corrected');
  const css = await src('chat-mute.css');
  assert.match(css, /\.chat-row\[data-notify="muted"\] \.chat-row-time::after \{ content: " · Muted"; \}/);
  const rowRule = css.match(/\.chat-notify-row \{[^}]*\}/)?.[0] ?? '';
  assert.doesNotMatch(rowRule, /border(-bottom)?:/, 'the button reset keeps .details-row\'s bottom divider');
  assert.match(rowRule, /border-top: 0; border-left: 0; border-right: 0;/);
  assert.match(css, /\.chat-notify-card:has\(> \.chat-notify-row\[hidden\]\) \{ display: none; \}/, 'the empty card takes no space');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\d+px/, 'no new colour or pixel value: existing tokens only');
  const script = await src('chat-mute.js');
  assert.deepEqual([...new Set([...script.matchAll(/invoke\('([a-zA-Z.]+)'/g)].map((m) => m[1]))].sort(), ['chats.mute', 'chats.setMute']);
  assert.doesNotMatch(script, /Date\.now|new Date|setInterval|innerHTML|fetch\(|XMLHttp|localStorage/);
});

test('MSGR-16.7 row menu: a trusted click on "Mute notifications…" opens the menu of main\'s presets; Escape sends nothing and returns focus; ONE setMute per trusted choice; the row says muted and the item becomes Unmute', async () => {
  const f = await messagesFixture({ notifications: true });
  try {
    const u = await ui(f);
    assert.equal(u.item.hidden, true, 'hidden until chats.mute has answered');
    const row = await openRowMenu(u, ALICE);
    assert.equal(u.item.textContent, 'Mute notifications…', 'main\'s label');
    assert.deepEqual([u.item.getAttribute('aria-haspopup'), u.item.getAttribute('aria-controls')], ['menu', 'mute-menu'], 'it opens the preset menu');
    u.item.dispatch('click', { isTrusted: false });
    assert.deepEqual([u.menu.hidden, u.calls('chats.setMute').length], [true, 0], 'a script-made click opens nothing and sends nothing');
    await openRowMenu(u, ALICE);
    u.press(u.item);
    assert.equal(u.menu.hidden, false);
    assert.deepEqual(u.labels(), presetLabels, 'main\'s closed labels, in order');
    assert.deepEqual(u.menu.children.map((c) => c.getAttribute('role')), Array(6).fill('menuitemradio'), 'no Mentions only item for a direct chat');
    assert.deepEqual(u.menu.children.map((c) => c.getAttribute('aria-checked')), ['true', 'false', 'false', 'false', 'false', 'false'], 'Unmute is the current choice');
    assert.equal(u.view.focused(), u.menu.children[0], 'focus moves into the menu');
    u.view.focused().dispatch('keydown', { key: 'ArrowDown' });
    assert.equal(u.view.focused(), u.menu.children[1]);
    u.view.focused().dispatch('keydown', { key: 'Escape' });
    assert.deepEqual([u.menu.hidden, u.view.focused() === row, u.calls('chats.setMute').length], [true, true, 0], 'Escape sends nothing and returns focus to the row');
    // A trusted choice sends exactly one request, naming the opened ref and the closed preset only.
    await openRowMenu(u, ALICE); u.press(u.item);
    u.menu.children[1].dispatch('click', { isTrusted: false });
    assert.equal(u.calls('chats.setMute').length, 0, 'an untrusted choice sends nothing');
    u.press(u.menu.children[1]);
    // A direct chat is selected, so no chats.mute re-read follows the answer to wake the waiter (review nit 2): settle the bridge first.
    await u.view.idle();
    await u.view.until(() => u.calls('chats.setMute').length === 1 && u.live.textContent !== '', 'the answer was announced');
    assert.deepEqual(u.calls('chats.setMute'), [{ ref: row.dataset.ref, preset: '1h', mentionsOnly: false }]);
    assert.equal(u.live.textContent, 'Notification setting saved.', 'main\'s sentence, not the script\'s');
    await second(u.view);
    assert.equal(row.dataset.notify, 'muted');
    assert.match(row.getAttribute('aria-label'), /, muted/, 'the accessible name says muted');
    await openRowMenu(u, ALICE);
    assert.equal(u.item.textContent, 'Unmute notifications');
    assert.deepEqual([u.item.getAttribute('aria-haspopup'), u.item.getAttribute('aria-controls')], [null, null], 'a direct Unmute announces no submenu');
    u.press(u.item);
    await u.view.until(() => u.calls('chats.setMute').length === 2, 'one unmute');
    assert.equal(u.menu.hidden, true, 'and opens none');
    assert.deepEqual(u.calls('chats.setMute').at(-1), { ref: row.dataset.ref, preset: 'off', mentionsOnly: false });
    await second(u.view);
    assert.equal(row.dataset.notify, 'all');
    assert.doesNotMatch(row.getAttribute('aria-label'), /muted/);
    await openRowMenu(u, ALICE);
    assert.deepEqual([u.item.textContent, u.item.getAttribute('aria-haspopup'), u.item.getAttribute('aria-controls')], ['Mute notifications…', 'menu', 'mute-menu'], 'unmuted again: the submenu is back');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 group details: the Notifications row shows main\'s value for the selected group; its menu adds Mentions only; the checkbox sends `keep` with the flipped flag', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    const u = await ui(f);
    u.view.row(ALICE).click();
    await u.view.idle();
    assert.equal(u.row.hidden, true, 'a direct chat has no Notifications row');
    const group = u.view.row(GROUP);
    group.click();
    await u.view.until(() => !u.row.hidden, 'the group\'s Notifications row');
    assert.equal(u.value.textContent, 'All messages');
    assert.equal(u.row.getAttribute('aria-label'), 'Notifications, All messages');
    u.press(u.row);
    assert.equal(u.menu.getAttribute('role') ?? 'menu', 'menu');
    assert.deepEqual(u.labels(), [...presetLabels, 'Mentions only']);
    assert.deepEqual(u.menu.children.at(-1).getAttribute('role'), 'menuitemcheckbox');
    assert.equal(u.menu.children.at(-1).getAttribute('aria-checked'), 'false');
    u.menu.dispatch('keydown', { key: 'Escape' });
    assert.equal(u.view.focused(), u.row, 'focus returns to the opener');
    u.press(u.row); u.press(u.menu.children.at(-1));
    await u.view.until(() => u.calls('chats.setMute').length === 1, 'the checkbox sent one request');
    assert.deepEqual(u.calls('chats.setMute'), [{ ref: group.dataset.ref, preset: 'keep', mentionsOnly: true }]);
    await u.view.until(() => u.value.textContent === 'Mentions only', 'the value follows main\'s word');
    u.press(u.row); assert.equal(u.menu.children.at(-1).getAttribute('aria-checked'), 'true');
    u.press(u.menu.children[2]);
    await u.view.until(() => u.calls('chats.setMute').length === 2, 'a preset keeps mentions-only');
    assert.deepEqual(u.calls('chats.setMute').at(-1), { ref: group.dataset.ref, preset: '8h', mentionsOnly: true });
    await u.view.until(() => u.value.textContent.startsWith('Muted until '), 'a timed mute shows its end');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 review nit 2: the 3 s chats.mute poll runs only while a GROUP is selected; a direct chat asks nothing on the timer', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    const u = await ui(f);
    u.view.row(ALICE).click();
    await u.view.idle();
    const before = u.calls('chats.mute').length;
    await u.view.advance(10_000);
    assert.equal(u.calls('chats.mute').length, before, 'a direct chat: no chats.mute on the poll (its answer would be thrown away)');
    u.view.row(GROUP).click();
    await u.view.until(() => !u.row.hidden, 'the group\'s Notifications row');
    const shown = u.calls('chats.mute').length;
    await u.view.advance(10_000);
    assert.ok(u.calls('chats.mute').length >= shown + 3, 'a group: the poll still re-reads every 3 s (a timed mute\'s end, another computer\'s change)');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 sounds: a muted chat plays no incoming sound while an audible chat in the same second still does; Unmute restores it', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    const u = await ui(f, { sounds: true }), view = u.view;
    await second(view); await second(view);
    await setMute(f, await f.ref(ALICE), 'always'); await f.settled('muted');
    await second(view);
    assert.equal(view.row(ALICE).dataset.notify, 'muted');
    await aliceSays(f, 'muted arrival');
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 0, outgoing: 0 }, 'the muted chat\'s arrival is silent');
    await saysInGroup(f, alice, 'audible arrival');
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'an audible chat in the same window still plays');
    await setMute(f, await f.ref(ALICE), 'off'); await f.settled('unmuted');
    view.elapseSoundWindow();
    await second(view);
    await aliceSays(f, 'unmuted arrival');
    await second(view);
    assert.equal(view.played().incoming, 2, 'Unmute restores the sound');
  } finally { await f.cleanup(); }
});

test('MSGR-16.7 sounds: a mentions-only group sounds only on a MENTION edge, never for a plain text', async () => {
  const f = await messagesFixture({ notifications: true, aliceInGroup: true });
  try {
    const u = await ui(f, { sounds: true }), view = u.view, own = f.h.ctx.aci;
    await second(view); await second(view);
    await setMute(f, await f.ref(GROUP), 'off', true); await f.settled('mentions only');
    await second(view);
    assert.equal(view.row(GROUP).dataset.notify, 'mentions');
    await saysInGroup(f, alice, 'a plain text');
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 0, outgoing: 0 }, 'no mention: silent');
    await saysInGroup(f, alice, 'a mention for you', { mentions: [own] });
    await second(view);
    assert.deepEqual(view.played(), { notification: 0, incoming: 1, outgoing: 0 }, 'the mention edge sounds once');
    assert.match(view.row(GROUP).getAttribute('aria-label'), /mentions only/);
  } finally { await f.cleanup(); }
});
